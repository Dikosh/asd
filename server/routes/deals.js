// Отклики, чат, рейсы с GPS и отзывы.
import { z } from 'zod';
import { q, q1, run, insert, tx } from '../db.js';
import { cityById, haversine, ROAD_FACTOR } from '../geo.js';
import * as L from '../lib.js';
import { notify, pushOnly } from '../notify.js';
import { afterChoose, chooseBroker, isBroker, chooseTurnkey, dropTurnkey, finishTurnkey, turnkeyJobOf } from './brokers.js';
import { rateLimit } from './auth.js';
import { fileOut, fileSchema, saveFile, sendFile } from '../files.js';
import { declineFullResponses, forgetRecommendations } from './listings.js';
import { track } from '../analytics.js';

const { bad, parse, auth, staff } = L;

/** Маршрут объявления для подстановки {route} в уведомление. */
const routeOf = (listingId) => ({ route: L.j(q1('SELECT points FROM listings WHERE id = ?', listingId)?.points, []) });
const STAGE_TITLE = { to_loading: 'Машина едет на погрузку: {route}', loading: 'Идёт погрузка: {route}', in_transit: 'Груз в пути: {route}', unloading: 'Идёт выгрузка: {route}', delivered: 'Груз доставлен: {route}' };
// перегон: перегонщик едет к машине заказчика, принимает её и ведёт своим ходом
const RELOC_STAGE_TITLE = { to_loading: 'Перегонщик едет к машине: {route}', loading: 'Перегонщик принимает машину: {route}', in_transit: 'Машина в пути: {route}', unloading: 'Перегонщик сдаёт машину: {route}', delivered: 'Машина доставлена: {route}' };

// Сделки ведёт компания, а не один человек: чат и рейс видят все её сотрудники.
const staffOf = (companyId) => q(`SELECT id FROM users WHERE company_id = ? AND company_role != 'driver'`, companyId).map((u) => u.id);
const chatUsers = (chat) => [...staffOf(chat.owner_company), ...staffOf(chat.peer_company)];
// события рейса (этапы, GPS) получают сотрудники обеих компаний и водитель, назначенный на этот рейс, — не вся команда водителей
const tripUsers = (t) => [...new Set([...staffOf(t.customer_company), ...staffOf(t.carrier_company), ...(t.driver_user ? [t.driver_user] : [])])];
/** Водитель рейса, если отменил или сорвал рейс не он сам: у него этот рейс в плане на день. */
const driverOf = (t, except = 0) => (t.driver_user && t.driver_user !== except ? [t.driver_user] : []);
/** Заблокированная компания новых сделок не ведёт. Писать она может только партнёру, с которым у неё ещё идёт рейс. */
function requireChatAllowed(user, chat) {
  if (q1(`SELECT 1 FROM trips WHERE status = 'active' AND customer_company IN (:a, :b) AND carrier_company IN (:a, :b)`, { a: chat.owner_company, b: chat.peer_company })) return;
  L.requireActiveCompany(user);
}

// О новом сообщении собеседникам уходит push на телефон и в браузер, где сайт закрыт: с открытым приложением они видят
// сообщение сразу, а с закрытым раньше не узнавали о нём вовсе. Несколько сообщений подряд — один push: следующий уйдёт,
// когда собеседник открыл переписку или прошло MSG_PUSH_GAP.
const MSG_PUSH_GAP = 3 * 60_000;
const lastMsgPush = new Map(); // «чат:пользователь» → когда ему ушёл push о сообщении
function pushMessage(chat, sender, text) {
  const now = Date.now();
  if (lastMsgPush.size > 5000) for (const [k, at] of lastMsgPush) if (now - at > MSG_PUSH_GAP) lastMsgPush.delete(k);
  const peers = staffOf(chat.owner_company === sender.company_id ? chat.peer_company : chat.owner_company);
  const due = peers.filter((u) => now - (lastMsgPush.get(`${chat.id}:${u}`) || 0) > MSG_PUSH_GAP);
  if (!due.length) return;
  for (const u of due) lastMsgPush.set(`${chat.id}:${u}`, now);
  const from = q1('SELECT name FROM companies WHERE id = ?', sender.company_id)?.name || sender.name;
  // заголовок — всегда от площадки, название отправителя — в тексте: уведомление нельзя выдать за сообщение самой Ovi
  pushOnly(due, { kind: 'message', title: 'Новое сообщение', body: `${from}: ${text}`.slice(0, 160), link: `/cabinet/messages/${chat.id}` });
}
/** silent — сообщение, о котором уже есть своё уведомление (текст отклика). */
function postMessage(chatId, sender, text, fileId = null, { silent = false } = {}) {
  const id = insert('INSERT INTO messages(chat_id, sender_id, text, file_id) VALUES(?, ?, ?, ?)', chatId, sender.id, text, fileId);
  const chat = q1('SELECT * FROM chats WHERE id = ?', chatId);
  L.push(chatUsers(chat), 'message', { chatId, id });
  if (!silent) pushMessage(chat, sender, text);
  return id;
}
function chatOf(req) {
  const chat = q1('SELECT * FROM chats WHERE id = ?', Number(req.params.id));
  if (!chat || (chat.owner_company !== req.user.company_id && chat.peer_company !== req.user.company_id)) throw bad('not_found', 'Чат не найден', 404);
  // переписка тестового аккаунта с настоящей компанией (осталась с прежних времён) закрыта обеим сторонам
  if (!L.seesCompany(req.user, chat.owner_company === req.user.company_id ? chat.peer_company : chat.owner_company)) throw bad('not_found', 'Чат не найден', 404);
  return chat;
}

const TRIP_SQL = `
SELECT t.*, l.kind AS l_kind, l.points AS l_points, l.cargo_type, l.body_type, l.weight, l.volume, l.distance_km,
  l.date_from AS l_date_from, l.date_to AS l_date_to, l.description AS l_description, l.loading AS l_loading, l.pay_terms AS l_pay_terms, l.brand AS l_brand,
  l.load_address AS l_load_address, l.unload_address AS l_unload_address, l.load_time AS l_load_time,
  l.load_contact AS l_load_contact, l.load_phone AS l_load_phone, l.unload_contact AS l_unload_contact, l.unload_phone AS l_unload_phone, l.trucks AS l_trucks, l.adr_class AS l_adr_class, l.flags AS l_flags,
  cu.name AS customer_user_name, cu.phone AS customer_phone, cu.settings AS customer_settings, ru.settings AS carrier_settings, cc.name AS customer_name, cc.form AS customer_form, cc.bin AS customer_bin,
  ru.name AS carrier_user_name, ru.phone AS carrier_phone, rc.name AS carrier_name, rc.form AS carrier_form, rc.bin AS carrier_bin
FROM trips t JOIN listings l ON l.id = t.listing_id
JOIN users cu ON cu.id = t.customer_user JOIN companies cc ON cc.id = t.customer_company
JOIN users ru ON ru.id = t.carrier_user JOIN companies rc ON rc.id = t.carrier_company`;

/** Условия сделки фиксируются в момент принятия отклика: правка объявления их уже не меняет. */
const TERM_COLS = { points: 'l_points', cargo_type: 'cargo_type', body_type: 'body_type', weight: 'weight', volume: 'volume', distance_km: 'distance_km',
  date_from: 'l_date_from', date_to: 'l_date_to', description: 'l_description', loading: 'l_loading', pay_terms: 'l_pay_terms', brand: 'l_brand',
  load_address: 'l_load_address', unload_address: 'l_unload_address', load_time: 'l_load_time' };
const TERMS_SQL = 'SELECT points, cargo_type, body_type, weight, volume, distance_km, date_from, date_to, description, loading, pay_terms, brand, load_address, unload_address, load_time FROM listings WHERE id = ?';
function withTerms(t) {
  const terms = t && L.j(t.terms, null);
  if (terms) for (const [k, col] of Object.entries(TERM_COLS)) if (k in terms) t[col] = terms[k];
  return t;
}
const AUTO_COMPLETE_HOURS = 72; // если заказчик молчит после доставки, рейс завершается сам
const deliveredAt = (tripId) => q1(`SELECT at FROM trip_events WHERE trip_id = ? AND stage = 'delivered' ORDER BY id DESC LIMIT 1`, tripId)?.at;

/** Сколько осталось до пункта выгрузки от позиции машины. На месте (меньше 5 км) время в пути не показываем: «≈ 1 ч» на финише сбивает с толку. */
function progress(t, pos) {
  const points = L.j(t.l_points, []);
  const dest = cityById.get(points[points.length - 1]);
  const remainingKm = pos && dest ? Math.round(haversine(pos, dest) * ROAD_FACTOR) : null;
  return { remainingKm, etaHours: remainingKm !== null && t.stage === 'in_transit' && remainingKm >= 5 ? Math.max(1, Math.round(remainingKm / 55)) : null };
}
/** mode: 'party' — участник сделки, 'driver' — водитель по ссылке, 'public' — получатель по ссылке. */
function tripOut(t, viewer, full = false, mode = 'party') {
  const points = L.j(t.l_points, []);
  const last = q1('SELECT lat, lon, speed, at FROM positions WHERE trip_id = ? ORDER BY at DESC, id DESC LIMIT 1', t.id) || null;
  const { remainingKm, etaHours } = progress(t, last);
  const out = {
    id: t.id,
    status: t.status,
    kind: t.l_kind,
    stage: t.stage,
    shareGps: !!t.share_gps,
    // рейс без GPS: 'asked' — перевозчик предложил, 'agreed' — заказчик согласился (этапы без проверки по карте)
    noGps: t.no_gps || null,
    points,
    listingId: t.listing_id,
    cargoType: t.cargo_type,
    bodyType: t.body_type,
    weight: t.weight,
    volume: t.volume,
    distanceKm: t.distance_km,
    createdAt: t.created_at,
    finishedAt: t.finished_at,
    failReason: t.fail_reason || '',
    carrier: { companyId: t.carrier_company, name: t.carrier_name, userName: t.carrier_user_name },
    customer: { companyId: t.customer_company, name: t.customer_name },
    position: last,
    // связь с машиной считается потерянной, если позиции нет дольше 20 минут
    signalLost: t.status === 'active' && !!t.share_gps && !!last && Date.now() - Date.parse(last.at) > 20 * 60_000,
    remainingKm,
    etaHours,
    // перевозчик подтвердил рейс: назначил машину и водителя
    confirmed: !!t.confirmed_at,
    // кузов — назначенной машины; у объявления о машине он и есть кузов машины. Кузов из груза — это пожелание заказчика
    vehicle: { brand: t.vehicle_brand || '', plate: t.plate || '', trailerPlate: t.trailer_plate || '', bodyType: t.vehicle_body || (t.l_kind === 'truck' ? t.body_type : null) },
  };
  // получателю по ссылке госномер нужен, чтобы узнать машину; имя и телефон водителя — только участникам и самому водителю
  if (mode !== 'public') {
    Object.assign(out, { loadAddress: t.l_load_address || '', unloadAddress: t.l_unload_address || '', loadTime: t.l_load_time || '' });
    // кто встретит машину: берётся из объявления как есть (заказчик может поменять человека и во время рейса); после рейса не нужен
    const on = t.status === 'active';
    out.contacts = {
      load: { name: on ? t.l_load_contact || '' : '', phone: on ? t.l_load_phone || '' : '' },
      unload: { name: on ? t.l_unload_contact || '' : '', phone: on ? t.l_unload_phone || '' : '' },
    };
    out.driver = { userId: t.driver_user || null, name: t.driver_name || '', phone: t.driver_phone || '' };
  }
  if (mode === 'driver') {
    // водителю нужны контакты для погрузки и условия, но не цена сделки
    Object.assign(out.customer, { userName: t.customer_user_name, phone: t.status === 'active' ? t.customer_phone : null });
    Object.assign(out, { dateFrom: t.l_date_from, dateTo: t.l_date_to, description: t.l_description, loading: L.j(t.l_loading, []) });
  }
  if (mode === 'party') {
    const isDriver = viewer.company_role === 'driver';
    const done = deliveredAt(t.id);
    Object.assign(out, {
      // «под ключ»: растаможку по этому рейсу делает сам перевозчик (оформление в broker_jobs, отметки — в разделе «Рейсы»)
      turnkeyJob: isDriver ? null : turnkeyJobOf(t),
      // можно ли предложить рейс без GPS: не перегон и не связка с рейсом другого заказчика (логист нашёл машину на площадке)
      canNoGps: t.l_kind !== 'relocation' && !parentOf(t) && !activeSubTrip(t.id),
      myRole: t.carrier_company === viewer.company_id ? 'carrier' : 'customer',
      price: isDriver ? null : t.price,
      currency: t.currency,
      trackToken: t.track_token,
      // ссылка водителя ведёт рейс без входа — она нужна тем, кто назначает водителя, а не самому водителю из команды
      driverToken: t.carrier_company === viewer.company_id && !isDriver ? t.driver_token : undefined,
      reviewed: !!q1('SELECT 1 FROM reviews WHERE trip_id = ? AND author_company = ?', t.id, viewer.company_id),
      // отзыв — только по состоявшейся сделке: по рейсу, отменённому до выезда, оценивать нечего
      canReview: L.dealDone(t),
      autoCompleteAt: t.status === 'active' && t.stage === 'delivered' && done ? new Date(Date.parse(done) + AUTO_COMPLETE_HOURS * 3600_000).toISOString() : null,
      dateFrom: t.l_date_from, dateTo: t.l_date_to, description: t.l_description, loading: L.j(t.l_loading, []), payTerms: isDriver ? [] : L.j(t.l_pay_terms, []), brand: t.l_brand,
    });
    // пока идёт рейс, стороны должны дозвониться друг до друга; после него действует настройка «скрыть телефон»
    const ph = (phone, settings, company) => (t.status === 'active' ? phone : L.phoneFor(viewer, { phone, settings, company_id: company }));
    Object.assign(out.carrier, { phone: ph(t.carrier_phone, t.carrier_settings, t.carrier_company), form: t.carrier_form, bin: t.carrier_bin });
    Object.assign(out.customer, { userName: t.customer_user_name, phone: ph(t.customer_phone, t.customer_settings, t.customer_company), form: t.customer_form, bin: t.customer_bin });
    // телефон водителя второй стороне нужен только на время рейса
    if (out.driver && t.status !== 'active' && t.carrier_company !== viewer.company_id) out.driver.phone = '';
    out.chatId = q1('SELECT id FROM chats WHERE listing_id = :l AND ((owner_company = :a AND peer_company = :b) OR (owner_company = :b AND peer_company = :a))',
      { l: t.listing_id, a: t.customer_company, b: t.carrier_company })?.id || null;
    Object.assign(out, truckSearchOut(t, viewer));
  }
  if (full) {
    out.events = q('SELECT stage, at FROM trip_events WHERE trip_id = ? ORDER BY id', t.id);
    // документы и фото рейса видят обе стороны и водитель; получателю по ссылке — нет
    if (mode !== 'public') out.files = tripFiles(t.id);
    // трек прореживается до ~300 точек
    const track = q('SELECT lat, lon FROM positions WHERE trip_id = ? ORDER BY at, id', t.id);
    const step = Math.ceil(track.length / 300) || 1;
    out.track = track.filter((_, i) => i % step === 0 || i === track.length - 1).map((p) => [p.lat, p.lon]);
    if (mode === 'party' && t.driver_phone && t.l_kind !== 'relocation') {
      // оценка водителя по прошлым рейсам — видна обеим сторонам; заказчик после рейса может оценить водителя сам
      out.driver.rating = L.driverRating(t.driver_phone);
      out.canRateDriver = t.customer_company === viewer.company_id && viewer.company_role !== 'driver' && L.dealDone(t) && !!t.confirmed_at;
      out.driverReviewed = !!q1('SELECT 1 FROM driver_reviews WHERE trip_id = ? AND author_company = ?', t.id, viewer.company_id);
    }
    if (mode === 'party') {
      // отзыв другой стороны виден только после своего — чтобы не отвечать оценкой на оценку
      out.reviews = q(
        `SELECT r.rating, r.text, r.created_at AS createdAt, c.name AS author, r.author_company = :me AS mine FROM reviews r
         JOIN companies c ON c.id = r.author_company WHERE r.trip_id = :t AND (r.author_company = :me OR ${L.REVIEW_VISIBLE})`,
        { t: t.id, me: viewer.company_id },
      ).map((r) => ({ ...r, mine: !!r.mine }));
    }
  }
  return out;
}

/** Машину на рейс ищут на площадке: перевозчику — его объявление, рейс с найденным водителем и можно ли начать поиск;
 *  логисту в рейсе с водителем — под какой его рейс эта машина. Заказчику о поиске не сообщаем: для него рейс просто ждёт подтверждения. */
function truckSearchOut(t, viewer) {
  const out = {};
  const listing = q1(`SELECT id FROM listings WHERE parent_trip_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1`, t.id);
  if (t.carrier_company === viewer.company_id && viewer.company_role !== 'driver') {
    const sub = q1(`SELECT id, status FROM trips WHERE parent_trip_id = ? AND status IN ('active', 'completed') ORDER BY id DESC LIMIT 1`, t.id);
    out.truckSearch = {
      listingId: listing?.id ?? null, tripId: sub?.id ?? null, tripActive: sub?.status === 'active',
      canStart: t.status === 'active' && t.l_kind !== 'relocation' && L.STAGES.indexOf(t.stage) < L.STAGES.indexOf('in_transit') && !listing && sub?.status !== 'active',
    };
    Object.assign(out, { adrClass: t.l_adr_class ?? null, flags: L.j(t.l_flags, []) });
  }
  if (t.parent_trip_id && t.customer_company === viewer.company_id && viewer.company_role !== 'driver') out.forTripId = t.parent_trip_id;
  return out;
}
/** Рейс заказчика, под который логист нашёл машину на площадке: туда копируются машина, GPS и этапы рейса с водителем. */
function parentOf(t) {
  if (!t.parent_trip_id || t.status !== 'active') return null;
  const p = withTerms(q1(`${TRIP_SQL} WHERE t.id = ?`, t.parent_trip_id));
  return p?.status === 'active' ? p : null;
}
/** Рейс с найденной машиной отменён или сорван до выезда с грузом: в рейсе заказчика её больше нет, логист ищет другую. */
function detachTruck(sub) {
  const p = parentOf(sub);
  if (!p || L.STAGES.indexOf(p.stage) >= L.STAGES.indexOf('in_transit')) return;
  run(`UPDATE trips SET vehicle_brand = '', plate = '', trailer_plate = '', driver_user = NULL, driver_name = '', driver_phone = '', confirmed_at = NULL WHERE id = ?`, p.id);
  L.push(tripUsers(p), 'trip', { tripId: p.id });
  notify(staffOf(p.customer_company), { kind: 'trip', title: 'Машина снята с рейса: {route}', vars: routeOf(p.listing_id), body: 'Исполнитель рейса укажет другую машину', link: `/trip/${p.id}` });
}
const activeSubTrip = (tripId) => q1(`SELECT id FROM trips WHERE parent_trip_id = ? AND status = 'active'`, tripId);
/** Рейс заказчика закрыт — искать под него машину больше не нужно. */
function closeTruckSearch(tripId) {
  for (const l of q(`SELECT id FROM listings WHERE parent_trip_id = ? AND status = 'active'`, tripId)) closeListingIfDone(l.id, true);
}

const tripFiles = (tripId) =>
  // загрузил водитель по ссылке — подписываем его именем из рейса, иначе — сотрудником и компанией
  q(`SELECT f.*, CASE WHEN f.by_driver_link THEN tr.driver_name ELSE COALESCE(u.name, '') || COALESCE(' · ' || c.name, '') END AS author
     FROM files f JOIN trips tr ON tr.id = f.ref_id LEFT JOIN users u ON u.id = f.user_id LEFT JOIN companies c ON c.id = f.company_id
     WHERE f.scope = 'trip' AND f.ref_id = ? ORDER BY f.id`, tripId).map(fileOut);
const FILE_KIND_RU = { photo: 'фото', ttn: 'ТТН', cmr: 'CMR', act: 'акт', invoice: 'счёт', waybill: 'путевой лист', other: 'документ' };
/** Файл в рейсе: сохранить и сообщить другой стороне. */
function addTripFile(t, b, by) {
  if (t.status !== 'active' && Date.now() - Date.parse(t.finished_at || L.now()) > 30 * 86400_000) throw bad('state', 'Рейс закрыт больше месяца назад — документы к нему уже не добавить', 409);
  const id = saveFile(b, { scope: 'trip', refId: t.id, userId: by?.id ?? null, companyId: by?.company_id ?? t.carrier_company, byDriverLink: !by });
  L.push(tripUsers(t), 'trip', { tripId: t.id });
  const to = by?.company_id === t.customer_company ? t.carrier_company : t.customer_company;
  notify(staffOf(to), { kind: 'trip', title: 'Новый документ в рейсе: {route}', vars: routeOf(t.listing_id), body: `${FILE_KIND_RU[b.kind] || 'документ'}: ${b.filename}`, link: `/trip/${t.id}` });
  return id;
}

function tripOf(req) {
  const t = withTerms(q1(`${TRIP_SQL} WHERE t.id = ?`, Number(req.params.id)));
  if (!t || (t.customer_company !== req.user.company_id && t.carrier_company !== req.user.company_id)) throw bad('not_found', 'Рейс не найден', 404);
  if (!L.seesCompany(req.user, t.customer_company === req.user.company_id ? t.carrier_company : t.customer_company)) throw bad('not_found', 'Рейс не найден', 404);
  // водитель из команды видит только рейсы, на которые его назначили
  if (req.user.company_role === 'driver' && t.driver_user !== req.user.id) throw bad('not_found', 'Рейс не найден', 404);
  return t;
}
// ТТН и путевой лист: какая сторона рейса может править бланк; поля — строки до 500 знаков, не больше 80 полей
const TRIP_DOC_SIDES = { ttn: ['customer', 'carrier'], waybill: ['carrier'] };
const tripDocSchema = z.object({
  data: z.record(z.string().regex(/^[A-Za-z0-9_]{1,40}$/), z.string().max(500)).refine((d) => Object.keys(d).length <= 80, { message: 'Слишком много полей' }),
});
const DRIVER_LINK_HOURS = 12; // сколько ссылка водителя живёт после окончания рейса (дослать подписанную ТТН)
const TRACK_LINK_HOURS = 48; // сколько ссылка отслеживания открывается после окончания рейса
function tripByDriverToken(req) {
  const t = withTerms(q1(`${TRIP_SQL} WHERE t.driver_token = ?`, String(req.params.token)));
  // ссылка водителя нужна только на время рейса: через 12 часов после окончания она перестаёт работать
  if (!t || (t.finished_at && Date.now() - Date.parse(t.finished_at) > DRIVER_LINK_HOURS * 3600_000)) throw bad('not_found', 'Ссылка недействительна', 404);
  return t;
}

// ---------- действия водителя: одинаковы для сотрудника перевозчика и для водителя по ссылке ----------
function setGps(t, share) {
  if (t.status !== 'active') throw bad('state', 'Рейс уже завершён', 409);
  if (!share && t.stage !== 'planned' && t.no_gps !== 'agreed') throw bad('gps_required', 'После выезда на погрузку отключить GPS нельзя — до конца рейса заказчик должен видеть машину', 409);
  run('UPDATE trips SET share_gps = ? WHERE id = ?', share ? 1 : 0, t.id);
  L.push(tripUsers(t), 'trip', { tripId: t.id });
  const p = parentOf(t);
  if (p && !!p.share_gps !== share && (share || p.stage === 'planned')) {
    run('UPDATE trips SET share_gps = ? WHERE id = ?', share ? 1 : 0, p.id);
    L.push(tripUsers(p), 'trip', { tripId: p.id });
  }
}
/** Точка, до которой машина не могла доехать, — сбой геолокации или подмена: не записываем. Фильтр нужен в пути
 *  и при непрерывной передаче: до выезда и после паузы точку принимаем — GPS могли включить с другого телефона. */
function isJump(t, last, p, seconds) {
  const km = haversine(last, { lat: p.lat, lon: p.lon });
  const moving = L.STAGES.indexOf(t.stage) >= L.STAGES.indexOf('in_transit');
  return moving && seconds < 600 && km > 5 && km / (seconds / 3600) > L.MAX_SPEED;
}
/** Событие «машина сдвинулась»: в нём всё, что нужно экрану, чтобы обновить карту и остаток пути без нового запроса. */
const pushPosition = (t, p, at) => L.push(tripUsers(t), 'position', { tripId: t.id, lat: p.lat, lon: p.lon, speed: p.speed ?? null, at, ...progress(t, p) });
function addPosition(t, b) {
  if (t.status !== 'active' || !t.share_gps) throw bad('state', 'Передача GPS выключена', 409);
  const last = q1('SELECT lat, lon, at FROM positions WHERE trip_id = ? ORDER BY at DESC, id DESC LIMIT 1', t.id);
  if (last) {
    const seconds = (Date.now() - Date.parse(last.at)) / 1000;
    if (seconds < 1.5) return { ok: true, skipped: true };
    // в демо-режиме симуляция движения «едет» быстрее настоящей машины
    if (!(L.DEMO && b.sim) && isJump(t, last, b, seconds)) return { ok: true, skipped: true, reason: 'jump' };
  }
  if (L.DEMO && b.sim && !t.sim) run('UPDATE trips SET sim = 1 WHERE id = ?', t.id);
  run('INSERT INTO positions(trip_id, lat, lon, speed) VALUES(?, ?, ?, ?)', t.id, b.lat, b.lon, b.speed ?? null);
  pushPosition(t, b, L.now());
  mirrorPositions(t, [{ lat: b.lat, lon: b.lon, speed: b.speed ?? null, at: L.now() }]);
  return { ok: true };
}
/** Точки, которые телефон накопил без связи: записываются со своим временем, чтобы маршрут на карте не рвался.
 *  Время точки — не из будущего, не старше суток и позже предыдущей записанной; «прыжки» отбрасываются, как и у одиночных точек. */
// `now` — часы телефона в момент отправки. Если они заметно расходятся с часами сервера, время точек сдвигается на эту
// разницу: иначе у телефона со спешащими часами отбрасывалась бы вся пачка, а с отстающими — начало пути без связи.
function addPositions(t, points, now = null) {
  if (t.status !== 'active' || !t.share_gps) throw bad('state', 'Передача GPS выключена', 409);
  const nowMs = Date.now();
  // поправка часов — только по `now` телефона: угадывать по самим точкам нельзя, одна точка «из будущего» сдвинула бы всю пачку
  const skew = now ? nowMs - Date.parse(now) : 0;
  if (Math.abs(skew) > 30_000) points = points.map((p) => ({ ...p, at: new Date(Date.parse(p.at) + skew).toISOString() }));
  let last = q1('SELECT lat, lon, at FROM positions WHERE trip_id = ? ORDER BY at DESC, id DESC LIMIT 1', t.id);
  const saved = [];
  let skipped = 0;
  tx(() => {
    // точки раньше последней записанной (живая точка обогнала пачку, накопленную без связи) — тоже часть пути:
    // их сверяем с соседней точкой пачки, а не с последней, и пропускаем только повторы того же момента
    let prev = null;
    for (const p of [...points].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
      const ms = Math.min(Date.parse(p.at), nowMs);
      if (Date.parse(p.at) > nowMs + 60_000 || ms < nowMs - 86400_000) { skipped++; continue; }
      const late = last && ms < Date.parse(last.at);
      const ref = late ? prev : last;
      if (late && q1('SELECT 1 FROM positions WHERE trip_id = ? AND at BETWEEN ? AND ?', t.id, new Date(ms - 1500).toISOString(), new Date(ms + 1500).toISOString())) { skipped++; continue; }
      if (ref) {
        const seconds = (ms - Date.parse(ref.at)) / 1000;
        if (seconds < 1.5 || isJump(t, ref, p, seconds)) { skipped++; continue; }
      }
      const at = new Date(ms).toISOString();
      run('INSERT INTO positions(trip_id, lat, lon, speed, at) VALUES(?, ?, ?, ?, ?)', t.id, p.lat, p.lon, p.speed ?? null, at);
      prev = { lat: p.lat, lon: p.lon, speed: p.speed ?? null, at };
      saved.push(prev);
      if (!late) last = prev;
    }
  });
  if (saved.length) {
    pushPosition(t, last, last.at);
    // на карте появился целый отрезок пути — экраны рейса перечитывают его один раз
    L.push(tripUsers(t), 'trip', { tripId: t.id });
    mirrorPositions(t, saved);
  }
  // сколько точек не записано (повтор, скачок, время вне суток) — водитель видит, что часть пути не дошла
  return { ok: true, saved: saved.length, skipped };
}
/** Точки машины, найденной логистом на площадке, видит и заказчик в своём рейсе. Проверены они уже в рейсе водителя. */
function mirrorPositions(t, points) {
  const p = parentOf(t);
  if (!p) return;
  tx(() => {
    if (!p.share_gps) run('UPDATE trips SET share_gps = 1 WHERE id = ?', p.id);
    for (const x of points) run('INSERT INTO positions(trip_id, lat, lon, speed, at) VALUES(?, ?, ?, ?, ?)', p.id, x.lat, x.lon, x.speed, x.at);
  });
  const last = points[points.length - 1];
  pushPosition(p, last, last.at);
  if (points.length > 1 || !p.share_gps) L.push(tripUsers(p), 'trip', { tripId: p.id });
}
/** Рейс не может закончиться быстрее, чем машина проедет маршрут. Расстояние — из условий сделки (t.distance_km после
 *  withTerms), а не из объявления, которое могли поправить. Текст — про остаток пути, а не про «едете слишком быстро». */
function tooFast(t, started) {
  const km = t.distance_km || 0;
  const left = Math.ceil((km / L.MAX_SPEED) * 60 - (Date.now() - Date.parse(started || L.now())) / 60_000);
  if (left <= 0) return;
  if (left < 60) throw L.tbad('too_fast', 'Доставку пока нельзя отметить: по маршруту машине нужно ещё {m} мин в пути', { m: left }, 409);
  throw L.tbad('too_fast', 'Доставку пока нельзя отметить: по маршруту машине нужно ещё {h} ч {m} мин в пути', { h: Math.floor(left / 60), m: left % 60 }, 409);
}
function setStage(t, stage) {
  if (t.status !== 'active') throw bad('state', 'Рейс уже завершён', 409);
  if (L.STAGES.indexOf(stage) <= L.STAGES.indexOf(t.stage)) throw bad('state', 'Этап уже пройден', 409);
  if (L.STAGES.indexOf(stage) !== L.STAGES.indexOf(t.stage) + 1) throw bad('state', 'Этапы отмечаются по порядку', 409);
  if (!t.confirmed_at) throw bad('not_confirmed', 'Перевозчик ещё не подтвердил рейс: укажите машину и водителя', 409);
  // машину нашли на площадке: этапы приходят из рейса с её водителем — вручную заказчик увидел бы этап, которого не было
  if (activeSubTrip(t.id)) throw bad('linked', 'Этапы этого рейса отмечает перевозчик, найденный по вашему объявлению, — они появятся сами', 409);
  // делиться GPS в пути обязательно, если стороны не договорились о рейсе без GPS
  const noGps = t.no_gps === 'agreed';
  if (!t.share_gps && !noGps) throw bad('gps_required', 'Включите «Делиться GPS», чтобы начать рейс', 409);
  if (L.STAGES.indexOf(stage) >= L.STAGES.indexOf('in_transit') && !noGps) {
    const last = q1('SELECT lat, lon, at FROM positions WHERE trip_id = ? ORDER BY at DESC, id DESC LIMIT 1', t.id);
    if (!last || Date.now() - Date.parse(last.at) > 60 * 60_000)
      throw bad('gps_stale', 'Нет свежей GPS-позиции: последняя пришла больше часа назад. Откройте рейс на телефоне водителя и разрешите геолокацию', 409);
    // доставку можно отметить только рядом с пунктом выгрузки — так рейтинг нельзя накрутить рейсом «на бумаге»
    const points = L.j(t.l_points, []);
    const dest = cityById.get(points[points.length - 1]);
    const far = dest ? Math.round(haversine(last, dest)) : 0;
    // выгрузка может начаться в любом пункте после погрузки (частичная выгрузка по пути), доставка — только в конечном
    const nearStop = Math.round(Math.min(...points.slice(1).map((p) => cityById.get(p)).filter(Boolean).map((c) => haversine(last, c)), far || Infinity));
    if (stage === 'unloading' && nearStop > 80) throw L.tbad('gps_far', 'До ближайшего пункта выгрузки ещё {n} км по прямой. Отметить выгрузку можно, когда машина будет ближе 80 км к нему', { n: nearStop }, 409);
    if (stage === 'delivered' && far > 80) throw L.tbad('gps_far', 'До пункта выгрузки ещё {n} км по прямой. Отметить доставку можно, когда машина будет ближе 80 км к нему', { n: far }, 409);
    // рейс не может закончиться быстрее, чем машина способна проехать маршрут: так его не «нарисовать» за минуту
    if (stage === 'delivered' && !(L.DEMO && q1('SELECT sim FROM trips WHERE id = ?', t.id).sim)) {
      const started = q1(`SELECT at FROM trip_events WHERE trip_id = ? AND stage = 'in_transit'`, t.id)?.at;
      tooFast(t, started);
    }
  }
  // без GPS карта не проверяется, но рейс всё равно не может закончиться быстрее, чем машина проедет маршрут
  if (noGps && stage === 'delivered') {
    const started = q1(`SELECT at FROM trip_events WHERE trip_id = ? AND stage = 'in_transit'`, t.id)?.at;
    tooFast(t, started);
  }
  applyStage(t, stage);
  // неотвеченная просьба о рейсе без GPS теряет смысл, когда машина поехала с GPS
  if (t.no_gps === 'asked' && L.STAGES.indexOf(stage) >= L.STAGES.indexOf('in_transit')) run('UPDATE trips SET no_gps = NULL WHERE id = ?', t.id);
  // этапы машины, найденной логистом на площадке, идут и в рейс заказчика (если там их не отметили раньше)
  const p = parentOf(t);
  if (p?.confirmed_at) for (let i = L.STAGES.indexOf(p.stage) + 1; i <= L.STAGES.indexOf(stage); i++) applyStage({ ...p, stage: L.STAGES[i - 1] }, L.STAGES[i]);
}
function applyStage(t, stage) {
  run('UPDATE trips SET stage = ? WHERE id = ?', stage, t.id);
  run('INSERT INTO trip_events(trip_id, stage) VALUES(?, ?)', t.id, stage);
  L.push(tripUsers(t), 'trip', { tripId: t.id });
  const reloc = q1('SELECT kind FROM listings WHERE id = ?', t.listing_id)?.kind === 'relocation';
  notify(staffOf(t.customer_company), {
    kind: 'trip', title: (reloc ? RELOC_STAGE_TITLE : STAGE_TITLE)[stage], vars: routeOf(t.listing_id),
    body: stage === 'delivered' ? (reloc ? 'Проверьте машину и подтвердите приёмку' : 'Проверьте груз и подтвердите доставку') : '', link: `/trip/${t.id}`,
  });
}
/** Объявление закрывается, когда по нему не осталось идущих рейсов и найдены все машины (или рейс сорван). */
function closeListingIfDone(listingId, force = false) {
  if (q1(`SELECT 1 FROM trips WHERE listing_id = ? AND status = 'active'`, listingId)) return;
  const l = q1(`SELECT trucks, ${L.BOOKED('listings')} AS booked FROM listings WHERE id = ?`, listingId);
  if (!force && l.booked < l.trucks) return;
  run(`UPDATE listings SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'active'`, L.now(), listingId);
  run(`UPDATE responses SET status = 'declined' WHERE listing_id = ? AND status = 'sent'`, listingId);
}
function completeTrip(t) {
  // заказчик подтвердил доставку — машина, найденная логистом, тоже довезла: её рейс завершается вместе с этим
  const sub = withTerms(q1(`${TRIP_SQL} WHERE t.parent_trip_id = ? AND t.status = 'active' AND t.stage = 'delivered'`, t.id));
  tx(() => {
    for (const x of sub ? [sub, t] : [t]) {
      run(`UPDATE trips SET status = 'completed', finished_at = ?, share_gps = 0 WHERE id = ?`, L.now(), x.id);
      finishTurnkey(x);
      closeListingIfDone(x.listing_id);
      closeTruckSearch(x.id);
    }
  });
  L.push(tripUsers(t), 'trip', { tripId: t.id });
  if (sub) {
    L.push(tripUsers(sub), 'trip', { tripId: sub.id });
    notify([...staffOf(sub.carrier_company), ...staffOf(sub.customer_company)], { kind: 'trip', title: 'Доставка подтверждена: {route}', vars: routeOf(sub.listing_id), body: 'Оставьте отзыв о партнёре', link: `/trip/${sub.id}` });
  }
}
/** Рейсы, где доставка отмечена, а заказчик не ответил за 72 часа, завершаются сами. */
export function autoCompleteTrips() {
  const limit = new Date(Date.now() - AUTO_COMPLETE_HOURS * 3600_000).toISOString();
  for (const t of q(`${TRIP_SQL} WHERE t.status = 'active' AND t.stage = 'delivered'`).map(withTerms)) {
    if ((deliveredAt(t.id) || L.now()) > limit) continue;
    completeTrip(t);
    notify([...staffOf(t.customer_company), ...staffOf(t.carrier_company)], { kind: 'trip', title: 'Рейс завершён автоматически: {route}', vars: routeOf(t.listing_id), body: 'Оставьте отзыв о партнёре', link: `/trip/${t.id}` });
  }
}

const posSchema = z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), speed: z.number().min(0).max(250).nullable().optional(), sim: z.boolean().optional() });
const positionsSchema = z.object({ points: z.array(z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), speed: z.number().min(0).max(250).nullable().optional(), at: z.string().datetime('Неверное время точки GPS') })).min(1, 'Нет точек GPS').max(300, 'Слишком много точек GPS за раз — не больше 300'), now: z.string().datetime('Неверное время телефона').optional() });
const stageSchema = z.object({ stage: z.enum(L.STAGES) });
const gpsSchema = z.object({ share: z.boolean() });

export default function dealRoutes(app) {
  // ---------- отклики ----------
  const respSchema = z.object({
    message: z.string().trim().min(1).max(1000),
    price: z.number().positive().max(1e9).nullable().optional(),
    currency: z.enum(L.CURRENCIES).default('KZT'),
    // сколько машин предлагает перевозчик (для груза на несколько машин) и какая машина из парка
    trucks: z.number().int().min(1).max(50).default(1),
    vehicleId: z.number().int().positive().nullable().optional(),
    // «под ключ»: и перевозка, и растаможка — только на груз, где нужен таможенный брокер
    turnkey: z.boolean().default(false),
  });
  const freeTrucks = (listingId) => {
    const l = q1(`SELECT trucks, ${L.BOOKED('listings')} AS booked FROM listings WHERE id = ?`, listingId);
    return l.trucks - l.booked;
  };
  app.post('/api/listings/:id/responses', auth, staff, (req, res) => {
    L.requireActiveCompany(req.user);
    L.requireNoPendingReviews(req.user);
    const b = parse(respSchema, req.body);
    const l = q1('SELECT * FROM listings WHERE id = ?', Number(req.params.id));
    if (!l || l.status !== 'active' || !L.seesCompany(req.user, l.company_id) || L.hiddenFrom(l.id, req.user.company_id)) throw bad('not_found', 'Объявление недоступно', 404);
    if (l.company_id === req.user.company_id) throw bad('own', 'Нельзя откликнуться на объявление своей компании');
    L.noSample(l.company_id);
    // компания, которую владелец объявления скрыл, откликнуться не может (ответ тот же, что для закрытого объявления)
    if (q1('SELECT 1 FROM blocks WHERE company_id = ? AND blocked_id = ?', l.company_id, req.user.company_id)) throw bad('not_found', 'Объявление недоступно', 404);
    rateLimit('resp:' + req.user.company_id, 60, 3600_000, 'Слишком много откликов за час — попробуйте позже');
    // новая или непроверенная компания рассылает отклики в меру: каждый отклик — уведомление чужой компании с её текстом
    const me = q1('SELECT verified, created_at FROM companies WHERE id = ?', req.user.company_id);
    if (me.verified !== 'verified' || Date.now() - Date.parse(me.created_at) < 7 * 86400_000)
      rateLimit('resp-day:' + req.user.company_id, 30, 86400_000, 'Новые и непроверенные компании отправляют не больше 30 откликов в сутки. Пройдите проверку компании, чтобы снять предел');
    if (q1('SELECT COUNT(*) AS n FROM responses WHERE listing_id = ? AND company_id = ?', l.id, req.user.company_id).n >= 3)
      throw bad('limit', 'На это объявление вы уже откликались несколько раз — продолжите разговор в чате', 409);
    // брокер оформляет документы, а не занимает машину: свободные машины по объявлению для него не важны
    const broker = l.kind === 'cargo' && isBroker(req.user.company_id);
    // брокер оформляет таможню и не заказывает перевозку: отклик на свободную машину сделал бы его заказчиком рейса
    if (l.kind === 'truck' && isBroker(req.user.company_id)) throw bad('broker', 'Брокер не заказывает перевозку. Груз размещает заказчик — на его объявление вы откликнетесь как брокер', 409);
    if (broker) {
      b.trucks = 1;
      b.vehicleId = null;
      if (q1(`SELECT 1 FROM broker_jobs WHERE listing_id = ? AND status != 'cancelled'`, l.id)) throw bad('broker_chosen', 'Брокер по этому грузу уже выбран', 409);
    } else {
      const free = freeTrucks(l.id);
      if (free <= 0 && l.trucks > 1) throw bad('in_trip', 'Все машины по объявлению уже найдены', 409);
      if (free <= 0) throw bad('in_trip', 'По объявлению уже идёт рейс', 409);
      if (b.trucks > free) throw L.tbad('trucks', 'По объявлению осталось машин: {n}', { n: free }, 409);
    }
    // перегон: откликается перегонщик с профилем и подходящими правами; машин — не больше, чем перегонщиков в компании
    if (l.kind === 'relocation') {
      const me = q1('SELECT relocator, licenses FROM users WHERE id = ?', req.user.id);
      if (!me.relocator) throw bad('relocator', 'Откликаться на перегон может перегонщик: заполните профиль «Я перегонщик» в разделе «Перегон»', 409);
      if (!L.licensesFit(L.j(l.licenses, []), L.j(me.licenses, []))) throw bad('licenses', 'Для этой заявки нужны другие категории прав', 409);
      const drivers = q1('SELECT COUNT(*) AS n FROM users WHERE company_id = ? AND relocator = 1', req.user.company_id).n;
      if (b.trucks > drivers) throw L.tbad('trucks', 'Перегонщиков в вашей компании: {n} — машин в отклике не может быть больше', { n: drivers }, 409);
    }
    if (b.turnkey) {
      if (broker || l.kind !== 'cargo' || !L.j(l.flags, []).includes('customs'))
        throw bad('turnkey', 'Перевозку с растаможкой предлагают на груз, где заказчику нужен таможенный брокер', 400);
      if (q1(`SELECT 1 FROM broker_jobs WHERE listing_id = ? AND status != 'cancelled'`, l.id)) throw bad('broker_chosen', 'Растаможка по этому грузу уже выбрана — откликнитесь только на перевозку', 409);
    }
    if (b.vehicleId && !q1('SELECT 1 FROM vehicles WHERE id = ? AND company_id = ?', b.vehicleId, req.user.company_id)) throw bad('vehicle', 'Машина не найдена в вашем парке', 404);
    if (q1(`SELECT 1 FROM responses WHERE listing_id = ? AND company_id = ? AND status = 'sent'`, l.id, req.user.company_id)) throw bad('duplicate', 'Вы уже откликнулись', 409);
    const out = tx(() => {
      const id = insert('INSERT INTO responses(listing_id, user_id, company_id, message, price, currency, trucks, vehicle_id, turnkey) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)',
        l.id, req.user.id, req.user.company_id, b.message, b.price ?? null, b.currency, l.kind === 'truck' ? 1 : b.trucks, b.vehicleId ?? null, b.turnkey ? 1 : 0);
      let chat = q1('SELECT id FROM chats WHERE listing_id = ? AND peer_company = ?', l.id, req.user.company_id);
      if (!chat) chat = { id: insert('INSERT INTO chats(listing_id, owner_id, peer_id, owner_company, peer_company) VALUES(?, ?, ?, ?, ?)', l.id, l.user_id, req.user.id, l.company_id, req.user.company_id) };
      return { id, chatId: chat.id };
    });
    const sym = { KZT: '₸', USD: '$', RUB: '₽' }[b.currency] || b.currency;
    const v = b.vehicleId ? q1('SELECT brand, plate FROM vehicles WHERE id = ?', b.vehicleId) : null;
    const extra = [
      b.turnkey ? '— возьмём и растаможку: цена — за перевозку и таможенное оформление вместе' : '',
      b.price ? `— ${String(Math.round(b.price)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ${sym}${b.trucks > 1 ? ' за машину' : ''}` : '',
      l.kind !== 'truck' && b.trucks > 1 ? `— машин: ${b.trucks}` : '',
      v ? `— машина: ${v.brand}${v.plate ? `, ${v.plate}` : ''}` : '',
    ].filter(Boolean);
    postMessage(out.chatId, req.user, [b.message, ...extra].join('\n'), null, { silent: true });
    forgetRecommendations(req.user.id);
    L.push(staffOf(l.company_id), 'response', { listingId: l.id });
    // отклик брокера сразу видно: кто он и куда смотреть — в «Откликах», где брокеры собраны отдельно
    if (broker) {
      const who = q1('SELECT name FROM companies WHERE id = ?', req.user.company_id).name;
      notify(staffOf(l.company_id), { kind: 'response', title: 'Отклик таможенного брокера: {route}', vars: { ...routeOf(l.id), name: who }, body: 'Брокер «{name}» предлагает оформить таможню', link: '/cabinet/responses' });
    } else if (b.turnkey) {
      notify(staffOf(l.company_id), { kind: 'response', title: 'Отклик с растаможкой: {route}', vars: routeOf(l.id), body: 'Перевозка и таможенное оформление одной компанией', link: '/cabinet/responses' });
    } else notify(staffOf(l.company_id), { kind: 'response', title: 'Новый отклик: {route}', vars: routeOf(l.id), body: b.message.slice(0, 140), link: `/listing/${l.id}` });
    track(req, 'Response Sent', { kind: l.kind, broker, turnkey: !!b.turnkey, has_price: b.price != null });
    res.json(out);
  });

  app.get('/api/responses', auth, (req, res) => {
    const rows = (where, p) =>
      q(
        `SELECT r.id, r.message, r.price, r.currency, r.status, r.trucks, r.turnkey, r.created_at AS createdAt, r.listing_id AS listingId,
           l.kind, l.from_id AS fromId, l.to_id AS toId, l.status AS listingStatus, l.rate AS listingRate, l.currency AS listingCurrency, u.name AS userName, c.name AS companyName, c.id AS companyId,
           lc.name AS ownerCompany, lc.id AS ownerCompanyId, c.kind AS companyKind, c.verified AS companyVerified,
           (SELECT rating FROM company_stats cs WHERE cs.id = r.company_id) AS companyRating,
           (SELECT id FROM chats ch WHERE ch.listing_id = r.listing_id AND ch.peer_company = r.company_id) AS chatId,
           (SELECT id FROM trips t WHERE t.response_id = r.id ORDER BY t.id LIMIT 1) AS tripId,
           (SELECT id FROM broker_jobs bj WHERE bj.response_id = r.id) AS brokerJobId,
           v.brand AS vehicleBrand, v.plate AS vehiclePlate
         FROM responses r JOIN listings l ON l.id = r.listing_id JOIN users u ON u.id = r.user_id
         LEFT JOIN vehicles v ON v.id = r.vehicle_id AND v.company_id = r.company_id
         JOIN companies c ON c.id = r.company_id JOIN companies lc ON lc.id = l.company_id
         WHERE ${where} ORDER BY r.id DESC LIMIT 200`,
        p,
      ).map((r) => ({ ...r, turnkey: !!r.turnkey, company: L.companyMap().get(r.companyId) || L.companyById(r.companyId) }));
    const same = L.sameSide(req.user);
    res.json({
      incoming: rows(`l.company_id = :c AND r.status != 'withdrawn'`, { c: req.user.company_id }).filter((r) => same(r.companyId)),
      outgoing: rows('r.company_id = :c', { c: req.user.company_id }).filter((r) => same(r.ownerCompanyId)),
    });
  });

  app.post('/api/responses/:id/:action', auth, staff, (req, res) => {
    const { action } = req.params;
    let tripId = null;
    let brokerJobId = null;
    // проверка состояния и запись — одной транзакцией, чтобы два одновременных «принять» не создали два рейса
    const r = tx(() => {
      const row = q1(
        `SELECT r.*, l.company_id AS owner_company, l.user_id AS owner_user, l.kind, l.rate, l.currency AS l_currency, l.status AS l_status, l.trucks AS l_trucks,
           l.parent_trip_id
         FROM responses r JOIN listings l ON l.id = r.listing_id WHERE r.id = ?`,
        Number(req.params.id),
      );
      if (!row) throw bad('not_found', 'Отклик не найден', 404);
      if (row.status !== 'sent') throw bad('state', 'Отклик уже обработан', 409);
      const isOwner = row.owner_company === req.user.company_id;
      const isAuthor = row.company_id === req.user.company_id;
      if (action === 'withdraw' && isAuthor) run(`UPDATE responses SET status = 'withdrawn' WHERE id = ?`, row.id);
      else if (action === 'decline' && isOwner) run(`UPDATE responses SET status = 'declined' WHERE id = ?`, row.id);
      else if (action === 'accept' && isOwner) {
        // заблокированная компания рейсов не начинает — ни своим решением, ни по своему отклику
        L.requireActiveCompany(req.user);
        if (q1('SELECT banned FROM companies WHERE id = ?', row.company_id)?.banned) throw bad('banned', 'Эта компания заблокирована модератором — принять её отклик нельзя', 409);
        // брокер по грузу: не рейс, а таможенное оформление; машины по объявлению он не занимает
        if (row.kind === 'cargo' && isBroker(row.company_id)) {
          brokerJobId = chooseBroker(row, { user: row.owner_user, company: row.owner_company }, { user: row.user_id, company: row.company_id });
          return row;
        }
        if (row.l_status !== 'active') throw bad('state', 'Объявление уже закрыто', 409);
        const free = freeTrucks(row.listing_id);
        if (free <= 0 && row.l_trucks > 1) throw bad('in_trip', 'Все машины по объявлению уже найдены', 409);
        if (free <= 0) throw bad('in_trip', 'По объявлению уже идёт рейс', 409);
        // окно принятия обещает столько рейсов, сколько машин в отклике: молча создать меньше нельзя
        if ((row.trucks || 1) > free)
          throw L.tbad('trucks', 'Нужно ещё машин: {n}, а в отклике — {m}. Напишите перевозчику: он отзовёт отклик и отправит новый на {n}', { n: free, m: row.trucks }, 409);
        // заказчик — тот, чей груз; перевозчик — тот, чей транспорт
        const owner = { user: row.owner_user, company: row.owner_company };
        const peer = { user: row.user_id, company: row.company_id };
        const [customer, carrier] = row.kind === 'truck' ? [peer, owner] : [owner, peer];
        // брокер оформляет документы, а не везёт груз: рейс с ним как с перевозчиком не создаётся
        if (q1('SELECT kind FROM companies WHERE id = ?', carrier.company)?.kind === 'broker')
          throw bad('broker', 'Брокер не перевозит груз — договоритесь об услугах в чате', 409);
        // машину искали под рейс заказчика: он должен ещё идти и не быть в пути
        if (row.parent_trip_id) {
          const p = q1('SELECT status, stage FROM trips WHERE id = ?', row.parent_trip_id);
          if (!p || p.status !== 'active' || L.STAGES.indexOf(p.stage) >= L.STAGES.indexOf('in_transit'))
            throw bad('state', 'Рейс, под который вы искали машину, уже завершён или груз в пути', 409);
          if (activeSubTrip(row.parent_trip_id)) throw bad('in_trip', 'По объявлению уже идёт рейс', 409);
          // рейс по цепочке «заказчик → логист → перевозчик» идёт только с GPS: согласие «без GPS» снимается
          if (q1('SELECT no_gps FROM trips WHERE id = ?', row.parent_trip_id)?.no_gps) run('UPDATE trips SET no_gps = NULL WHERE id = ?', row.parent_trip_id);
        }
        run(`UPDATE responses SET status = 'accepted' WHERE id = ?`, row.id);
        const terms = JSON.stringify(q1(TERMS_SQL, row.listing_id));
        // машина, предложенная в отклике, подставляется в рейс; водителя перевозчик назначает при подтверждении
        const v = row.vehicle_id ? q1('SELECT brand, plate, body_type FROM vehicles WHERE id = ? AND company_id = ?', row.vehicle_id, row.company_id) : null;
        // на груз из нескольких машин — отдельный рейс на каждую машину: у каждой свой водитель, GPS и этапы
        const n = Math.min(row.trucks || 1, free);
        // перегон: машина — заказчика (марка из заявки), за рулём сам откликнувшийся перегонщик — рейс сразу подтверждён.
        // Если перегонщиков несколько (компания взяла несколько машин), водителей она назначает сама.
        const reloc = row.kind === 'relocation' ? q1('SELECT l.brand, u.name, u.phone FROM listings l, users u WHERE l.id = ? AND u.id = ?', row.listing_id, row.user_id) : null;
        for (let i = 0; i < n; i++) {
          const id = insert(
            `INSERT INTO trips(listing_id, response_id, customer_user, customer_company, carrier_user, carrier_company, price, currency, track_token, driver_token, terms, vehicle_brand, plate)
             VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            row.listing_id, row.id, customer.user, customer.company, carrier.user, carrier.company,
            row.price ?? row.rate ?? null, row.price ? row.currency : row.l_currency, L.token(12), L.token(18), terms,
            n === 1 && v ? v.brand : '', n === 1 && v ? v.plate : '',
          );
          run(`INSERT INTO trip_events(trip_id, stage) VALUES(?, 'planned')`, id);
          if (n === 1 && v?.body_type) run('UPDATE trips SET vehicle_body = ? WHERE id = ?', v.body_type, id);
          if (row.parent_trip_id) run('UPDATE trips SET parent_trip_id = ? WHERE id = ?', row.parent_trip_id, id);
          if (reloc) {
            run('UPDATE trips SET vehicle_brand = ? WHERE id = ?', reloc.brand, id);
            if (n === 1) run('UPDATE trips SET driver_user = ?, driver_name = ?, driver_phone = ?, confirmed_at = ? WHERE id = ?', row.user_id, reloc.name, reloc.phone, L.now(), id);
          }
          tripId ??= id;
        }
        // «под ключ»: растаможку берёт тот же перевозчик — оформление привязано к его (первому) рейсу.
        // Заказчик снял отметку «Нужен таможенный брокер» — растаможки по грузу больше нет (отклик отклоняется при правке)
        if (row.turnkey) brokerJobId = chooseTurnkey(row, customer, carrier, tripId);
        row.tripsMade = n;
        declineFullResponses(row.listing_id);
      } else throw bad('forbidden', 'Действие недоступно', 403);
      return row;
    });
    const both = [...staffOf(r.owner_company), ...staffOf(r.company_id)];
    if (action === 'decline') notify(staffOf(r.company_id), { kind: 'response', title: 'Отклик отклонён: {route}', vars: routeOf(r.listing_id), link: `/listing/${r.listing_id}` });
    if (tripId) {
      L.push(both, 'trip', { tripId });
      // подтвердить рейс — машину и водителя — должен перевозчик
      const carrierCompany = r.kind === 'truck' ? r.owner_company : r.company_id;
      notify(staffOf(r.company_id), { kind: 'trip', title: 'Отклик принят — рейс создан: {route}', vars: routeOf(r.listing_id), link: `/trip/${tripId}` });
      // отметка в переписке: видно, с какого сообщения началась сделка (о ней уже ушло уведомление — без push)
      const chat = q1('SELECT id FROM chats WHERE listing_id = ? AND peer_company = ?', r.listing_id, r.company_id);
      if (chat) postMessage(chat.id, req.user, r.tripsMade > 1 ? `Отклик принят — создано рейсов: ${r.tripsMade}` : `Отклик принят — создан рейс №${tripId}`, null, { silent: true });
      const autoConfirmed = r.kind === 'relocation' && q1('SELECT confirmed_at FROM trips WHERE id = ?', tripId)?.confirmed_at;
      // несколько машин — несколько рейсов: ссылка ведёт в список, где видны все, а не только первый
      if (carrierCompany === r.company_id && !autoConfirmed) notify(staffOf(carrierCompany), r.tripsMade > 1
        ? { kind: 'trip', title: 'Подтвердите рейс: {route}', vars: { ...routeOf(r.listing_id), n: r.tripsMade }, body: 'Рейсов: {n} — в каждом укажите машину и водителя', link: '/cabinet/trips' }
        : { kind: 'trip', title: 'Подтвердите рейс: {route}', vars: routeOf(r.listing_id), body: 'Укажите машину и водителя', link: `/trip/${tripId}` });
    }
    if (brokerJobId) afterChoose(brokerJobId);
    L.push(both, 'response', { listingId: r.listing_id });
    track(req, 'Response Decided', { kind: r.kind, action, broker: !!brokerJobId && !tripId });
    res.json({ ok: true, tripId, brokerJobId });
  });

  // ---------- чат ----------
  app.get('/api/chats', auth, staff, (req, res) => {
    const same = L.sameSide(req.user);
    res.json(
      q(
        `SELECT c.id, c.listing_id AS listingId, l.kind, l.from_id AS fromId, l.to_id AS toId, pc.name AS peerCompany, pc.id AS peerCompanyId, pc.kind AS peerKind,
           (SELECT text FROM messages m WHERE m.chat_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastText,
           (SELECT created_at FROM messages m WHERE m.chat_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastAt,
           (SELECT u.name FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.chat_id = c.id AND u.company_id != :c ORDER BY m.id DESC LIMIT 1) AS peerName,
           (SELECT COUNT(*) FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.chat_id = c.id AND m.is_read = 0 AND u.company_id != :c) AS unread,
           pu.phone AS peerPhone, pu.settings AS peerSettings, pu.company_id AS peerUserCompany
         FROM chats c JOIN listings l ON l.id = c.listing_id
         JOIN users pu ON pu.id = CASE WHEN c.owner_company = :c THEN c.peer_id ELSE c.owner_id END
         JOIN companies pc ON pc.id = CASE WHEN c.owner_company = :c THEN c.peer_company ELSE c.owner_company END
         WHERE c.owner_company = :c OR c.peer_company = :c ORDER BY lastAt DESC LIMIT 300`,
        { c: req.user.company_id },
      ).filter((c) => same(c.peerCompanyId)).map(({ peerSettings, peerUserCompany, ...c }) => {
        // если одна из компаний скрыла другую, переписка закрыта и контакты не показываем
        const blocked = !!q1('SELECT 1 FROM blocks WHERE (company_id = :a AND blocked_id = :b) OR (company_id = :b AND blocked_id = :a)', { a: req.user.company_id, b: c.peerCompanyId });
        return { ...c, blocked, peerPhone: blocked ? null : L.phoneFor(req.user, { phone: c.peerPhone, settings: peerSettings, company_id: peerUserCompany }) };
      }),
    );
  });
  app.get('/api/chats/:id/messages', auth, staff, (req, res) => {
    const chat = chatOf(req);
    const changed = run(
      `UPDATE messages SET is_read = 1 WHERE chat_id = ? AND is_read = 0 AND sender_id NOT IN (SELECT id FROM users WHERE company_id = ?)`,
      chat.id, req.user.company_id,
    ).changes;
    if (changed) L.push(chatUsers(chat), 'read', { chatId: chat.id });
    // переписку открыли — о следующем сообщении снова сообщим сразу
    for (const u of staffOf(req.user.company_id)) lastMsgPush.delete(`${chat.id}:${u}`);
    res.json(
      q(
        `SELECT m.id, m.sender_id AS senderId, u.name AS senderName, u.company_id AS companyId, m.text, m.is_read AS isRead, m.created_at AS createdAt,
           f.id AS f_id, f.filename AS f_name, f.mime AS f_mime, f.kind AS f_kind, f.size AS f_size
         FROM messages m JOIN users u ON u.id = m.sender_id LEFT JOIN files f ON f.id = m.file_id
         WHERE m.chat_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT 300`,
        // ?before=<id> — более ранние сообщения: длинная переписка подгружается порциями
        chat.id, Number(req.query.before) > 0 ? Number(req.query.before) : Number.MAX_SAFE_INTEGER,
      )
        .reverse()
        .map((m) => ({
          id: m.id, senderName: m.senderName, text: m.text, createdAt: m.createdAt, isRead: !!m.isRead, mine: m.companyId === req.user.company_id, me: m.senderId === req.user.id,
          // warn — в чужом сообщении просят код из SMS или перевод на карту: клиент показывает под ним предупреждение
          warn: m.companyId !== req.user.company_id && L.scamHint(m.text),
          file: m.f_id ? { id: m.f_id, filename: m.f_name, mime: m.f_mime, kind: m.f_kind, size: m.f_size } : null,
        })),
    );
  });
  app.post('/api/chats/:id/messages', auth, staff, (req, res) => {
    const chat = chatOf(req);
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(2000) }), req.body);
    requireChatAllowed(req.user, chat);
    rateLimit('msg:' + req.user.id, 30, 60_000, 'Слишком много сообщений — подождите минуту');
    if (q1('SELECT 1 FROM blocks WHERE (company_id = :a AND blocked_id = :b) OR (company_id = :b AND blocked_id = :a)', { a: chat.owner_company, b: chat.peer_company }))
      throw bad('blocked', 'Переписка недоступна: одна из компаний скрыла другую', 403);
    const msgId = postMessage(chat.id, req.user, text);
    track(req, 'Message Sent', { has_file: false });
    res.json({ id: msgId });
  });

  // файл в чате: фото груза, документы, реквизиты — сообщением со ссылкой на файл
  app.post('/api/chats/:id/files', auth, staff, (req, res) => {
    const chat = chatOf(req);
    const b = parse(fileSchema, req.body);
    requireChatAllowed(req.user, chat);
    rateLimit('file:' + req.user.id, 30, 3600_000, 'Слишком много файлов за час — попробуйте позже');
    if (q1('SELECT 1 FROM blocks WHERE (company_id = :a AND blocked_id = :b) OR (company_id = :b AND blocked_id = :a)', { a: chat.owner_company, b: chat.peer_company }))
      throw bad('blocked', 'Переписка недоступна: одна из компаний скрыла другую', 403);
    const fileId = saveFile(b, { scope: 'chat', refId: chat.id, userId: req.user.id, companyId: req.user.company_id });
    const msgId = postMessage(chat.id, req.user, `📎 ${b.filename}`, fileId);
    track(req, 'Message Sent', { has_file: true });
    res.json({ id: msgId, fileId });
  });
  // Просмотр файла — только участникам чата или рейса (водителю из команды — только своего рейса).
  app.get('/api/files/:id', auth, (req, res) => {
    const f = q1('SELECT * FROM files WHERE id = ?', Number(req.params.id));
    const deny = () => bad('not_found', 'Файл не найден', 404);
    if (!f) throw deny();
    if (f.scope === 'chat') {
      const chat = q1('SELECT * FROM chats WHERE id = ?', f.ref_id);
      if (!chat || req.user.company_role === 'driver' || (chat.owner_company !== req.user.company_id && chat.peer_company !== req.user.company_id)) throw deny();
    } else {
      const t = q1('SELECT * FROM trips WHERE id = ?', f.ref_id);
      if (!t || (t.customer_company !== req.user.company_id && t.carrier_company !== req.user.company_id)) throw deny();
      if (req.user.company_role === 'driver' && t.driver_user !== req.user.id) throw deny();
    }
    sendFile(res, f);
  });

  // ---------- рейсы ----------
  app.post('/api/trips/:id/files', auth, (req, res) => {
    const t = tripOf(req);
    const b = parse(fileSchema, req.body);
    rateLimit('file:' + req.user.id, 30, 3600_000, 'Слишком много файлов за час — попробуйте позже');
    res.json({ id: addTripFile(t, b, req.user) });
  });
  // водитель по ссылке: фото груза при погрузке, подписанная ТТН при выгрузке
  app.post('/api/drive/:token/files', (req, res) => {
    const t = tripByDriverToken(req);
    const b = parse(fileSchema, req.body);
    rateLimit('file:drive:' + t.id, 30, 3600_000, 'Слишком много файлов за час — попробуйте позже');
    res.json({ id: addTripFile(t, b, null) });
  });
  app.get('/api/drive/:token/files/:fid', (req, res) => {
    const t = tripByDriverToken(req);
    const f = q1(`SELECT * FROM files WHERE id = ? AND scope = 'trip' AND ref_id = ?`, Number(req.params.fid), t.id);
    if (!f) throw bad('not_found', 'Файл не найден', 404);
    sendFile(res, f);
  });

  app.get('/api/trips', auth, (req, res) => {
    // водитель из команды видит только свои рейсы
    const driver = req.user.company_role === 'driver';
    // рейсы прежней компании водителю, перешедшему в другую, не показываются (открыть их он и так не мог)
    const where = driver ? 't.driver_user = :u AND (t.customer_company = :c OR t.carrier_company = :c)' : '(t.customer_company = :c OR t.carrier_company = :c)';
    const same = L.sameSide(req.user);
    res.json(
      q(`${TRIP_SQL} WHERE ${where} ORDER BY (t.status = 'active') DESC, t.id DESC LIMIT 200`, driver ? { u: req.user.id, c: req.user.company_id } : { c: req.user.company_id })
        .filter((t) => same(t.customer_company === req.user.company_id ? t.carrier_company : t.customer_company))
        .map((t) => tripOut(withTerms(t), req.user)),
    );
  });
  app.get('/api/trips/:id', auth, (req, res) => res.json(tripOut(tripOf(req), req.user, true)));

  // ТТН и путевой лист: правки полей бланка, которые компания внесла перед печатью. Сам бланк собирает сайт из рейса.
  // ТТН правят обе стороны (заказчик обычно и есть грузоотправитель), путевой лист — только перевозчик.
  const tripDoc = (req) => {
    const t = tripOf(req);
    const kind = String(req.params.kind);
    if (!Object.hasOwn(TRIP_DOC_SIDES, kind)) throw bad('not_found', 'Такого документа нет', 404);
    const side = t.carrier_company === req.user.company_id ? 'carrier' : 'customer';
    if (!TRIP_DOC_SIDES[kind].includes(side)) throw bad('forbidden', 'Путевой лист оформляет перевозчик', 403);
    return { t, kind };
  };
  app.get('/api/trips/:id/docs/:kind', auth, staff, (req, res) => {
    const { t, kind } = tripDoc(req);
    const row = q1('SELECT data, updated_at FROM trip_docs WHERE trip_id = ? AND company_id = ? AND kind = ?', t.id, req.user.company_id, kind);
    res.json({ data: row ? L.j(row.data, {}) : {}, updatedAt: row?.updated_at || null });
  });
  app.put('/api/trips/:id/docs/:kind', auth, staff, (req, res) => {
    const { t, kind } = tripDoc(req);
    const { data } = parse(tripDocSchema, req.body);
    rateLimit('tripdoc:' + req.user.id, 120, 3600_000, 'Слишком много сохранений за час — попробуйте позже');
    run(`INSERT INTO trip_docs(trip_id, company_id, kind, data, user_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(trip_id, company_id, kind) DO UPDATE SET data = excluded.data, user_id = excluded.user_id, updated_at = excluded.updated_at`,
      t.id, req.user.company_id, kind, JSON.stringify(data), req.user.id, L.now());
    res.json({ ok: true });
  });

  // Публичная ссылка отслеживания — без входа и без контактов сторон.
  app.get('/api/track/:token', (req, res) => {
    const t = withTerms(q1(`${TRIP_SQL} WHERE t.track_token = ?`, String(req.params.token)));
    // ссылка действует, пока идёт рейс, и ещё двое суток после него
    // сорванный и отменённый рейс получателю не показываем: машина к нему не едет
    if (!t || t.status === 'failed' || t.status === 'cancelled' || (t.finished_at && Date.now() - Date.parse(t.finished_at) > TRACK_LINK_HOURS * 3600_000)) throw bad('not_found', 'Ссылка недействительна', 404);
    const out = tripOut(t, null, true, 'public');
    // что именно и сколько везёт машина, по ссылке не видно: утёкшая ссылка не должна быть наводкой
    Object.assign(out, { cargoType: null, weight: null, volume: null });
    // получателю хватает маршрута, этапа и положения машины: ни цены, ни заказчика, ни ссылок на объявление.
    // Название перевозчика нужно, чтобы узнать машину на погрузке.
    delete out.listingId;
    out.carrier = { name: t.carrier_name };
    out.customer = {};
    if (!t.share_gps && t.status === 'active') Object.assign(out, { position: null, track: [], remainingKm: null, etaHours: null });
    res.json(out);
  });

  // Сотрудник перевозчика ведёт рейс из приложения.
  const carrierOnly = (req) => {
    const t = tripOf(req);
    if (t.carrier_company !== req.user.company_id) throw bad('forbidden', 'Это действие выполняет перевозчик', 403);
    return t;
  };
  app.post('/api/trips/:id/stage', auth, (req, res) => {
    const t = carrierOnly(req);
    const { stage } = parse(stageSchema, req.body);
    setStage(t, stage);
    track(req, 'Trip Stage Changed', { kind: t.l_kind, stage, by: req.user.company_role === 'driver' ? 'team_driver' : 'carrier' });
    res.json({ ok: true });
  });
  app.post('/api/trips/:id/gps', auth, (req, res) => {
    setGps(carrierOnly(req), parse(gpsSchema, req.body).share);
    res.json({ ok: true });
  });
  app.post('/api/trips/:id/position', auth, (req, res) => res.json(addPosition(carrierOnly(req), parse(posSchema, req.body))));
  app.post('/api/trips/:id/positions', auth, (req, res) => {
    const b = parse(positionsSchema, req.body);
    res.json(addPositions(carrierOnly(req), b.points, b.now));
  });

  // Водитель без аккаунта ведёт рейс по личной ссылке: видит маршрут и контакт на погрузке, но не цену.
  app.get('/api/drive/:token', (req, res) => res.json(tripOut(tripByDriverToken(req), null, true, 'driver')));
  app.post('/api/drive/:token/stage', (req, res) => {
    const t = tripByDriverToken(req);
    const { stage } = parse(stageSchema, req.body);
    setStage(t, stage);
    // водитель по ссылке без аккаунта — событие только от его устройства (если сайт его передал)
    track(req, 'Trip Stage Changed', { kind: t.l_kind, stage, by: 'driver_link' });
    res.json({ ok: true });
  });
  app.post('/api/drive/:token/gps', (req, res) => {
    setGps(tripByDriverToken(req), parse(gpsSchema, req.body).share);
    res.json({ ok: true });
  });
  app.post('/api/drive/:token/position', (req, res) => res.json(addPosition(tripByDriverToken(req), parse(posSchema, req.body))));
  app.post('/api/drive/:token/positions', (req, res) => {
    const b = parse(positionsSchema, req.body);
    res.json(addPositions(tripByDriverToken(req), b.points, b.now));
  });
  // Перевозчик может выпустить новую ссылку, если прежняя попала не тому человеку.
  app.post('/api/trips/:id/driver-link', auth, staff, (req, res) => {
    const t = carrierOnly(req);
    const driverToken = L.token(18);
    run('UPDATE trips SET driver_token = ? WHERE id = ?', driverToken, t.id);
    res.json({ driverToken });
  });

  // Перевозчик подтверждает рейс: какая машина поедет и кто за рулём. Пока груз не в пути, машину и водителя можно заменить.
  const assignSchema = z.object({
    vehicleId: z.number().int().positive().nullable().optional(),
    brand: z.string().trim().max(60).default(''),
    plate: z.string().trim().max(20).default(''),
    trailerPlate: z.string().trim().max(20).default(''),
    driverUserId: z.number().int().positive().nullable().optional(),
    driverName: z.string().trim().max(100).default(''),
    driverPhone: z.string().trim().max(20).default(''),
    // предложить заказчику рейс без GPS (нужно его согласие); не передано — как было
    noGps: z.boolean().optional(),
  });
  app.post('/api/trips/:id/assign', auth, staff, (req, res) => {
    const t = carrierOnly(req);
    const b = parse(assignSchema, req.body);
    // каждая замена — уведомление заказчику и водителю: повторами их не засыпать
    L.rateLimit('assign:' + t.id, 10, 3600_000);
    if (t.status !== 'active') throw bad('state', 'Рейс уже завершён', 409);
    if (L.STAGES.indexOf(t.stage) >= L.STAGES.indexOf('in_transit')) throw bad('state', 'Груз уже в пути — машину и водителя заменить нельзя', 409);
    if (activeSubTrip(t.id)) throw bad('linked', 'Машину и водителя на этот рейс указывает перевозчик, найденный по вашему объявлению. Чтобы поменять их, отмените рейс с ним', 409);
    if (b.noGps && !t.no_gps && parentOf(t)) throw bad('linked', 'Этот рейс связан с рейсом другого заказчика — без GPS его не провести', 409);
    // отказ «без GPS» — до замены машины: иначе номер уже заменён и заказчику ушло уведомление, а ответ — ошибка
    if (b.noGps && !t.no_gps && t.l_kind === 'relocation') throw bad('relocation', 'Перегон идёт только с GPS', 409);
    if (b.noGps && !t.no_gps && q1(`SELECT 1 FROM listings WHERE parent_trip_id = ? AND status = 'active'`, t.id)) throw bad('linked', 'Под этот рейс вы ищете машину на площадке — без GPS его не провести', 409);
    let { brand, plate } = b;
    let bodyType = null;
    if (b.vehicleId) {
      const v = q1('SELECT brand, plate, body_type FROM vehicles WHERE id = ? AND company_id = ?', b.vehicleId, req.user.company_id);
      if (!v) throw bad('vehicle', 'Машина не найдена в вашем парке', 404);
      ({ brand, plate } = v);
      bodyType = v.body_type;
    }
    let { driverName, driverPhone } = b;
    let driverUser = null;
    if (b.driverUserId) {
      const d = q1('SELECT id, name, phone FROM users WHERE id = ? AND company_id = ?', b.driverUserId, req.user.company_id);
      if (!d) throw bad('driver', 'Водитель не найден в вашей команде', 404);
      [driverUser, driverName, driverPhone] = [d.id, d.name, d.phone];
    }
    plate = plate.toUpperCase().replace(/\s+/g, ' ');
    // при перегоне у новой машины или спецтехники номера может ещё не быть
    const reloc = t.l_kind === 'relocation';
    if (!reloc && plate.length < 4) throw bad('validation', 'Госномер: укажите номер машины', 400);
    if (!brand && reloc) brand = t.vehicle_brand || t.l_brand || '';
    if (!brand) throw bad('validation', 'Марка: укажите марку машины', 400);
    // имя попадает в уведомление заказчику — те же правила, что для имён на площадке
    if (driverName.length < 2 || (!driverUser && !L.nameOk(driverName))) throw bad('validation', 'Водитель: укажите имя водителя', 400);
    // водитель из «Сотрудников» без телефона: понятный текст вместо общего «некорректный номер»
    if (!driverPhone.replace(/\D/g, '')) throw bad('validation', 'Водитель: укажите телефон водителя', 400);
    driverPhone = L.normPhone(driverPhone);
    const v = { brand, plate, bodyType, trailerPlate: b.trailerPlate.toUpperCase(), driverUser, driverName, driverPhone };
    if (!t.confirmed_at) track(req, 'Trip Confirmed', { kind: t.l_kind, driver: driverUser ? 'team' : 'phone' });
    confirmTrip(t, v);
    if (driverUser && driverUser !== t.driver_user) notify(driverUser, { kind: 'trip', title: 'Вас назначили на рейс: {route}', vars: routeOf(t.listing_id), link: `/trip/${t.id}` });
    // прежнему водителю рейс больше не открывается — говорим, что ехать не нужно
    if (t.driver_user && t.driver_user !== driverUser && t.driver_user !== req.user.id) notify(t.driver_user, { kind: 'trip', title: 'Вас сняли с рейса: {route}', vars: routeOf(t.listing_id), link: '/cabinet/trips' });
    // машина найдена логистом на площадке — она же едет в рейсе его заказчика. Водитель чужой компании в рейс заказчика
    // не записывается: иначе он увидел бы цену и переписку логиста с заказчиком
    const p = parentOf(t);
    if (p) confirmTrip(p, { ...v, driverUser: null });
    if (b.noGps !== undefined) askNoGps(t, b.noGps);
    res.json({ ok: true });
  });

  /** Перевозчик предлагает рейс без GPS или возвращает GPS. Пока заказчик не согласился, GPS обязателен. */
  function askNoGps(t, want) {
    const cur = t.no_gps || null;
    if (want && cur) return;
    if (!want && !cur) return;
    if (want) {
      // перегон идёт своим ходом на чужой машине: заказчик должен видеть её на карте
      if (t.l_kind === 'relocation') throw bad('relocation', 'Перегон идёт только с GPS', 409);
      // рейс по цепочке «заказчик → логист → перевозчик»: третий участник своего согласия не давал
      if (parentOf(t) || activeSubTrip(t.id)) throw bad('linked', 'Этот рейс связан с рейсом другого заказчика — без GPS его не провести', 409);
      if (q1(`SELECT 1 FROM listings WHERE parent_trip_id = ? AND status = 'active'`, t.id)) throw bad('linked', 'Под этот рейс вы ищете машину на площадке — без GPS его не провести', 409);
      run(`UPDATE trips SET no_gps = 'asked' WHERE id = ?`, t.id);
      notify(staffOf(t.customer_company), { kind: 'trip', title: 'Перевозчик предлагает рейс без GPS: {route}', vars: routeOf(t.listing_id), body: 'Этапы будут отмечаться без проверки по карте. Согласитесь или откажитесь в рейсе', link: `/trip/${t.id}` });
    } else {
      run('UPDATE trips SET no_gps = NULL WHERE id = ?', t.id);
      if (cur === 'agreed') notify(staffOf(t.customer_company), { kind: 'trip', title: 'Рейс снова с GPS: {route}', vars: routeOf(t.listing_id), link: `/trip/${t.id}` });
    }
    L.push(tripUsers(t), 'trip', { tripId: t.id });
  }

  // Заказчик отвечает на предложение ехать без GPS. Согласие — до выезда: потом изменить нельзя.
  app.post('/api/trips/:id/no-gps', auth, staff, (req, res) => {
    const t = tripOf(req);
    const { agree } = parse(z.object({ agree: z.boolean() }), req.body);
    if (t.customer_company !== req.user.company_id) throw bad('forbidden', 'Отвечает заказчик', 403);
    if (t.status !== 'active') throw bad('state', 'Рейс уже завершён', 409);
    // согласие можно отозвать до выезда: рейс снова с GPS
    if (!agree && t.no_gps === 'agreed') {
      if (L.STAGES.indexOf(t.stage) >= L.STAGES.indexOf('in_transit')) throw bad('state', 'Груз уже в пути — изменить нельзя', 409);
      run('UPDATE trips SET no_gps = NULL WHERE id = ?', t.id);
      notify(staffOf(t.carrier_company), { kind: 'trip', title: 'Рейс снова с GPS: {route}', vars: routeOf(t.listing_id), body: 'Заказчик отозвал согласие на рейс без GPS', link: `/trip/${t.id}` });
      L.push(tripUsers(t), 'trip', { tripId: t.id });
      return res.json({ ok: true });
    }
    if (t.no_gps === 'agreed') throw bad('state', 'Вы уже согласились на рейс без GPS', 409);
    if (t.no_gps !== 'asked') throw bad('state', 'Перевозчик не предлагал рейс без GPS', 409);
    if (L.STAGES.indexOf(t.stage) >= L.STAGES.indexOf('in_transit')) throw bad('state', 'Груз уже в пути — изменить нельзя', 409);
    run('UPDATE trips SET no_gps = ? WHERE id = ?', agree ? 'agreed' : null, t.id);
    notify(staffOf(t.carrier_company), agree
      ? { kind: 'trip', title: 'Заказчик согласился на рейс без GPS: {route}', vars: routeOf(t.listing_id), body: 'Этапы отмечаются без проверки по карте', link: `/trip/${t.id}` }
      : { kind: 'trip', title: 'Заказчик просит рейс с GPS: {route}', vars: routeOf(t.listing_id), body: 'Включите «Делиться GPS», чтобы начать рейс', link: `/trip/${t.id}` });
    L.push(tripUsers(t), 'trip', { tripId: t.id });
    res.json({ ok: true });
  });

  /** Машина и водитель записаны в рейс: заказчику — уведомление, экранам рейса — событие. */
  function confirmTrip(t, v) {
    const first = !t.confirmed_at;
    run(`UPDATE trips SET vehicle_brand = ?, plate = ?, vehicle_body = ?, trailer_plate = ?, driver_user = ?, driver_name = ?, driver_phone = ?, confirmed_at = COALESCE(confirmed_at, ?) WHERE id = ?`,
      v.brand, v.plate, v.bodyType ?? null, v.trailerPlate, v.driverUser, v.driverName, v.driverPhone, L.now(), t.id);
    // и новому водителю, и тому, кого сняли с рейса: у обоих список рейсов должен обновиться
    L.push(tripUsers({ ...t, driver_user: v.driverUser }).concat(t.driver_user ? [t.driver_user] : []), 'trip', { tripId: t.id });
    notify(staffOf(t.customer_company), {
      kind: 'trip', title: first ? 'Перевозчик подтвердил рейс: {route}' : 'Перевозчик заменил машину или водителя: {route}',
      vars: routeOf(t.listing_id), body: `${v.brand}, ${v.plate} · ${v.driverName}`, link: `/trip/${t.id}`,
    });
  }

  // Заказчик подтверждает доставку — рейс завершён, объявление уходит в «Закрытые».
  // Если заказчик молчит 72 часа после отметки «Доставлено», завершить может и перевозчик.
  app.post('/api/trips/:id/complete', auth, staff, (req, res) => {
    const t = tripOf(req);
    if (t.status !== 'active') throw bad('state', 'Рейс уже завершён', 409);
    if (t.stage !== 'delivered') throw bad('state', 'Перевозчик ещё не отметил доставку', 409);
    const isCustomer = t.customer_company === req.user.company_id;
    if (!isCustomer && Date.now() - Date.parse(deliveredAt(t.id) || L.now()) < AUTO_COMPLETE_HOURS * 3600_000)
      throw bad('forbidden', 'Завершение подтверждает заказчик. Если он не ответит за трое суток, рейс завершится сам', 403);
    completeTrip(t);
    track(req, 'Trip Finished', { kind: t.l_kind, result: 'completed', by: isCustomer ? 'customer' : 'carrier', distance_km: t.distance_km ?? undefined });
    notify(isCustomer ? staffOf(t.carrier_company) : staffOf(t.customer_company), {
      kind: 'trip', title: 'Доставка подтверждена: {route}', vars: routeOf(t.listing_id), body: isCustomer ? 'Оставьте отзыв о заказчике' : '', link: `/trip/${t.id}`,
    });
    res.json({ ok: true });
  });

  app.post('/api/trips/:id/cancel', auth, staff, (req, res) => {
    const t = tripOf(req);
    if (t.status !== 'active') throw bad('state', 'Рейс уже завершён', 409);
    if (L.STAGES.indexOf(t.stage) >= L.STAGES.indexOf('in_transit')) throw bad('state', 'Груз уже в пути — если рейс сорван, закройте его как сорванный', 409);
    run(`UPDATE trips SET status = 'cancelled', finished_at = ?, share_gps = 0 WHERE id = ?`, L.now(), t.id);
    dropTurnkey(t);
    closeTruckSearch(t.id);
    detachTruck(t);
    L.push(tripUsers(t), 'trip', { tripId: t.id });
    // заказчик отменил перевозку — машине, которую логист нашёл под неё, ехать некуда: её рейс отменяется тоже
    const sub = withTerms(q1(`${TRIP_SQL} WHERE t.parent_trip_id = ? AND t.status = 'active'`, t.id));
    if (sub && L.STAGES.indexOf(sub.stage) < L.STAGES.indexOf('in_transit')) {
      run(`UPDATE trips SET status = 'cancelled', finished_at = ?, share_gps = 0 WHERE id = ?`, L.now(), sub.id);
      dropTurnkey(sub);
      L.push(tripUsers(sub), 'trip', { tripId: sub.id });
      notify([...new Set([...staffOf(sub.carrier_company), ...driverOf(sub)])], { kind: 'trip', title: 'Рейс отменён: {route}', vars: routeOf(sub.listing_id), body: 'Заказчик отменил перевозку, под которую вас нашли', link: `/trip/${sub.id}` });
    }
    notify([...new Set([...staffOf(t.customer_company === req.user.company_id ? t.carrier_company : t.customer_company), ...driverOf(t, req.user.id)])], { kind: 'trip', title: 'Рейс отменён: {route}', vars: routeOf(t.listing_id), link: `/trip/${t.id}` });
    track(req, 'Trip Finished', { kind: t.l_kind, result: 'cancelled', by: t.customer_company === req.user.company_id ? 'customer' : 'carrier', stage: t.stage });
    res.json({ ok: true });
  });

  // Рейс сорван: машина не приехала, груз не доставлен, заказчик отказался. Доступно любой стороне на любом этапе —
  // чтобы рейс не зависал, а о случившемся можно было оставить отзыв.
  app.post('/api/trips/:id/fail', auth, staff, (req, res) => {
    const t = tripOf(req);
    const { reason } = parse(z.object({ reason: z.string().trim().min(5).max(500) }), req.body);
    if (t.status !== 'active') throw bad('state', 'Рейс уже завершён', 409);
    // доставку уже отметили: заказчик подтверждает её или жалуется модератору — «сорвать» доставленный рейс нельзя,
    // иначе подтверждение (и автозавершение через 72 часа) обходится, а у перевозчика пропадает завершённый рейс
    if (t.stage === 'delivered' && t.customer_company === req.user.company_id)
      throw bad('state', 'Перевозчик отметил доставку. Подтвердите её или, если груз не доставлен, пожалуйтесь модератору', 409);
    tx(() => {
      run(`UPDATE trips SET status = 'failed', finished_at = ?, share_gps = 0, fail_reason = ?, failed_by = ? WHERE id = ?`, L.now(), reason, req.user.company_id, t.id);
      // объявление на одну машину закрывается: перевозка не состоялась, для новой его размещают заново.
      // На несколько машин — остаётся в поиске, пока найдены не все: остальные рейсы и отклики продолжаются
      closeListingIfDone(t.listing_id, t.l_trucks <= 1);
      closeTruckSearch(t.id);
      detachTruck(t);
      dropTurnkey(t);
    });
    L.push(tripUsers(t), 'trip', { tripId: t.id });
    notify([...new Set([...staffOf(t.customer_company === req.user.company_id ? t.carrier_company : t.customer_company), ...driverOf(t, req.user.id)])], {
      kind: 'trip', title: 'Рейс закрыт как сорванный: {route}', vars: routeOf(t.listing_id), body: reason.slice(0, 140), link: `/trip/${t.id}`,
    });
    for (const a of q('SELECT id FROM users WHERE is_admin = 1')) notify(a.id, { kind: 'system', title: 'Сорванный рейс №{n}', vars: { n: t.id }, body: reason.slice(0, 140), link: '/cabinet/admin' });
    track(req, 'Trip Finished', { kind: t.l_kind, result: 'failed', by: t.customer_company === req.user.company_id ? 'customer' : 'carrier', stage: t.stage });
    res.json({ ok: true });
  });

  // Отзыв водителю: оценивает заказчик после состоявшегося рейса. Это отдельная оценка человека за рулём,
  // она копится по номеру водителя и видна в его резюме, в команде перевозчика и в следующих рейсах.
  app.post('/api/trips/:id/driver-review', auth, staff, (req, res) => {
    const t = tripOf(req);
    const b = parse(z.object({ rating: z.number().int().min(1).max(5), text: z.string().trim().max(1000).default('') }), req.body);
    if (t.customer_company !== req.user.company_id) throw bad('forbidden', 'Водителя оценивает заказчик рейса', 403);
    if (t.status === 'active') throw bad('state', 'Отзыв можно оставить после завершения рейса', 409);
    if (!L.dealDone(t) || !t.confirmed_at || !t.driver_phone || t.l_kind === 'relocation') throw bad('state', 'По этому рейсу водителя оценить нельзя', 409);
    L.requireActiveCompany(req.user);
    if (q1('SELECT 1 FROM driver_reviews WHERE trip_id = ? AND author_company = ?', t.id, req.user.company_id)) throw bad('duplicate', 'Отзыв уже оставлен', 409);
    run('INSERT INTO driver_reviews(trip_id, author_user, author_company, driver_phone, driver_name, rating, text) VALUES(?, ?, ?, ?, ?, ?, ?)',
      t.id, req.user.id, req.user.company_id, t.driver_phone, t.driver_name || '', b.rating, b.text);
    track(req, 'Review Left', { target: 'driver', rating: b.rating, has_text: !!b.text });
    // водителю из команды и его компании — уведомление, что о нём оставили отзыв
    const to = [...new Set([...staffOf(t.carrier_company), ...(t.driver_user ? [t.driver_user] : [])])];
    notify(to, { kind: 'review', title: 'Водителю {name} оставили отзыв', vars: { name: t.driver_name || '' }, body: b.text.slice(0, 140), link: `/trip/${t.id}` });
    res.json({ ok: true });
  });
  // отзывы о водителе этого рейса — тем, кто видит рейс
  app.get('/api/trips/:id/driver-reviews', auth, (req, res) => {
    const t = tripOf(req);
    res.json(t.driver_phone ? L.driverReviews(t.driver_phone) : []);
  });

  // Отзыв можно оставить по завершённому и по сорванному рейсу (см. L.dealDone); обязателен он только по завершённому.
  app.post('/api/trips/:id/review', auth, staff, (req, res) => {
    const t = tripOf(req);
    const b = parse(z.object({ rating: z.number().int().min(1).max(5), text: z.string().trim().max(1000).default('') }), req.body);
    if (t.status === 'active') throw bad('state', 'Отзыв можно оставить после завершения рейса', 409);
    if (!L.dealDone(t)) throw bad('state', 'Рейс не состоялся — отзыв по нему оставить нельзя', 409);
    L.requireActiveCompany(req.user);
    const target = t.customer_company === req.user.company_id ? t.carrier_company : t.customer_company;
    if (q1('SELECT 1 FROM reviews WHERE trip_id = ? AND author_company = ?', t.id, req.user.company_id)) throw bad('duplicate', 'Отзыв уже оставлен', 409);
    run('INSERT INTO reviews(trip_id, author_user, author_company, target_company, rating, text) VALUES(?, ?, ?, ?, ?, ?)',
      t.id, req.user.id, req.user.company_id, target, b.rating, b.text);
    track(req, 'Review Left', { target: 'company', rating: b.rating, has_text: !!b.text });
    L.resetCompanyCache();
    notify(staffOf(target), { kind: 'review', title: 'О вашей компании оставили отзыв', body: 'Он станет виден, когда вы оставите свой отзыв по этому рейсу, или через 7 дней', link: `/trip/${t.id}` });
    res.json({ ok: true });
  });
}
