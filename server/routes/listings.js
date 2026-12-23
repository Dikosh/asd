// Объявления о грузах и транспорте: размещение, поиск, подбор «по пути», отметки, сохранённые поиски и подписки на них.
import { z } from 'zod';
import { dataVersion, q, q1, run, insert, tx } from '../db.js';
import { cityById, haversine, routeFit } from '../geo.js';
import { route } from '../routing.js';
import { notify } from '../notify.js';
import { alertBrokers, isBroker } from './brokers.js';
import { toKzt } from '../rates.js';
import { contactAllowed } from '../contacts.js';
import { feedListing, feedLinked, feedUrl } from '../tgfeed.js';
import * as L from '../lib.js';
import { track } from '../analytics.js';

/** Страна точки маршрута для аналитики: страны, а не города — чтобы видеть направления, не раскрывая конкретные места. */
const countryOf = (id) => cityById.get(id)?.country;

const { bad, parse, auth, staff } = L;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// настоящая календарная дата, а не просто цифры по шаблону
const dateStr = z.string().regex(DATE).refine((d) => !isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d, 'Нет такой даты');
const num = (max) => z.number().positive().max(max).nullable().optional();
const cityId = z.string().refine((id) => cityById.has(id), 'Неизвестный город');

const PHONE = /^$|^\+?[0-9][0-9 ()-]{5,18}$/;
const listingSchema = z
  .object({
    kind: z.enum(L.KINDS),
    points: z.array(cityId).min(2, 'Укажите пункт погрузки и пункт выгрузки').max(8, 'В маршруте может быть не больше 8 пунктов'),
    brand: z.string().trim().max(60).default(''),
    bodyType: z.enum(L.BODY).nullable().optional(),
    cargoType: z.enum(L.CARGO).nullable().optional(),
    weight: num(500),
    volume: num(1000),
    loading: z.array(z.enum(L.LOADING)).default([]),
    adrClass: z.number().int().min(1).max(9).nullable().optional(),
    flags: z.array(z.enum(L.FLAGS)).default([]),
    dateFrom: dateStr,
    dateTo: dateStr,
    payTerms: z.array(z.enum(L.PAY)).default([]),
    rate: num(1e9),
    currency: z.enum(L.CURRENCIES).default('KZT'),
    description: z.string().trim().max(2000).default(''),
    // сколько машин нужно под груз (у объявления о транспорте — всегда одна)
    trucks: z.number().int().min(1).max(50).default(1),
    loadAddress: z.string().trim().max(200).default(''),
    unloadAddress: z.string().trim().max(200).default(''),
    loadTime: z.string().trim().max(40).default(''),
    // кто встретит машину: имя и телефон на погрузке и на выгрузке (видны только в рейсе)
    loadContact: z.string().trim().max(60).refine((v) => !v || L.nameOk(v), 'Имя на погрузке: только буквы, цифры, пробелы и простые знаки').default(''),
    loadPhone: z.string().trim().max(20).refine((v) => PHONE.test(v), 'Телефон на погрузке: цифры, «+», пробелы и скобки').default(''),
    unloadContact: z.string().trim().max(60).refine((v) => !v || L.nameOk(v), 'Имя на выгрузке: только буквы, цифры, пробелы и простые знаки').default(''),
    unloadPhone: z.string().trim().max(20).refine((v) => PHONE.test(v), 'Телефон на выгрузке: цифры, «+», пробелы и скобки').default(''),
    // перегон: что перегнать и какие права нужны перегонщику
    vehicleKind: z.enum(L.RELOC_VEHICLES).nullable().optional(),
    licenses: z.array(z.enum(L.LICENSES)).max(8).default([]),
    // логист без своих машин ищет машину на рейс, который уже взял у заказчика
    parentTripId: z.number().int().positive().nullable().optional(),
    // поля заполнил ИИ-помощник (server/ai.js): в карточке пометка «заполнено с помощью ИИ, проверено автором»
    aiFilled: z.boolean().default(false),
  })
  .refine((b) => b.dateTo >= b.dateFrom, 'Дата окончания раньше даты начала')
  // +1 день: по Казахстану новый день наступает раньше, чем по UTC, и «через полгода» из формы не должно отклоняться
  .refine((b) => b.dateTo <= new Date(Date.now() + 181 * 86400_000).toISOString().slice(0, 10), 'Период размещения — не дальше полугода')
  .refine((b) => b.points.every((p, i) => i === 0 || p !== b.points[i - 1]), 'Соседние пункты маршрута совпадают')
  // опасный груз без класса ADR перевозчик не сможет оценить: нужны допуск водителя и оснащение машины
  .refine((b) => b.cargoType !== 'adr' || b.adrClass, 'Для опасного груза укажите класс ADR (1–9)')
  .refine((b) => b.kind !== 'relocation' || b.vehicleKind, 'Укажите, что нужно перегнать');
/** Рейс, под который перевозчик или логист ищет машину на площадке: его рейс, ещё не в пути, машину под него ещё не ищут. */
export function requireTripForSearch(user, tripId) {
  const t = q1('SELECT t.*, l.kind AS l_kind FROM trips t JOIN listings l ON l.id = t.listing_id WHERE t.id = ?', tripId);
  if (!t || t.carrier_company !== user.company_id) throw bad('not_found', 'Рейс не найден', 404);
  if (t.status !== 'active') throw bad('state', 'Рейс уже завершён', 409);
  if (t.l_kind === 'relocation') throw bad('forbidden', 'Действие недоступно', 403);
  // согласие заказчика на рейс без GPS давалось этому перевозчику, а не машине, найденной на площадке
  if (t.no_gps) throw bad('no_gps', 'Рейс идёт без GPS по договорённости с заказчиком. Чтобы искать машину на площадке, сначала верните GPS: «Указать машину и водителя» → выключите «Ехать без GPS»', 409);
  if (L.STAGES.indexOf(t.stage) >= L.STAGES.indexOf('in_transit')) throw bad('state', 'Груз уже в пути — машину и водителя заменить нельзя', 409);
  if (q1(`SELECT 1 FROM listings WHERE parent_trip_id = ? AND status = 'active'`, t.id) || q1(`SELECT 1 FROM trips WHERE parent_trip_id = ? AND status = 'active'`, t.id))
    throw bad('duplicate', 'Машину на этот рейс уже ищут: объявление — в разделе «Мои объявления»', 409);
  return t;
}
const kindOf = (v) => (L.KINDS.includes(v) ? v : 'cargo');

const pts = (l) => l.points.map((id) => cityById.get(id)).filter(Boolean);
const n = (v) => (v === undefined || v === '' || v === null || isNaN(Number(v)) ? undefined : Number(v));

/** Насколько транспорт подходит грузу: 0–100 либо null, если не подходит. */
export function matchScore(cargo, truck) {
  // сначала быстрые проверки (даты, вес, кузов), маршрут — последним: он считается дольше всего
  if (cargo.dateFrom > truck.dateTo || truck.dateFrom > cargo.dateTo) return null;
  if (cargo.weight && truck.weight && cargo.weight > truck.weight) return null;
  if (cargo.volume && truck.volume && cargo.volume > truck.volume) return null;
  // груз требует определённый кузов — машина с другим кузовом не подходит
  if (cargo.bodyType && truck.bodyType && cargo.bodyType !== truck.bodyType) return null;
  const cp = pts(cargo);
  const detour = routeFit(pts(truck), cp[0], cp[cp.length - 1], 150);
  if (detour === null) return null;
  let score = 100 - detour / 3;
  if (cargo.loading.length && truck.loading.length && !cargo.loading.some((x) => truck.loading.includes(x))) score -= 15;
  return score >= 40 ? { score: Math.round(score), detourKm: detour } : null;
}

/**
 * Подходит ли объявление под условия фильтра. Один и тот же код работает и в поиске,
 * и в подписках: новое объявление проверяется по сохранённым поискам.
 */
export function passes(l, f) {
  const has = (v) => v !== undefined && v !== '' && v !== null;
  if (L.BODY.includes(f.body) && l.bodyType !== f.body) return false;
  if (L.CARGO.includes(f.cargoType) && l.cargoType !== f.cargoType) return false;
  if (n(f.wMin) !== undefined && !(l.weight >= n(f.wMin))) return false;
  if (n(f.wMax) !== undefined && !(l.weight <= n(f.wMax))) return false;
  if (n(f.vMin) !== undefined && !(l.volume >= n(f.vMin))) return false;
  if (n(f.vMax) !== undefined && !(l.volume <= n(f.vMax))) return false;
  if (L.CURRENCIES.includes(f.currency) && l.currency !== f.currency) return false;
  // границы ставки задаются в тенге; объявления в другой валюте пересчитываются по курсу Нацбанка
  const kzt = toKzt(l.rate, l.currency);
  if (n(f.rateMin) !== undefined && !(kzt >= n(f.rateMin))) return false;
  if (n(f.rateMax) !== undefined && !(l.rate && kzt <= n(f.rateMax))) return false;
  // «с» позже «по» — подходящих дат нет (так бывает только по ссылке или в старом сохранённом поиске)
  if (DATE.test(f.dateFrom || '') && DATE.test(f.dateTo || '') && f.dateFrom > f.dateTo) return false;
  if (DATE.test(f.dateFrom || '') && l.dateTo < f.dateFrom) return false;
  if (DATE.test(f.dateTo || '') && l.dateFrom > f.dateTo) return false;
  const loading = String(f.loading || '').split(',').filter((x) => L.LOADING.includes(x));
  if (loading.length && !loading.some((x) => l.loading.includes(x))) return false;
  const pay = String(f.pay || '').split(',').filter((x) => L.PAY.includes(x));
  if (pay.length && !pay.some((x) => l.payTerms.includes(x))) return false;
  const flags = String(f.flags || '').split(',').filter((x) => L.FLAGS.includes(x));
  if (flags.length && !flags.every((x) => l.flags.includes(x))) return false;
  if (f.adr === '1' && !l.adrClass && l.cargoType !== 'adr') return false;
  if (f.withRate === '1' && !l.rate) return false;
  if (f.verified === '1' && l.company.verified !== 'verified') return false;
  if (f.noRed === '1' && l.company.indicator === 'red') return false;
  // только от владельцев машин. У груза условия нет: его размещают логисты и экспедиторы, и поиск выходил бы пустым
  if (f.direct === '1' && l.kind === 'truck' && !['customer', 'carrier', 'driver'].includes(l.company.kind)) return false;
  if (f.partners === '1' && !l.partner) return false;
  if (f.fresh === '1' && Date.now() - Date.parse(l.createdAt) > 24 * 3600_000) return false;
  if (f.intl === '1' && !l.international) return false;
  if (f.intl === '0' && l.international) return false;
  // перегон: вид техники и права перегонщика — подходят заявки, где есть хотя бы одна из его категорий (L.licensesFit)
  if (L.RELOC_VEHICLES.includes(f.vehicle) && l.vehicleKind !== f.vehicle) return false;
  if (has(f.lic) && !L.licensesFit(l.licenses || [], String(f.lic).split(','))) return false;

  // «актуальные» — размещены за последние трое суток или подняты в топ
  if (f.actual === '1' && !l.boosted && Date.now() - Date.parse(l.createdAt) > 3 * 24 * 3600_000) return false;

  const from = cityById.get(f.from);
  const to = cityById.get(f.to);
  const via = cityById.get(f.via); // промежуточный пункт: «еду из A через B в C»
  // города нет в справочнике (старая ссылка, опечатка в адресе) — не «все объявления», а ничего
  if ((has(f.from) && !from) || (has(f.to) && !to) || (has(f.via) && !via)) return false;
  // по умолчанию ищем город с окрестностями: груз из Каскелена должен находиться по запросу «Алматы».
  // У разгрузки свой радиус (rTo); без него — тот же, что у погрузки
  const radius = Math.min(n(f.radius) ?? 50, 500);
  const rTo = Math.min(n(f.rTo) ?? radius, 500);
  const route = pts(l);
  if (has(f.fromCountry) && route[0]?.country !== f.fromCountry) return false;
  if (has(f.toCountry) && route[route.length - 1]?.country !== f.toCountry) return false;
  if (l.kind === 'truck') {
    // транспорт подходит, если его маршрут проходит рядом со всеми точками в нужном порядке
    const r = Math.max(radius, rTo, 25);
    const legs = via ? [[from, via], [via, to]] : [[from, to]];
    let detour = 0;
    for (const [a, b] of legs) {
      const d = routeFit(route, a, b, r);
      if (d === null) return false;
      detour += d;
    }
    l.detourKm = detour;
  } else {
    const near = (a, b, r) => !b || (r ? haversine(a, b) <= r : a.id === b.id);
    const start = route[0];
    const end = route[route.length - 1];
    if (!via) return near(start, from, radius) && near(end, to, rTo);
    // с промежуточным пунктом подходит груз на любом отрезке пути: A → B, B → C или A → C
    const viaLoad = near(start, via, radius);
    const viaUnload = near(end, via, rTo);
    if (!from && !to) return viaLoad || viaUnload;
    return (near(start, from, radius) && (viaUnload || near(end, to, rTo))) || (viaLoad && near(end, to, rTo));
  }
  return true;
}

// скрытые пользователем объявления и компании из личного чёрного списка в выдачу не попадают
// (для поиска то же правило — в L.lightListings)
const VISIBLE = `COALESCE(m.hidden, 0) = 0
  AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.company_id = :viewerCompany AND b.blocked_id = l.company_id)`;

/** Встречные объявления, подходящие к данному. */
function matchesFor(user, listing, limit = 10) {
  if (listing.kind === 'relocation') return []; // перегонщика ищут в разделе «Перегон», встречных объявлений у заявки нет
  const otherKind = listing.kind === 'cargo' ? 'truck' : 'cargo';
  const best = L.lightListings(user, otherKind, { exceptCompany: listing.company.id, samples: false })
    .map((o) => ({ ...o, match: listing.kind === 'cargo' ? matchScore(listing, o) : matchScore(o, listing) }))
    .filter((o) => o.match)
    .sort((a, b) => b.match.score - a.match.score)
    .slice(0, limit);
  return L.hydrate(user, best);
}

/**
 * Выборка цен для статистики и ориентира. Одна компания даёт по одному значению на направление (самое свежее) —
 * иначе рынок можно «нарисовать» пачкой одинаковых объявлений. Цены состоявшихся рейсов добавляются отдельно.
 */
// Выборка одна на всех и держится минуту: её просит каждое открытие объявления, а цены рынка за минуту не меняются.
// Пока в выборке мало строк, она собирается заново при каждом запросе: это ничего не стоит, а новая цена видна сразу.
const priceCache = new Map();
export function priceSamples(kind, { bodyType = null, exceptId = 0 } = {}) {
  const key = `${kind}:${bodyType || ''}`;
  let hit = priceCache.get(key);
  if (!hit || Date.now() - hit.at > 60_000) {
    const rows = readPrices(kind, bodyType);
    hit = { at: Date.now(), ...onePerCompany(rows) };
    if (rows.length >= 300) priceCache.set(key, hit);
    else priceCache.delete(key);
  }
  if (!exceptId) return hit.kept;
  // без одного объявления: на его место встаёт предыдущее той же компании на том же направлении
  return hit.kept.flatMap((r) => (r.deal || r.id !== exceptId ? [r] : hit.next.has(r.id) ? [hit.next.get(r.id)] : []));
}
/** Одна компания — одно значение на направление (самое свежее); состоявшиеся рейсы остаются все. */
function onePerCompany(rows) {
  const last = new Map();
  const next = new Map(); // объявление → предыдущее той же компании на том же направлении
  const kept = rows.filter((r) => {
    if (r.deal) return true;
    const key = `${r.company_id}:${r.from_id}:${r.to_id}`;
    const newer = last.get(key);
    if (newer === undefined) return !!last.set(key, r.id);
    if (!next.has(newer)) next.set(newer, r);
    return false;
  });
  return { kept, next };
}
function readPrices(kind, bodyType) {
  const since = new Date(Date.now() - 180 * 86400_000).toISOString();
  const rows = q(
    `SELECT l.id, l.company_id, l.from_id, l.to_id, l.rate, l.currency, l.distance_km AS km, l.body_type, l.weight, 0 AS deal
     FROM listings l JOIN companies c ON c.id = l.company_id
     WHERE l.kind = :kind AND l.rate > 0 AND l.distance_km > 50 AND l.status != 'removed' AND c.banned = 0 AND NOT ${L.HIDDEN_CO('c.id')}
       AND (c.verified = 'verified' OR EXISTS (SELECT 1 FROM trips t WHERE t.status = 'completed' AND (t.customer_company = c.id OR t.carrier_company = c.id)))
       AND (:body IS NULL OR l.body_type = :body) AND l.created_at > :since
     ORDER BY l.id DESC LIMIT 5000`,
    { kind, body: bodyType, since },
  );
  const out = rows.map((r) => ({ ...r, rate: toKzt(r.rate, r.currency) }));
  // цена, по которой рейс действительно состоялся, весомее объявления
  const deals = q(
    `SELECT t.carrier_company AS company_id, l.from_id, l.to_id, t.price AS rate, t.currency, l.distance_km AS km, l.body_type, l.weight, 1 AS deal
     FROM trips t JOIN listings l ON l.id = t.listing_id
     WHERE t.status = 'completed' AND t.price > 0 AND l.distance_km > 50 AND l.kind = :kind AND NOT ${L.HIDDEN_CO('l.company_id')} AND (:body IS NULL OR l.body_type = :body) AND t.finished_at > :since
     ORDER BY t.id DESC LIMIT 2000`,
    { kind, body: bodyType, since },
  );
  for (const r of deals) out.push({ ...r, rate: toKzt(r.rate, r.currency) });
  return out;
}

const kmBand = (km) => (km < 300 ? 0 : km < 1000 ? 1 : 2);
const weightBand = (w) => (w == null ? null : w <= 5 ? 0 : 1);
/**
 * Рыночный ориентир ₸/км — один расчёт для карточки объявления, «Цен» и калькулятора рейса.
 * Берутся 25-й, 50-й (обычная цена) и 75-й процентили ставки за километр по похожим перевозкам, по шагам:
 * то же направление (с тем же кузовом, потом с любым) → тот же класс расстояния, веса и кузов → без кузова → без веса.
 * Короткие и дальние рейсы не смешиваются: за километр на 200 км платят заметно больше, чем на 2000.
 * Шаг засчитывается, если в нём не меньше 5 ставок минимум от 3 компаний — иначе ориентира нет.
 */
export function marketRate(kind, { exceptId = 0, bodyType = null, km = null, weight = null, fromId = null, toId = null } = {}) {
  const all = priceSamples(kind, { exceptId });
  const steps = [
    fromId && toId && bodyType && ['direction', (r) => r.from_id === fromId && r.to_id === toId && r.body_type === bodyType, true],
    fromId && toId && ['direction', (r) => r.from_id === fromId && r.to_id === toId],
    km != null && ['similar', (r) => kmBand(r.km) === kmBand(km) && (weight == null || weightBand(r.weight) === weightBand(weight)) && (!bodyType || r.body_type === bodyType), true],
    km != null && ['similar', (r) => kmBand(r.km) === kmBand(km) && (weight == null || weightBand(r.weight) === weightBand(weight))],
    km != null && ['similar', (r) => kmBand(r.km) === kmBand(km)],
    km == null && ['similar', (r) => !bodyType || r.body_type === bodyType, true],
  ].filter(Boolean);
  // anyBody — по нужному кузову данных мало, ставка посчитана по всем кузовам: экраны об этом говорят
  for (const [basis, fit, bodyOk] of steps) {
    const rows = all.filter(fit);
    if (rows.length < 5 || new Set(rows.map((r) => r.company_id)).size < 3) continue;
    const perKm = rows.map((r) => r.rate / r.km).sort((x, y) => x - y);
    const at = (p) => Math.round(perKm[Math.floor((perKm.length - 1) * p)]);
    return { low: at(0.25), median: at(0.5), high: at(0.75), sample: perKm.length, basis, anyBody: !!bodyType && !bodyOk };
  }
  return null;
}

/**
 * Новая заявка на перегон — перегонщикам рядом с пунктом отправления (до 150 км), у которых есть нужные права.
 * Не больше 50 человек и не чаще одного уведомления в час от одной компании.
 */
function alertRelocators(listingId, author) {
  const l = q1('SELECT points, licenses FROM listings WHERE id = ?', listingId);
  const start = cityById.get(L.j(l.points, [])[0]);
  const need = L.j(l.licenses, []);
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const users = q(`SELECT id, company_id, licenses, relocator_city FROM users WHERE relocator = 1 AND is_review = 0 AND company_id != ? AND company_role != 'driver'`, author.company_id)
    .filter((u) => {
      const c = cityById.get(u.relocator_city);
      const has = L.j(u.licenses, []);
      return c && start && haversine(c, start) <= 150 && L.licensesFit(need, has);
    })
    .filter((u) => !q1('SELECT 1 FROM blocks WHERE company_id = ? AND blocked_id = ?', author.company_id, u.company_id))
    .filter((u) => !q1(`SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'match' AND created_at > ? AND json_extract(vars, '$.by') = ?`, u.id, hourAgo, author.company_id))
    .slice(0, 50);
  for (const u of users) {
    notify(u.id, { kind: 'match', title: 'Новая заявка на перегон: {route}', body: 'Подходит под ваши права и город', vars: { route: L.j(l.points, []), by: author.company_id }, link: `/listing/${listingId}` });
  }
}

/**
 * Новый груз — водителям на своей машине (роль «Водитель», своя компания), даже без сохранённого поиска, если погрузка
 * рядом: до NEAR_KM от города в профиле, от последней точки GPS за двое суток или от выгрузки идущего рейса (там машина
 * освободится). Заведены машины — груз должен подойти хотя бы одной по кузову и грузоподъёмности. Кому уже пришло
 * уведомление от этой компании за час (в том числе по подписке), не тревожим; не больше NEAR_DAY таких уведомлений
 * в сутки на человека и 100 человек на груз. Отключается в настройках (`settings.nearCargo`).
 */
export const NEAR_KM = 150;
export const NEAR_DAY = 10;
function alertDrivers(listingId, author) {
  const l = q1('SELECT points, body_type, weight FROM listings WHERE id = ?', listingId);
  const pts = L.j(l.points, []);
  const start = cityById.get(pts[0]);
  if (!start) return;
  const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString();
  const drivers = q(
    `SELECT u.id, u.company_id, u.settings, c.city_id FROM users u JOIN companies c ON c.id = u.company_id
     WHERE u.role = 'driver' AND u.company_role = 'owner' AND u.is_review = 0 AND u.phone NOT LIKE 'deleted-%' AND c.banned = 0 AND u.company_id != ?`,
    author.company_id,
  );
  let sent = 0;
  for (const u of drivers) {
    if (sent >= 100) break;
    if (L.j(u.settings, {}).nearCargo === false) continue;
    // где водитель сейчас или скоро будет
    const places = [cityById.get(u.city_id)];
    const gps = q1(`SELECT p.lat, p.lon FROM positions p JOIN trips t ON t.id = p.trip_id WHERE t.carrier_company = ? AND p.at > ? ORDER BY p.id DESC LIMIT 1`, u.company_id, ago(48));
    places.push(gps);
    for (const t of q(`SELECT l.points FROM trips t JOIN listings l ON l.id = t.listing_id WHERE t.carrier_company = ? AND t.status = 'active'`, u.company_id)) {
      places.push(cityById.get(L.j(t.points, []).at(-1)));
    }
    const near = places.filter(Boolean).map((p) => haversine(p, start));
    if (!near.length || Math.min(...near) > NEAR_KM) continue;
    const trucks = q('SELECT body_type, weight FROM vehicles WHERE company_id = ?', u.company_id);
    const fits = (v) => (!l.body_type || !v.body_type || v.body_type === l.body_type) && (!l.weight || !v.weight || v.weight >= l.weight);
    if (trucks.length && !trucks.some(fits)) continue;
    if (q1('SELECT 1 FROM blocks WHERE company_id = ? AND blocked_id = ?', author.company_id, u.company_id)) continue;
    if (q1(`SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'match' AND created_at > ? AND json_extract(vars, '$.by') = ?`, u.id, ago(1), author.company_id)) continue;
    if (q1(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = 'match' AND created_at > ? AND json_extract(vars, '$.near') = 1`, u.id, ago(24)).n >= NEAR_DAY) continue;
    // объявление должно быть видно водителю (скрытые компании, тестовые аккаунты)
    if (!L.listings({ id: u.id, company_id: u.company_id }, `l.id = :id AND ${VISIBLE}`, { id: listingId }).length) continue;
    sent++;
    notify(u.id, {
      kind: 'match', title: 'Новый груз: {route}',
      body: trucks.length ? 'Погрузка рядом с вами, подходит под вашу машину' : 'Погрузка рядом с вами',
      vars: { route: pts, by: author.company_id, near: 1 }, link: `/listing/${listingId}`,
    });
  }
}

/** Сообщить подписчикам сохранённых поисков о новом объявлении: push и, у кого включено, сообщение в Telegram. */
function alertSubscribers(listingId, author) {
  const subs = q(
    `SELECT s.id, s.name, s.params, s.notify, s.tg, u.id AS user_id, u.company_id, u.phone, u.settings FROM searches s JOIN users u ON u.id = s.user_id
     WHERE (s.notify = 1 OR s.tg = 1) AND s.kind = (SELECT kind FROM listings WHERE id = ?) AND u.company_id != ? AND u.is_review = 0`,
    listingId,
    author.company_id,
  );
  const pushed = new Set();
  const fed = new Set();
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  for (const s of subs) {
    const wantPush = s.notify && !pushed.has(s.user_id);
    const wantTg = s.tg && !fed.has(s.user_id);
    if (!wantPush && !wantTg) continue;
    const viewer = { id: s.user_id, company_id: s.company_id };
    const [l] = L.listings(viewer, `l.id = :id AND ${VISIBLE}`, { id: listingId });
    if (!l || !passes(l, L.j(s.params, {}))) continue;
    // в Telegram — каждое подходящее объявление, как на fa-fa (предел — в tgfeed.js)
    if (wantTg && feedListing({ id: s.user_id, company_id: s.company_id, phone: s.phone, settings: s.settings }, listingId, s.name)) fed.add(s.user_id);
    if (!wantPush) continue;
    // push — не больше одного в час от одной компании: пачка объявлений не превращается в спам
    if (q1(`SELECT 1 FROM notifications n WHERE n.user_id = ? AND n.kind = 'match' AND n.created_at > ? AND json_extract(n.vars, '$.by') = ?`, s.user_id, hourAgo, author.company_id)) continue;
    pushed.add(s.user_id);
    notify(s.user_id, {
      kind: 'match',
      title: { cargo: 'Новый груз: {route}', truck: 'Новая машина: {route}', relocation: 'Новая заявка на перегон: {route}' }[l.kind],
      body: 'По вашему поиску «{name}»',
      vars: { route: l.points, name: s.name, by: author.company_id },
      link: `/listing/${l.id}`,
    });
  }
}

const FILTER_KEYS = ['vehicle', 'lic', 'from', 'to', 'via', 'radius', 'rTo', 'actual', 'fromCountry', 'toCountry', 'dateFrom', 'dateTo', 'body', 'cargoType', 'wMin', 'wMax', 'vMin', 'vMax', 'loading',
  'rateMin', 'rateMax', 'currency', 'pay', 'flags', 'adr', 'withRate', 'verified', 'noRed', 'direct', 'partners', 'fresh', 'intl', 'sort'];

/** Истёкшие объявления сами уходят в «Закрытые». */
export function expireListings() {
  run(`UPDATE listings SET status = 'closed', closed_at = ? WHERE status = 'active' AND date_to < ?
       AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.listing_id = listings.id AND t.status = 'active')`, L.now(), L.today());
  declineOrphanResponses();
}
/**
 * Объявление закрыто (срок вышел, снято модератором, убрано в архив) — ждать ответа на отклик больше не от кого.
 * Отклики «на рассмотрении» по таким объявлениям отклоняются: владелец не видит значок новых откликов на закрытое,
 * перевозчик не ждёт ответа, которого не будет. Без объявления (listingId) — по всем закрытым сразу.
 */
export function declineOrphanResponses(listingId = null) {
  if (listingId) return run(`UPDATE responses SET status = 'declined' WHERE listing_id = ? AND status = 'sent'`, listingId);
  return run(`UPDATE responses SET status = 'declined' WHERE status = 'sent'
              AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = responses.listing_id AND l.status = 'active')`);
}

/** Все машины по объявлению найдены — ожидающие отклики перевозчиков отклоняются с понятной причиной, а не висят
 *  «на рассмотрении» без кнопок. Отклики брокеров на груз остаются: брокер машину не занимает. */
export function declineFullResponses(listingId) {
  const l = q1(`SELECT kind, points, trucks, ${L.BOOKED('listings')} AS booked FROM listings WHERE id = ?`, listingId);
  if (!l || l.booked < l.trucks) return;
  const rows = q(`SELECT r.id, r.company_id FROM responses r JOIN companies c ON c.id = r.company_id
                  WHERE r.listing_id = ? AND r.status = 'sent' AND NOT (? = 'cargo' AND c.kind = 'broker')`, listingId, l.kind);
  for (const r of rows) {
    run(`UPDATE responses SET status = 'declined' WHERE id = ?`, r.id);
    notify(q(`SELECT id FROM users WHERE company_id = ? AND company_role != 'driver'`, r.company_id).map((u) => u.id),
      { kind: 'response', title: 'Отклик отклонён: {route}', vars: { route: L.j(l.points, []) }, body: 'Все машины по объявлению уже найдены', link: `/listing/${listingId}` });
  }
}

const recCache = new Map();
/** Забыть рекомендации пользователя: после его отклика или отметки карточки на главной должны обновиться сразу. */
export const forgetRecommendations = (userId) => recCache.delete(userId);

export default function listingRoutes(app) {
  // ---- поиск ----
  app.get('/api/listings', auth, (req, res) => {
    const f = req.query;
    const kind = kindOf(f.kind);
    // отбор и сортировка — по лёгким данным, полные карточки — только для показываемых. Прежние версии приложения
    // количество не указывают и получают первые 200
    const limit = Math.min(200, Math.max(1, Math.floor(n(f.limit) ?? 200)));
    const items = L.lightListings(req.user, kind).filter((l) => passes(l, f));
    const kzt = (l) => toKzt(l.rate, l.currency);
    const perKm = (l) => (l.rate && l.distanceKm ? kzt(l) / l.distanceKm : 0);
    const sorters = {
      new: (a, b) => Number(b.boosted) - Number(a.boosted) || b.id - a.id,
      rate_desc: (a, b) => kzt(b) - kzt(a),
      rate_asc: (a, b) => (kzt(a) || Infinity) - (kzt(b) || Infinity),
      rate_km: (a, b) => perKm(b) - perKm(a),
      weight_desc: (a, b) => (b.weight || 0) - (a.weight || 0),
      date_asc: (a, b) => a.dateFrom.localeCompare(b.dateFrom),
      distance_asc: (a, b) => a.distanceKm - b.distanceKm,
    };
    const sorter = Object.hasOwn(sorters, f.sort) ? sorters[f.sort] : sorters.new;
    // образцы «Пример» — всегда после настоящих объявлений
    items.sort((a, b) => Number(a.sample) - Number(b.sample) || sorter(a, b));
    res.json({ total: items.length, items: L.hydrate(req.user, items.slice(0, limit)) });
  });

  app.get('/api/listings/mine', auth, (req, res) => {
    const kind = kindOf(req.query.kind);
    res.json(L.listings(req.user, 'l.kind = :kind AND l.company_id = :c', { kind, c: req.user.company_id }, 'ORDER BY l.id DESC LIMIT 500'));
  });

  // Рекомендации на главной — зависят от роли.
  // Рекомендации на главной считаются дольше поиска (подбор под каждое своё объявление), поэтому
  // результат держится минуту для каждого пользователя — пока не изменились объявления или рейсы.
  app.get('/api/recommendations', auth, (req, res) => {
    const hit = recCache.get(req.user.id);
    if (hit && hit.ver === dataVersion() && Date.now() - hit.at < 60_000) return res.json(hit.data);
    const role = req.user.role;
    const wants = role === 'customer' ? ['truck'] : role === 'logist' ? ['cargo', 'truck'] : ['cargo'];
    const mine = L.listings(req.user, `l.company_id = :c AND l.status = 'active'`, { c: req.user.company_id }, 'ORDER BY l.id DESC LIMIT 8');
    const out = [];
    for (const kind of wants) {
      const seen = new Set();
      const matched = [];
      for (const own of mine.filter((l) => l.kind !== kind)) {
        for (const m of matchesFor(req.user, own, 6)) {
          if (!seen.has(m.id)) {
            seen.add(m.id);
            matched.push({ ...m, matchFor: own.id });
          }
        }
      }
      matched.sort((a, b) => b.match.score - a.match.score);
      // свежие объявления — из того же быстрого списка, что и поиск: сначала поднятые в топ, потом новые
      const fresh = L.hydrate(req.user, L.lightListings(req.user, kind, { exceptCompany: req.user.company_id })
        .filter((l) => !seen.has(l.id))
        .sort((a, b) => Number(a.sample) - Number(b.sample) || Number(b.boosted) - Number(a.boosted) || b.id - a.id)
        .slice(0, role === 'broker' ? 80 : 12));
      // брокеру в первую очередь интересны международные перевозки — там нужна таможня
      // сначала — объявления, где заказчик прямо отметил «нужен таможенный брокер»
      // брокеру показываем только такие грузы: на внутренних перевозках без таможни ему делать нечего
      const customs = (l) => (l.flags?.includes('customs') ? 2 : 0) + Number(!!l.international);
      if (role === 'broker') fresh.sort((a, b) => customs(b) - customs(a));
      const items = [...matched, ...fresh].filter((l) => role !== 'broker' || customs(l) > 0);
      out.push({ kind, items: items.slice(0, 8) });
    }
    if (recCache.size > 2000) recCache.clear();
    recCache.set(req.user.id, { ver: dataVersion(), at: Date.now(), data: out });
    res.json(out);
  });

  // ---- отметки и скрытые ----
  app.get('/api/marks', auth, (req, res) => {
    const hidden = req.query.hidden === '1';
    // отметка могла остаться с тех пор, когда тестовый аккаунт видел настоящие объявления
    res.json(L.listings(req.user, `${hidden ? 'm.hidden = 1' : `m.hidden = 0 AND (m.marked = 1 OR m.note != '')`}${req.user.is_admin ? '' : ` AND ${L.SAME_SIDE('l.company_id')}`}`, req.user.is_admin ? {} : { rv: L.sideOf(req.user) }));
  });
  const markSchema = z.object({ marked: z.boolean().optional(), note: z.string().max(500).optional(), hidden: z.boolean().optional() });
  app.post('/api/listings/:id/mark', auth, (req, res) => {
    forgetRecommendations(req.user.id);
    const b = parse(markSchema, req.body);
    const id = Number(req.params.id);
    const marked0 = q1('SELECT company_id FROM listings WHERE id = ?', id);
    if (!marked0 || !L.seesCompany(req.user, marked0.company_id)) throw bad('not_found', 'Объявление не найдено', 404);
    const cur = q1('SELECT * FROM marks WHERE user_id = ? AND listing_id = ?', req.user.id, id) || { marked: 0, note: '', hidden: 0 };
    const note = b.note ?? cur.note;
    // заметка работает вместе с отметкой
    const marked = b.marked ?? (b.note ? true : !!cur.marked);
    const hidden = b.hidden ?? !!cur.hidden;
    run(
      `INSERT INTO marks(user_id, listing_id, marked, note, hidden) VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(user_id, listing_id) DO UPDATE SET marked = excluded.marked, note = excluded.note, hidden = excluded.hidden`,
      req.user.id, id, marked ? 1 : 0, note, hidden ? 1 : 0,
    );
    res.json({ marked, note, hidden });
  });

  // ---- сохранённые поиски и подписки ----
  const alertLimit = (user) => (q1('SELECT pro FROM company_stats WHERE id = ?', user.company_id).pro ? L.PLAN.pro.alerts : L.PLAN.free.alerts);
  app.get('/api/searches', auth, (req, res) => {
    // «+N новых»: подходящие под поиск объявления других компаний, появившиеся после последнего открытия поиска
    const pools = {};
    const pool = (kind) => (pools[kind] ??= L.lightListings(req.user, kind, { exceptCompany: req.user.company_id, samples: false }));
    res.json(
      q('SELECT id, kind, name, params, notify, tg, seen_at, created_at FROM searches WHERE user_id = ? ORDER BY id DESC', req.user.id).map(({ seen_at, created_at, ...s }) => {
        const params = L.j(s.params, {});
        const since = seen_at || created_at;
        const newCount = L.KINDS.includes(s.kind) ? pool(s.kind).filter((l) => l.createdAt > since && passes(l, params)).length : 0;
        return { ...s, notify: !!s.notify, tg: !!s.tg, params, newCount };
      }),
    );
  });
  // поиск открыли — новые по нему просмотрены
  app.post('/api/searches/:id/seen', auth, (req, res) => {
    run('UPDATE searches SET seen_at = ? WHERE id = ? AND user_id = ?', L.now(), Number(req.params.id), req.user.id);
    res.json({ ok: true });
  });
  // подписки — push и Telegram вместе: поиск с любой из галочек считается одной подпиской
  const subsCount = (user, exceptId = 0) => q1('SELECT COUNT(*) AS n FROM searches WHERE user_id = ? AND (notify = 1 OR tg = 1) AND id != ?', user.id, exceptId).n;
  /** Состояние Telegram для ответа: привязан ли чат к номеру и ссылка на бота, чтобы привязать. */
  const tgState = (user) => ({ linked: feedLinked(user.phone), url: feedUrl() });
  app.post('/api/searches', auth, (req, res) => {
    const b = parse(z.object({ kind: z.enum(L.KINDS), name: z.string().trim().min(1).max(80), params: z.record(z.enum(FILTER_KEYS), z.string().max(120)), notify: z.boolean().default(false), tg: z.boolean().default(false) }), req.body);
    if (q1('SELECT COUNT(*) AS n FROM searches WHERE user_id = ?', req.user.id).n >= 30) throw bad('limit', 'Не более 30 сохранённых поисков');
    if (b.tg && !feedUrl()) throw bad('telegram_off', 'Рассылка в Telegram не подключена', 503);
    const limit = alertLimit(req.user);
    if ((b.notify || b.tg) && subsCount(req.user) >= limit)
      throw L.tbad('alert_limit', 'На вашем тарифе доступно подписок: {n}. Снимите галочку уведомлений или подключите тариф Pro.', { n: limit }, 402);
    const id = insert('INSERT INTO searches(user_id, kind, name, params, notify, tg) VALUES(?, ?, ?, ?, ?, ?)', req.user.id, b.kind, b.name, JSON.stringify(b.params), b.notify ? 1 : 0, b.tg ? 1 : 0);
    track(req, 'Saved Search Created', { kind: b.kind, push: b.notify, telegram: b.tg });
    res.json({ id, notify: b.notify, tg: b.tg, ...(b.tg ? { telegram: tgState(req.user) } : {}) });
  });
  app.patch('/api/searches/:id', auth, (req, res) => {
    const b = parse(z.object({ notify: z.boolean(), tg: z.boolean() }).partial().refine((v) => v.notify !== undefined || v.tg !== undefined, 'Нечего менять'), req.body);
    const id = Number(req.params.id);
    const cur = q1('SELECT notify, tg FROM searches WHERE id = ? AND user_id = ?', id, req.user.id);
    if (!cur) throw bad('not_found', 'Поиск не найден', 404);
    const next = { notify: b.notify ?? !!cur.notify, tg: b.tg ?? !!cur.tg };
    if (b.tg && !feedUrl()) throw bad('telegram_off', 'Рассылка в Telegram не подключена', 503);
    const limit = alertLimit(req.user);
    if ((next.notify || next.tg) && !(cur.notify || cur.tg) && subsCount(req.user, id) >= limit)
      throw L.tbad('alert_limit', 'На вашем тарифе доступно подписок: {n}. Тариф Pro снимает ограничение.', { n: limit }, 402);
    run('UPDATE searches SET notify = ?, tg = ? WHERE id = ? AND user_id = ?', next.notify ? 1 : 0, next.tg ? 1 : 0, id, req.user.id);
    track(req, 'Saved Search Updated', { push: next.notify, telegram: next.tg });
    res.json({ ok: true, ...next, ...(next.tg ? { telegram: tgState(req.user) } : {}) });
  });
  app.delete('/api/searches/:id', auth, (req, res) => {
    run('DELETE FROM searches WHERE id = ? AND user_id = ?', Number(req.params.id), req.user.id);
    res.json({ ok: true });
  });

  // ---- размещение и управление ----
  const save = async (b) => {
    // таможенный брокер нужен только на международном маршруте: у внутреннего отметку молча снимаем (и брокерам не рассылаем)
    b.flags = L.customsOnlyIntl(b.flags || [], new Set(b.points.map((id) => cityById.get(id)?.country)).size > 1);
    const { km } = await route(b.points.map((id) => cityById.get(id)));
    return [
      JSON.stringify(b.points), b.points[0], b.points[b.points.length - 1], b.brand, b.bodyType ?? null, b.cargoType ?? null,
      b.weight ?? null, b.volume ?? null, JSON.stringify(b.loading), b.dateFrom, b.dateTo, JSON.stringify(b.payTerms),
      b.rate ?? null, b.currency, b.description, km, b.adrClass ?? null, JSON.stringify(b.flags),
      b.kind === 'truck' ? 1 : b.trucks, b.loadAddress, b.unloadAddress, b.loadTime,
      b.kind === 'relocation' ? b.vehicleKind : null, JSON.stringify(b.kind === 'relocation' ? [...new Set(b.licenses)] : []),
    ];
  };
  /** Контакты на погрузке и выгрузке — только у груза и перегона; у объявления о машине их нет. */
  const saveContacts = (id, b) => {
    const has = b.kind !== 'truck';
    run('UPDATE listings SET load_contact = ?, load_phone = ?, unload_contact = ?, unload_phone = ? WHERE id = ?',
      has ? b.loadContact : '', has ? b.loadPhone : '', has ? b.unloadContact : '', has ? b.unloadPhone : '', id);
  };
  app.post('/api/listings', auth, staff, async (req, res) => {
    L.requireActiveCompany(req.user);
    L.requireNoPendingReviews(req.user);
    const b = parse(listingSchema, req.body);
    // под один рейс — одна машина и объявление о грузе
    // растаможку по грузу уже выбрал заказчик (или логист взял её «под ключ»): вторую по объявлению на машину не ищем
    if (b.parentTripId) Object.assign(b, { kind: 'cargo', trucks: 1, flags: (b.flags || []).filter((f) => f !== 'customs') });
    if (b.dateTo < L.today()) throw bad('validation', 'Период размещения уже прошёл');
    if (b.kind === 'truck' && isBroker(req.user.company_id)) throw bad('broker', 'Таможенный брокер не размещает транспорт. Ищите грузы, где нужен брокер, или разместите карточку услуг', 409);
    const c = req.user.company_id;
    // маршрут считается до проверок: между проверкой пределов и записью не должно быть ожидания, иначе одновременные
    // запросы проходят предел все разом
    const values = await save(b);
    if (b.parentTripId) requireTripForSearch(req.user, b.parentTripId);
    const cap = q1('SELECT pro FROM company_stats WHERE id = ?', c).pro ? L.LIMITS.activePro : L.LIMITS.activeFree;
    if (q1(`SELECT COUNT(*) AS n FROM listings WHERE company_id = ? AND status = 'active'`, c).n >= cap)
      throw L.tbad('limit', 'Активных объявлений может быть не больше {n}. Закройте неактуальные', { n: cap }, 429);
    if (q1('SELECT COUNT(*) AS n FROM listings WHERE company_id = ? AND created_at > ?', c, new Date(Date.now() - 3600_000).toISOString()).n >= L.LIMITS.perHour)
      throw bad('rate_limit', 'Слишком много объявлений за час — попробуйте позже', 429);
    // у перевозчика с парком одинаковые маршрут и даты бывают у разных машин — для них различает марка
    const dup = q1(`SELECT id FROM listings WHERE company_id = ? AND status = 'active' AND kind = ? AND points = ? AND date_from = ? AND date_to = ?
              AND COALESCE(weight, 0) = ? AND COALESCE(body_type, '') = ? AND COALESCE(cargo_type, '') = ? AND COALESCE(adr_class, 0) = ?
              AND (kind != 'truck' OR brand = ?)`,
              c, b.kind, JSON.stringify(b.points), b.dateFrom, b.dateTo, b.weight ?? 0, b.bodyType ?? '', b.cargoType ?? '', b.adrClass ?? 0, b.brand);
    // груз тот же, а машин нужно больше — это правка прежнего объявления, а не второе
    if (dup) throw L.tbad('duplicate', 'Такое объявление у вас уже размещено: №{n}. Если нужно больше машин, измените его', { n: dup.id }, 409);
    // снятое модератором нельзя просто разместить заново
    if (q1(`SELECT 1 FROM listings WHERE company_id = ? AND status = 'removed' AND kind = ? AND from_id = ? AND to_id = ? AND closed_at > ?`,
      c, b.kind, b.points[0], b.points[b.points.length - 1], new Date(Date.now() - 30 * 86400_000).toISOString()))
      throw bad('removed', 'Такое объявление недавно снял модератор. Если это ошибка, напишите в поддержку', 409);
    const id = insert(
      `INSERT INTO listings(kind, user_id, company_id, points, from_id, to_id, brand, body_type, cargo_type, weight, volume, loading,
         date_from, date_to, pay_terms, rate, currency, description, distance_km, adr_class, flags, trucks, load_address, unload_address, load_time,
         vehicle_kind, licenses, parent_trip_id, ai_filled)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      b.kind, req.user.id, req.user.company_id, ...values, b.parentTripId ?? null, b.aiFilled ? 1 : 0,
    );
    saveContacts(id, b);
    res.json({ id });
    track(req, 'Listing Created', {
      kind: b.kind, trucks: b.trucks, customs: !!b.flags?.includes('customs'), has_rate: !!b.rate,
      from_country: countryOf(b.points[0]), to_country: countryOf(b.points[b.points.length - 1]),
      ai_filled: !!b.aiFilled, repost: !!b.parentTripId,
    });
    if (L.isReviewCompany(c)) return; // объявление проверяющего настоящим людям не рассылается
    try {
      alertSubscribers(id, req.user);
      if (b.kind === 'relocation') alertRelocators(id, req.user);
      if (b.kind === 'cargo') alertDrivers(id, req.user);
      if (b.kind === 'cargo' && b.flags?.includes('customs'))
        alertBrokers(id, req.user, (u, listingId) => L.listings({ id: u.id, company_id: u.company_id }, `l.id = :id AND ${VISIBLE}`, { id: listingId }).length > 0);
    } catch (e) {
      console.error('[alerts]', e); // сбой рассылки не должен ломать размещение
    }
  });

  const own = (req) => {
    const l = q1('SELECT * FROM listings WHERE id = ?', Number(req.params.id));
    if (!l) throw bad('not_found', 'Объявление не найдено', 404);
    if (l.company_id !== req.user.company_id) throw bad('forbidden', 'Это не ваше объявление', 403);
    return l;
  };
  app.put('/api/listings/:id', auth, staff, async (req, res) => {
    const l = own(req);
    L.requireActiveCompany(req.user);
    // без отзыва о завершённом рейсе нельзя не только разместить новое объявление, но и переделать или вернуть старое
    L.requireNoPendingReviews(req.user);
    if (l.status === 'removed') throw bad('removed', 'Объявление снято модератором', 403);
    const b = parse(listingSchema, { ...req.body, kind: l.kind });
    const values = await save(b);
    // условия, о которых уже договорились, задним числом не меняются. Число машин — можно: добавить машины
    // или закрыть остаток, пока идут рейсы по уже найденным
    if (q1(`SELECT 1 FROM trips WHERE listing_id = ? AND status = 'active'`, l.id)) {
      const cols = ['points', 'from_id', 'to_id', 'brand', 'body_type', 'cargo_type', 'weight', 'volume', 'loading', 'date_from', 'date_to', 'pay_terms',
        'rate', 'currency', 'description', null, 'adr_class', 'flags', 'trucks', 'load_address', 'unload_address', 'load_time', 'vehicle_kind', 'licenses'];
      const changed = cols.some((col, i) => col && col !== 'trucks' && String(values[i] ?? '') !== String(l[col] ?? ''));
      if (changed || l.kind === 'truck') throw bad('in_trip', 'По объявлению идёт рейс — сейчас можно изменить только число машин', 409);
    }
    const booked = q1(`SELECT ${L.BOOKED('listings')} AS n FROM listings WHERE id = ?`, l.id).n;
    if (l.kind !== 'truck' && b.trucks < booked) throw L.tbad('validation', 'По объявлению уже найдено машин: {n} — меньше указать нельзя', { n: booked });
    run(
      `UPDATE listings SET points = ?, from_id = ?, to_id = ?, brand = ?, body_type = ?, cargo_type = ?, weight = ?, volume = ?, loading = ?,
         date_from = ?, date_to = ?, pay_terms = ?, rate = ?, currency = ?, description = ?, distance_km = ?, adr_class = ?, flags = ?,
         trucks = ?, load_address = ?, unload_address = ?, load_time = ?, vehicle_kind = ?, licenses = ? WHERE id = ?`,
      ...values, l.id,
    );
    // контакты на погрузке и выгрузке можно поменять и во время рейса: человек на складе сменился
    saveContacts(l.id, b);
    // остаток закрыт — ожидающие отклики больше не нужны
    if (l.kind !== 'truck' && b.trucks <= booked) declineFullResponses(l.id);
    // растаможка больше не нужна — отклики «перевозка + растаможка» отклоняются: их цена включает работу, которой не будет
    if (L.j(l.flags, []).includes('customs') && !b.flags.includes('customs')) {
      for (const r of q(`SELECT id, company_id FROM responses WHERE listing_id = ? AND status = 'sent' AND turnkey = 1`, l.id)) {
        run(`UPDATE responses SET status = 'declined' WHERE id = ?`, r.id);
        notify(q(`SELECT id FROM users WHERE company_id = ? AND company_role != 'driver'`, r.company_id).map((u) => u.id),
          { kind: 'response', title: 'Отклик отклонён: {route}', vars: { route: b.points }, body: 'Заказчику больше не нужна растаможка — откликнитесь ещё раз, только на перевозку', link: `/listing/${l.id}` });
      }
    }
    res.json({ id: l.id });
  });
  app.post('/api/listings/:id/status', auth, staff, (req, res) => {
    const l = own(req);
    if (l.status === 'removed') throw bad('removed', 'Объявление снято модератором — вернуть его нельзя', 403);
    const { status } = parse(z.object({ status: z.enum(['active', 'closed', 'archived']) }), req.body);
    // закрыть можно и во время рейса: идущие рейсы продолжаются, новых откликов не будет. В архив — только после рейса
    if (status !== 'closed' && q1(`SELECT 1 FROM trips WHERE listing_id = ? AND status = 'active'`, l.id)) throw bad('in_trip', 'По объявлению идёт рейс — сначала завершите его', 409);
    if (status === 'active') {
      L.requireActiveCompany(req.user);
      L.requireNoPendingReviews(req.user);
      if (l.kind === 'truck' && isBroker(l.company_id)) throw bad('broker', 'Таможенный брокер не размещает транспорт. Ищите грузы, где нужен брокер, или разместите карточку услуг', 409);
      // по объявлению уже был рейс — это история сделки; для новой перевозки объявление размещают заново
      if (q1(`SELECT 1 FROM trips WHERE listing_id = ? AND status IN ('completed', 'failed')`, l.id)) throw bad('state', 'По этому объявлению уже был рейс. Нажмите «Разместить снова»', 409);
      if (l.date_to < L.today()) throw bad('state', 'Срок объявления истёк. Нажмите «Разместить снова»', 409);
      // те же пределы, что при размещении: возвратом из архива их не обойти
      if (l.status !== 'active') {
        const cap = q1('SELECT pro FROM company_stats WHERE id = ?', l.company_id).pro ? L.LIMITS.activePro : L.LIMITS.activeFree;
        if (q1(`SELECT COUNT(*) AS n FROM listings WHERE company_id = ? AND status = 'active'`, l.company_id).n >= cap)
          throw L.tbad('limit', 'Активных объявлений может быть не больше {n}. Закройте неактуальные', { n: cap }, 429);
        if (q1(`SELECT 1 FROM listings WHERE company_id = ? AND status = 'active' AND id != ? AND kind = ? AND points = ? AND date_from = ? AND date_to = ?
                  AND COALESCE(weight, 0) = ? AND COALESCE(body_type, '') = ? AND COALESCE(cargo_type, '') = ? AND COALESCE(adr_class, 0) = ?`,
          l.company_id, l.id, l.kind, l.points, l.date_from, l.date_to, l.weight ?? 0, l.body_type ?? '', l.cargo_type ?? '', l.adr_class ?? 0))
          throw bad('duplicate', 'Такое объявление у вас уже размещено', 409);
      }
    }
    // у закрытого объявления поднятие в топ снимается: метка «В топе» у него только сбивает с толку
    run(`UPDATE listings SET status = ?, closed_at = ?, boosted_until = CASE WHEN ? = 'active' THEN boosted_until ELSE NULL END WHERE id = ?`, status, status === 'active' ? null : L.now(), status, l.id);
    if (status !== 'active') declineOrphanResponses(l.id);
    if (status !== l.status) track(req, 'Listing Status Changed', { kind: l.kind, status, from: l.status });
    res.json({ ok: true });
  });
  app.post('/api/listings/:id/boost', auth, staff, (req, res) => {
    const l = own(req);
    if (l.status !== 'active') throw bad('state', 'Поднять можно только активное объявление', 409);
    L.requireActiveCompany(req.user);
    L.requireNoPendingReviews(req.user);
    tx(() => {
      // повторное нажатие не должно списывать деньги второй раз: пока объявление в топе, поднять его снова нельзя
      if (q1('SELECT boosted_until FROM listings WHERE id = ?', l.id).boosted_until > L.now()) throw bad('state', 'Объявление уже в топе', 409);
      const c = q1('SELECT cs.pro, c.balance FROM companies c JOIN company_stats cs ON cs.id = c.id WHERE c.id = ?', req.user.company_id);
      // на тарифе Pro поднятие в топ входит в подписку, но не безлимитно — иначе одна компания займёт всю первую страницу
      if (c.pro && q1('SELECT COUNT(*) AS n FROM listings WHERE company_id = ? AND boosted_until > ?', req.user.company_id, L.now()).n >= L.LIMITS.boostsPro)
        throw L.tbad('limit', 'Одновременно в топе может быть не больше {n} объявлений', { n: L.LIMITS.boostsPro }, 429);
      if (!c.pro) {
        if (c.balance < L.BOOST_PRICE) throw bad('balance', 'Недостаточно средств на балансе', 402);
        run('UPDATE companies SET balance = balance - ? WHERE id = ?', L.BOOST_PRICE, req.user.company_id);
        run(`INSERT INTO transactions(company_id, amount, kind, note) VALUES(?, ?, 'boost', ?)`, req.user.company_id, -L.BOOST_PRICE, `Объявление №${l.id}`);
      }
      run('UPDATE listings SET boosted_until = ? WHERE id = ?', new Date(Date.now() + 24 * 3600_000).toISOString(), l.id);
    });
    track(req, 'Listing Boosted', { kind: l.kind });
    res.json({ ok: true });
  });

  // ---- карточка ----
  app.get('/api/listings/:id', auth, (req, res) => {
    const id = Number(req.params.id);
    const own0 = q1('SELECT company_id, status FROM listings WHERE id = ?', id);
    if (!own0 || !L.seesCompany(req.user, own0.company_id) || L.hiddenFrom(id, req.user.company_id)) throw bad('not_found', 'Объявление не найдено', 404);
    // Контакты автора и точные адреса (server/contacts.js): своё объявление и то, по которому у компании есть отклик
    // или рейс, открывается всегда; закрытое чужое — без контактов; остальные — в пределах суточного счёта.
    let contact = true;
    let contactLimit = false;
    // просмотры считаем по одному на пользователя в день, свои не считаем
    if (own0.company_id !== req.user.company_id) {
      if (!req.user.is_admin) L.rateLimit('card:' + req.user.id, 90, 60_000, 'Слишком много запросов, подождите минуту');
      const c = req.user.company_id;
      const related = !!q1('SELECT 1 FROM responses WHERE listing_id = ? AND company_id = ? LIMIT 1', id, c)
        || !!q1('SELECT 1 FROM trips WHERE listing_id = ? AND (customer_company = ? OR carrier_company = ?) LIMIT 1', id, c, c);
      if (!related) {
        if (own0.status !== 'active') contact = false;
        else if (!contactAllowed(req.user, `l:${id}`)) contact = !(contactLimit = true);
      }
      const first = run('INSERT OR IGNORE INTO listing_views(listing_id, user_id, day) VALUES(?, ?, ?)', id, req.user.id, L.today()).changes;
      if (first) run('UPDATE listings SET views = views + 1 WHERE id = ?', id);
      // один раз в сутки на человека и объявление, как счётчик просмотров: повторные открытия — не новые интересы
      if (first) track(req, 'Listing Viewed', { kind: q1('SELECT kind FROM listings WHERE id = ?', id)?.kind, contact: contactLimit ? 'limit' : contact ? 'shown' : 'closed', related });
    }
    const [l] = L.listings(req.user, 'l.id = :id', { id }, '', { contact });
    const market = marketRate(l.kind, { exceptId: l.id, bodyType: l.bodyType, km: l.distanceKm, weight: l.weight, fromId: l.fromId, toId: l.toId });
    // ставка этого объявления в тенге за километр — для сравнения с рынком в любой валюте
    if (market && l.rate && l.distanceKm) market.perKm = Math.round(toKzt(l.rate, l.currency) / l.distanceKm);
    const out = { ...l, contactLimit, market, matches: l.mine && l.status === 'active' ? matchesFor(req.user, l) : [] };
    // рейсы по объявлению: владельцу — все, остальным — только свои
    out.trips = q(
      `SELECT t.id, t.status, t.stage, t.plate, t.vehicle_brand AS vehicleBrand, t.driver_name AS driverName, t.confirmed_at IS NOT NULL AS confirmed,
         cc.name AS carrierName, uc.name AS customerName
       FROM trips t JOIN companies cc ON cc.id = t.carrier_company JOIN companies uc ON uc.id = t.customer_company
       WHERE t.listing_id = :l AND (:mine OR t.customer_company = :c OR t.carrier_company = :c) ORDER BY t.id`,
      { l: l.id, mine: l.mine ? 1 : 0, c: req.user.company_id },
    ).map((t) => ({ ...t, confirmed: !!t.confirmed }));
    // растаможка по грузу уже выбрана (брокер или перевозчик «под ключ»): владельцу не предлагаем искать брокера,
    // откликающимся — отклик «перевозка + растаможка»
    out.customsChosen = !!q1(`SELECT 1 FROM broker_jobs WHERE listing_id = ? AND status != 'cancelled'`, l.id);
    if (l.mine) {
      out.responses = q(
        `SELECT r.id, r.message, r.price, r.currency, r.status, r.trucks, r.turnkey, r.created_at AS createdAt, r.user_id AS userId, u.name AS userName, u.phone, u.settings, u.company_id AS u_company,
           v.brand AS v_brand, v.plate AS v_plate, v.body_type AS v_body, v.weight AS v_weight,
           r.company_id, ${L.COMPANY_COLS('cs', 'c_')},
           (SELECT id FROM chats c WHERE c.listing_id = r.listing_id AND c.peer_id = r.user_id) AS chatId
         FROM responses r JOIN users u ON u.id = r.user_id JOIN company_stats cs ON cs.id = r.company_id
         LEFT JOIN vehicles v ON v.id = r.vehicle_id AND v.company_id = r.company_id
         WHERE r.listing_id = ? AND r.status != 'withdrawn' ORDER BY r.id DESC`,
        l.id,
      ).map((r) => ({ id: r.id, message: r.message, price: r.price, currency: r.currency, status: r.status, trucks: r.trucks, turnkey: !!r.turnkey, createdAt: r.createdAt, chatId: r.chatId,
        vehicle: r.v_brand ? { brand: r.v_brand, plate: r.v_plate, bodyType: r.v_body, weight: r.v_weight } : null,
        user: { id: r.userId, name: r.userName, phone: L.phoneFor(req.user, { phone: r.phone, settings: r.settings, company_id: r.u_company }) }, company: L.companyOut(r, 'c_') }));
    } else {
      if (l.myResponse) out.chatId = q1('SELECT id FROM chats WHERE listing_id = ? AND peer_id = ?', l.id, req.user.id)?.id || null;
      // сколько откликов ещё можно отправить (отозванные тоже считаются — это защита от спама)
      out.responsesLeft = Math.max(0, 3 - q1('SELECT COUNT(*) AS n FROM responses WHERE listing_id = ? AND company_id = ?', l.id, req.user.company_id).n);
    }
    res.json(out);
  });
}
