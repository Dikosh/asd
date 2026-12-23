// Общие помощники: ошибки, валидация, сессии, SSE, сериализация.
import crypto from 'node:crypto';
import { dataVersion, q, q1, run } from './db.js';
import { cityById, isValidBin } from './geo.js';

// Демо-режим включается только явно: он показывает код входа на экране и даёт вход одним нажатием под любой ролью.
// Подложка карты. По умолчанию — серверы OpenStreetMap: им нужен заголовок Referer, и они рассчитаны
// на небольшую нагрузку. Для боевого запуска задайте своего поставщика: TILE_URL и TILE_ATTRIBUTION.
export const TILES = {
  url: process.env.TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: process.env.TILE_ATTRIBUTION || '© OpenStreetMap',
};
export const TILE_ORIGIN = (() => {
  try { return new URL(TILES.url.replace(/\{[a-z]\}/g, 'a').replace(/\{[^}]+\}/g, '0')).origin.replace(/\/\/a\./, '//*.'); } catch { return ''; }
})();
export const DEMO = process.env.DEMO_MODE === '1';
export const PROD = process.env.NODE_ENV === 'production';

export const ROLES = ['customer', 'carrier', 'logist', 'broker', 'driver'];
export const BODY = [
  'tent', 'ref', 'isotherm', 'board', 'container', 'tank', 'tipper', 'trawl', 'carrier', 'grain', 'van',
  'jumbo', 'mega', 'coupling', 'allmetal', 'platform', 'open', 'timber', 'cattle', 'cement', 'gas', 'bitumen', 'foodtank', 'chemtank',
  'crane', 'tow', 'concrete', 'pickup', 'minibus', 'bus', 'tractor',
];
export const FLAGS = ['tir', 'cmr', 'ekmt', 't1', 'customs'];
/** «Нужен таможенный брокер» имеет смысл только у международного груза: у внутреннего маршрута отметка не показывается и не сохраняется. */
export const customsOnlyIntl = (flags, international) => (international ? flags : flags.filter((f) => f !== 'customs'));
// Тариф Pro оплачивается с баланса компании на 30 дней.
export const PLAN = { price: 9900, days: 30, free: { seats: 2, alerts: 3 }, pro: { seats: 10, alerts: 50 } };
// типы груза — по группам, как в форме (web/src/core.tsx CARGO_GROUPS); новые — только в конец группы, старые не убирать: они есть в объявлениях
export const CARGO = ['food', 'frozen', 'chilled', 'fruit', 'drinks', 'alcohol', 'sugar', 'meat', 'fish', 'dairy', 'eggs', 'confectionery', 'canned', 'salt', 'vegoil', 'agro', 'feed', 'fertilizer', 'hay', 'cotton', 'livestock', 'seeds', 'oilseeds', 'plants', 'building', 'cement', 'brick', 'bulk', 'timber', 'glass', 'precast', 'drywall', 'insulation', 'roofing', 'tiles', 'windows', 'boards', 'pallets', 'metal', 'rolled', 'pipes', 'scrap', 'coal', 'ore', 'nonferrous', 'rebar', 'wastepaper', 'recycling', 'consumer', 'appliances', 'furniture', 'textile', 'household', 'medicine', 'paper', 'packaging', 'plastic', 'chemicals', 'toys', 'sport', 'books', 'dishes', 'marketplace', 'equipment', 'machinery', 'cars', 'parts', 'cable', 'trucks', 'motorcycles', 'boats', 'solar', 'groupage', 'container', 'oversize', 'adr', 'fuel', 'moving', 'palletized', 'bigbag', 'valuables', 'humanitarian', 'parcels', 'other'];
export const LOADING = ['top', 'rear', 'full', 'side'];
export const KINDS = ['cargo', 'truck', 'relocation'];
// Платный каталог услуг: исполнитель платит за показ своей карточки, заказчики звонят ему напрямую
export const SERVICE_CATEGORIES = ['relocation', 'escort', 'broker'];
export const SERVICE_PLAN = { price: 5000, days: 30 };
// Перегон: машину или технику заказчика ведёт своим ходом перегонщик
export const RELOC_VEHICLES = ['car', 'truck', 'special', 'bus', 'moto', 'other'];
// категории прав РК; tractor — удостоверение тракториста-машиниста (погрузчики, тракторы, экскаваторы)
export const LICENSES = ['A', 'B', 'BE', 'C', 'CE', 'D', 'DE', 'tractor'];
/** Подходят ли права перегонщику: в заявке категории перечислены как варианты («грузовик — C или CE»), хватает любой из них. */
export const licensesFit = (need, has) => !need.length || need.some((x) => has.includes(x));
export const PAY = ['prepay', 'cash', 'card', 'cashless_vat', 'cashless_novat'];
export const CURRENCIES = ['KZT', 'USD', 'RUB'];
export const STAGES = ['planned', 'to_loading', 'loading', 'in_transit', 'unloading', 'delivered'];
export const DOC_KINDS = ['id_card', 'selfie', 'registration', 'license', 'customs_license', 'driver_license', 'other'];
export const BOOST_PRICE = 500;
export const MAX_SPEED = 160; // км/ч: быстрее грузовик не едет, такие точки GPS отбрасываются
// Отзыв другой стороны виден, когда отзывы оставили обе стороны рейса или прошло 7 дней (для запросов с псевдонимом r).
export const REVIEW_VISIBLE = `(EXISTS (SELECT 1 FROM reviews o WHERE o.trip_id = r.trip_id AND o.author_company = r.target_company)
  OR r.created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days'))`;
// Ограничения на объявления одной компании — чтобы один участник не занял всю выдачу и не исказил статистику цен.
// contacts*: сколько карточек с контактами компания открывает в сутки (server/contacts.js) — новая и непроверенная / проверенная или на Pro
export const LIMITS = { activeFree: 30, activePro: 200, perHour: 20, boostsPro: 10, contactsNew: 100, contactsTrusted: 400 };

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}
export const bad = (code, message, status = 400) => new HttpError(status, code, message);
/** Ошибка с подстановками: клиент получает шаблон и значения и показывает текст на языке пользователя. */
export const tbad = (code, tpl, vars, status = 400) => {
  const e = bad(code, tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? ''), status);
  e.extra = { tpl, vars };
  return e;
};
// Ошибки проверки — по-русски и с названием поля; клиент по field/rule/n показывает их на языке пользователя.
const FIELD_RU = {
  name: 'Имя', email: 'Почта', companyName: 'Название компании', phone: 'Телефон', code: 'Код', bin: 'БИН', about: 'О компании', weight: 'Вес', volume: 'Объём',
  rate: 'Ставка', price: 'Цена', description: 'Описание', text: 'Текст', message: 'Сообщение', title: 'Заголовок', body: 'Текст', brand: 'Марка', plate: 'Госномер',
  points: 'Маршрут', dateFrom: 'Дата начала', dateTo: 'Дата окончания', reason: 'Причина', review: 'Отзыв', note: 'Комментарий', salary: 'Зарплата', position: 'Должность',
  reply: 'Ответ', vehicle: 'Машина', experience: 'Стаж', rating: 'Оценка', cityId: 'Город', role: 'Роль', kind: 'Тип',
  companyForm: 'Форма компании', trucks: 'Число машин', currency: 'Валюта', licenses: 'Права',
};
const RULE_RU = {
  required: 'обязательное поле', min_len: 'не короче {n} симв.', max_len: 'не длиннее {n} симв.', min: 'не меньше {n}', max: 'не больше {n}',
  email: 'проверьте адрес почты', invalid: 'недопустимое значение', gt: 'больше {n}',
};
function issueOut(i) {
  const field = String(i.path[0] ?? '');
  let rule = 'invalid';
  let n;
  // у правила задан свой текст по-русски (например, «Укажите пункт погрузки и пункт выгрузки») — он точнее общего
  // (стандартные тексты zod про перечень значений сюда не попадают — в них русские только сами значения: «'ИП' | 'ТОО'»)
  if (!['invalid_type', 'invalid_enum_value', 'invalid_literal', 'invalid_union'].includes(i.code) && /[а-яё]/i.test(i.message)) return { field, message: i.message };
  if (i.code === 'invalid_type' && (i.received === 'undefined' || i.received === 'null')) rule = 'required';
  else if (i.code === 'too_small') [rule, n] = [i.type === 'string' || i.type === 'array' ? (Number(i.minimum) <= 1 ? 'required' : 'min_len') : i.inclusive === false ? 'gt' : 'min', Number(i.minimum)];
  else if (i.code === 'too_big') [rule, n] = [i.type === 'string' || i.type === 'array' ? 'max_len' : 'max', Number(i.maximum)];
  else if (i.code === 'invalid_string' && i.validation === 'email') rule = 'email';
  else if (i.code === 'custom') return { field, message: i.message }; // свой текст — уже по-русски
  else if (field === 'accept') return { field, message: 'Нужно принять правила платформы' };
  const text = RULE_RU[rule].replace('{n}', n);
  // поле без русского названия — служебное имя («companyForm») человеку не показываем
  return { field, rule, n, message: FIELD_RU[field] ? `${FIELD_RU[field]}: ${text}` : 'Проверьте введённые данные' };
}
/** Есть ли в запросе непомерно длинный список: проверка схемой обходит каждый элемент, и тысячи элементов надолго занимают сервер. */
const hugeList = (v, depth = 0) => depth < 6 && v !== null && typeof v === 'object'
  && (Array.isArray(v) ? v.length > 2000 || v.slice(0, 50).some((x) => hugeList(x, depth + 1)) : Object.values(v).slice(0, 200).some((x) => hugeList(x, depth + 1)));
export const parse = (schema, data) => {
  if (hugeList(data)) throw bad('validation', 'Слишком длинный список в запросе');
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const first = issueOut(r.error.issues[0]);
    const e = bad('validation', first.message);
    e.extra = { field: first.field, rule: first.rule, n: first.n };
    throw e;
  }
  return r.data;
};
// Имя человека и название компании видны другим в чате, откликах и уведомлениях. Поэтому в них нельзя: значки и разметку
// (галочка «проверено», теги страницы) и слова, которыми называет себя только сама площадка, — иначе мошенник пишет
// от имени «Поддержки Ovi».
const NAME_CHARS = /^[\p{L}\p{M}\p{N} .,\-–—«»"'’()（）·・&№/+]+$/u;
// «ovi» — только отдельным словом: внутри обычных имён оно встречается (Novikov, Petrovich). Прежние названия площадки тоже заняты.
const NAME_RESERVED = /(?<![\p{L}\p{N}])(?:ovi|ови)(?:kz|кз)?(?![\p{L}\p{N}])|timma|тимма|jolda|жолда|поддержк|модерат|модерац|администра|support|admin|служб\S* безопасност|проверен|verified|официальн|official|қолдау|тексерілген|客服|官方|管理员/iu;
// Буквы, похожие на латинские и кириллические (а/a, о/o, р/p, і/i…): «Оvі Модеpатор» из смеси алфавитов выглядит как
// «Ovi Модератор», поэтому запретные слова ищутся ещё и в тексте, где такие буквы сведены к одному алфавиту.
const TO_LAT = { а: 'a', е: 'e', ё: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ї: 'i', ј: 'j', к: 'k', м: 'm', т: 't', в: 'b', н: 'h', ѕ: 's', ԁ: 'd', һ: 'h', ү: 'y', ο: 'o', α: 'a', ν: 'v', ι: 'i', ρ: 'p', τ: 't', κ: 'k', ε: 'e', ı: 'i' };
const TO_CYR = { a: 'а', e: 'е', o: 'о', p: 'р', c: 'с', y: 'у', x: 'х', k: 'к', m: 'м', t: 'т', b: 'в', h: 'н', ο: 'о', α: 'а', ρ: 'р', κ: 'к', ε: 'е', τ: 'т' };
const fold = (v, map) => [...v.toLowerCase()].map((ch) => map[ch] ?? ch).join('');
const reserved = (v) => NAME_RESERVED.test(v) || NAME_RESERVED.test(fold(v, TO_LAT)) || NAME_RESERVED.test(fold(v, TO_CYR));
export const nameOk = (v) => NAME_CHARS.test(v) && !reserved(v);
/** Правила для имени человека и названия компании (см. выше) — добавляются к полю схемы. */
export const safeName = (field) => field
  .refine((v) => NAME_CHARS.test(v), 'Допустимы только буквы, цифры, пробелы и знаки . , - « » ( ) （ ） · & № / +')
  .refine((v) => !reserved(v), 'Слова «Ovi», «поддержка», «модератор», «проверено» и похожие в имени и названии использовать нельзя');
// Ограничение частоты: сколько раз за окно времени. Устаревшие записи вычищаются, чтобы таблица не росла.
const attempts = new Map();
export function rateLimit(key, max, windowMs, message = '') {
  const t = Date.now();
  const list = (attempts.get(key) || []).filter((x) => t - x < windowMs);
  list.w = windowMs;
  if (list.length >= max) {
    attempts.set(key, list);
    if (message) throw bad('rate_limit', message, 429);
    throw tbad('rate_limit', 'Слишком много попыток. Попробуйте через {n} мин', { n: Math.max(1, Math.ceil((windowMs - (t - list[0])) / 60_000)) }, 429);
  }
  list.push(t);
  attempts.set(key, list);
}
setInterval(() => {
  const t = Date.now();
  for (const [k, list] of attempts) if (!list.some((x) => t - x < (list.w || 3600_000))) attempts.delete(k);
}, 10 * 60_000).unref();
/** Первое ли это действие за окно времени: для счётчиков, которые нельзя накручивать повторными нажатиями. */
export function firstTime(key, windowMs = 86400_000) {
  const t = Date.now();
  if (attempts.get(key)?.some((x) => t - x < windowMs)) return false;
  const list = [t];
  list.w = windowMs;
  attempts.set(key, list);
  return true;
}
/** Предел на просмотр каталогов (компании, услуги, перегонщики, цены): человеку хватает с запасом, сборщику базы — нет. */
export function browseLimit(req) {
  if (!req.user.is_admin) rateLimit('dir:' + req.user.id, 60, 60_000, 'Слишком много запросов, подождите минуту');
}
/** Адрес посетителя для счётчиков. У IPv6 один абонент владеет целой подсетью /64 — считаем её одним адресом. */
export function ip(req) {
  const a = String(req.ip || '');
  if (!a.includes(':') || a.startsWith('::ffff:')) return a;
  return a.split(':').slice(0, 4).join(':') + '::/64';
}
// Типовые приёмы мошенников в переписке: номер банковской карты, просьба сообщить код из SMS, перевод «на карту».
// Сообщение не блокируется (ошибиться легко), но получатель видит под ним предупреждение.
const SCAM = [/код\S*\s+(?:из|от|с|по|в)\s+(?:смс|sms)|(?:смс|sms)[\s-]*код|код\S*\s+подтвержд|продиктуйте\s+код|назовите\s+код/i,
  // «код, который пришёл в смс, продиктуйте», «скиньте код из сообщения»
  /(?:код|смс|sms)[^.!?\n]{0,40}(?:продикт|назови|назовите|скажите|сообщите|скиньте|отправьте мне)|(?:продикт|назовите|скажите|сообщите|скиньте)\S*[^.!?\n]{0,40}(?:код|смс|sms)/i,
  /(?:перев(?:од|ед|ест)\S*|предоплат\S*|аванс\S*|оплат\S*|скин\S*)[^.!?\n]{0,40}\sна\s+(?:карт|kaspi|каспи)/i, /kaspi\s*(?:gold|голд)|каспи\s*(?:голд|gold)/i];
// Номер карты — 16 цифр, начало 2–6 и сходится контрольная цифра (алгоритм Луна): номер заказа или сумма с нулями не похожи
const luhn = (d) => [...d].reverse().reduce((s, ch, i) => { let x = +ch; if (i % 2) { x *= 2; if (x > 9) x -= 9; } return s + x; }, 0) % 10 === 0;
const cardLike = (text) => [...text.matchAll(/(?<!\d)(?:\d[ -]?){15}\d(?!\d)/g)].some((m) => { const d = m[0].replace(/\D/g, ''); return /^[2-6]/.test(d) && !/^(\d)\1+$/.test(d.slice(1)) && luhn(d); });
export const scamHint = (text) => { const s = String(text || ''); return cardLike(s) || SCAM.some((re) => re.test(s)); };
export const now = () => new Date().toISOString();
export const token = (n = 24) => crypto.randomBytes(n).toString('base64url');
export const j = (s, d) => {
  try {
    return JSON.parse(s);
  } catch {
    return d;
  }
};
export const today = () => new Date().toISOString().slice(0, 10);

export function normPhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  // привычные местные записи: 701 123 45 67, 8 701 123 45 67 и +7 8 701… — это один и тот же номер
  if (digits.length === 10) digits = '7' + digits;
  else if (digits.length === 11 && digits[0] === '8') digits = '7' + digits.slice(1);
  // код страны введён дважды: «+7» в списке и «+7 701…» или «8 701…» в поле
  else if (digits.length === 12 && (digits.startsWith('77') || digits.startsWith('78'))) digits = '7' + digits.slice(2);
  // у номеров Казахстана и России (+7) ровно 11 цифр
  if (digits[0] === '7' ? digits.length !== 11 : digits.length < 10 || digits.length > 15) throw bad('phone', 'Некорректный номер телефона. Пример: +7 701 123 45 67');
  return '+' + digits;
}

// ---------- сессии ----------
export function cookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null; // испорченная cookie — считаем, что её нет
  }
}
/** Выдать cookie, не затирая уже выданные в этом ответе (при входе их несколько). maxAge = 0 — удалить. */
export function setCookie(req, res, name, value, maxAge, path = '/') {
  const secure = maxAge && (req.secure || (PROD && process.env.INSECURE_COOKIES !== '1')) ? '; Secure' : '';
  const prev = [res.getHeader('Set-Cookie') || []].flat().filter((c) => !c.startsWith(`${name}=`));
  res.setHeader('Set-Cookie', [...prev, `${name}=${value}; HttpOnly; Path=${path}; SameSite=Lax; Max-Age=${maxAge}${secure}`]);
}
const sessionCookie = (req, res, sid) => setCookie(req, res, 'sid', sid, 2592000);
export function startSession(req, res, userId) {
  const sid = token(32);
  run('INSERT INTO sessions(token, user_id) VALUES(?, ?)', sid, userId);
  sessionCookie(req, res, sid);
}
/**
 * Закрыть вход человека: один (sid) или все. Вместе с входом уходит всё, что на нём держится: уведомления на это
 * устройство (в браузер и в приложение) и открытые потоки событий — иначе потерянный телефон продолжал бы получать
 * отклики и маршруты, а открытая вкладка — GPS.
 */
export function dropSessions(userId, sid = null) {
  const [where, arg] = sid ? ['sid = ?', sid] : ['user_id = ?', userId];
  run(`DELETE FROM sessions WHERE ${sid ? 'token = ?' : 'user_id = ?'}`, arg);
  run(`DELETE FROM push_subs WHERE ${where}`, arg);
  run(`DELETE FROM push_devices WHERE ${where}`, arg);
  for (const res of [...(streams.get(userId) || [])]) {
    if (sid && res.sid !== sid) continue;
    // страница или приложение сразу показывают экран входа, не дожидаясь следующего запроса
    res.write('event: logout\ndata: {}\n\n');
    res.end();
  }
}
export function endSession(req, res) {
  const sid = cookie(req, 'sid');
  if (sid) run('DELETE FROM sessions WHERE token = ?', sid);
  setCookie(req, res, 'sid', '', 0);
}
export function loadUser(req, res, next) {
  const sid = cookie(req, 'sid');
  // вход действует 30 дней с последнего обращения: пока человек пользуется сайтом или приложением (например, передаёт GPS
  // в длинном рейсе), он не обрывается. Месяц без единого запроса — и нужно войти заново
  const s = sid ? q1(`SELECT user_id, COALESCE(used_at, created_at) AS used FROM sessions WHERE token = ? AND COALESCE(used_at, created_at) > strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')`, sid) : null;
  req.user = s ? q1('SELECT * FROM users WHERE id = ?', s.user_id) || null : null;
  // учётные записи из демо-данных вне демо-режима не действуют — в том числе вход, открытый ещё во время демо
  if (req.user?.is_demo && !DEMO) req.user = null;
  req.sid = req.user ? sid : null;
  // продлеваем не чаще раза в сутки: отметка в базе и cookie на новые 30 дней
  if (req.user && Date.parse(s.used) < Date.now() - 86400_000) {
    run('UPDATE sessions SET used_at = ? WHERE token = ?', now(), sid);
    sessionCookie(req, res, sid);
  }
  // отметка активности не чаще раза в час — лишних записей в базу на каждый запрос не делаем
  if (req.user && (!req.user.last_seen || Date.parse(req.user.last_seen) < Date.now() - 3600_000)) run('UPDATE users SET last_seen = ? WHERE id = ?', now(), req.user.id);
  next();
}
/** Телефон человека для стороннего зрителя: скрыт, если владелец так настроил. Своя компания видит всегда. */
export function phoneFor(viewer, u) {
  return viewer.company_id === u.company_id || j(u.settings, {}).showPhone !== false ? u.phone : null;
}
export function auth(req, _res, next) {
  if (!req.user) throw bad('unauthorized', 'Требуется вход', 401);
  next();
}
/** Владелец компании: управляет сотрудниками и тарифом. */
export function owner(req, _res, next) {
  if (req.user?.company_role !== 'owner') throw bad('forbidden', 'Доступно только владельцу компании', 403);
  next();
}
/** Сотрудник с правом вести сделки. Водитель из команды видит рейсы и делится GPS, но не управляет объявлениями и деньгами. */
export function staff(req, _res, next) {
  if (req.user?.company_role === 'driver') throw bad('forbidden', 'Водителю это действие недоступно — обратитесь к владельцу компании', 403);
  next();
}
export function requireActiveCompany(user) {
  if (q1('SELECT banned FROM companies WHERE id = ?', user.company_id)?.banned) throw bad('banned', 'Компания заблокирована модератором. Причина и обжалование — в разделе «Помощь → Поддержка»', 403);
}
/** Состоявшаяся сделка — основание для отзыва и записи в чёрный список: рейс завершён либо сорван после того,
 *  как перевозчик подтвердил машину и водителя. Рейс, отменённый до выезда, основанием не считается —
 *  иначе можно принять отклик конкурента, сразу отменить рейс и испортить ему репутацию. */
/** Оценка водителя по отзывам заказчиков. Как у компаний: в среднее идут только проверенные компании, от каждой — её последний отзыв. */
export function driverRating(phone) {
  if (!phone) return null;
  const r = q1(
    `SELECT COUNT(*) AS n, (SELECT ROUND(AVG(d.rating), 1) FROM driver_reviews d JOIN companies a ON a.id = d.author_company
       WHERE d.driver_phone = :p AND a.verified = 'verified' AND a.banned = 0
         AND NOT EXISTS (SELECT 1 FROM driver_reviews n WHERE n.driver_phone = d.driver_phone AND n.author_company = d.author_company AND n.id > d.id)) AS avg
     FROM driver_reviews WHERE driver_phone = :p`,
    { p: phone },
  );
  return { rating: r.avg, reviews: r.n };
}
/** Отзывы о водителе для показа: последние 30. */
export const driverReviews = (phone) => q(
  `SELECT d.rating, d.text, d.created_at AS createdAt, a.name AS author, a.id AS authorId, a.verified = 'verified' AS counted
   FROM driver_reviews d JOIN companies a ON a.id = d.author_company WHERE d.driver_phone = ? ORDER BY d.id DESC LIMIT 30`, phone,
).map((r) => ({ ...r, counted: !!r.counted }));
/** Оценка исполнителя по карточке услуги: видимые отзывы заказчиков; в среднее — проверенные компании. */
export function serviceRating(serviceId, providerCompany) {
  const r = q1(
    `SELECT COUNT(*) AS n, (SELECT ROUND(AVG(v.rating), 1) FROM visible_service_reviews v JOIN companies a ON a.id = v.author_company
       WHERE v.service_id = :s AND v.target_company = :c AND a.verified = 'verified' AND a.banned = 0) AS avg
     FROM visible_service_reviews WHERE service_id = :s AND target_company = :c`,
    { s: serviceId, c: providerCompany },
  );
  return { rating: r.avg, reviews: r.n };
}
export const DEAL_DONE_SQL = `(status = 'completed' OR (status = 'failed' AND confirmed_at IS NOT NULL))`;
export const dealDone = (trip) => trip.status === 'completed' || (trip.status === 'failed' && !!trip.confirmed_at);
/** Повторное нажатие «Оплатить» не должно списывать деньги второй раз: такую же покупку принимаем не раньше чем через полминуты. */
export function requireNoRecentPayment(companyId, kind, note = '%') {
  const since = new Date(Date.now() - 30_000).toISOString();
  // note — какая именно покупка (карточка услуги №…): оплата другой карточки повтором не считается
  if (q1('SELECT 1 FROM transactions WHERE company_id = ? AND kind = ? AND note LIKE ? AND created_at > ?', companyId, kind, note, since))
    throw bad('duplicate', 'Оплата уже прошла. Если нужно оплатить ещё раз, повторите через минуту', 409);
}
/** Журнал действий модератора: кто, что и почему сделал. */
export function modLog(user, action, target = '', note = '') {
  run('INSERT INTO mod_log(admin_user, action, target, note) VALUES(?, ?, ?, ?)', user.id, action, String(target), note);
}
export function admin(req, _res, next) {
  if (!req.user?.is_admin) throw bad('forbidden', 'Только для администратора', 403);
  next();
}

// ---------- события в реальном времени (SSE) ----------
const streams = new Map();
export function subscribe(userId, res, sid = null) {
  res.sid = sid;
  if (!streams.has(userId)) streams.set(userId, new Set());
  const set = streams.get(userId);
  // не больше пяти вкладок на пользователя: самая старая закрывается. Ей об этом сообщается (`replaced`), чтобы она
  // не переподключалась сама и не вытесняла следующую — иначе шесть вкладок без конца закрывают потоки друг другу
  if (set.size >= 5) {
    const oldest = set.values().next().value;
    set.delete(oldest);
    oldest.end('event: replaced\ndata: {}\n\n');
  }
  set.add(res);
  res.on('close', () => streams.get(userId)?.delete(res));
}
/** Остановка сервера: открытые потоки событий закрываются сами, клиенты переподключатся к новой версии. */
export function closeStreams() {
  for (const set of streams.values()) for (const res of set) res.end();
  streams.clear();
}
/** Входы (сессии) человека, в которых сайт или приложение сейчас открыты: у них есть живой поток событий. */
export const openSessions = (userId) => new Set([...(streams.get(userId) || [])].map((res) => res.sid).filter(Boolean));
export function push(userIds, type, data = {}) {
  for (const id of new Set([userIds].flat())) {
    for (const res of streams.get(id) || []) res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}
setInterval(() => {
  for (const set of streams.values()) for (const res of set) res.write(': ping\n\n');
}, 25000).unref();

// ---------- компании ----------
/**
 * Индикатор репутации. Зелёный — отзывы минимум от трёх разных компаний со средней от 4 и без записей в чёрном списке;
 * красный — средняя ниже 3 по отзывам минимум двух компаний либо две записи в чёрном списке.
 * Один отзыв или одна запись чёрного списка не делают компанию красной — иначе репутацию можно сломать за минуту;
 * а зелёной компания с записью в чёрном списке не бывает (пока запись есть — серый).
 */
export function indicator(rating, reviews, bl, reviewers = reviews) {
  if (bl >= 2 || (reviewers >= 2 && rating < 3)) return 'red';
  if (reviewers >= 3 && rating >= 4 && bl === 0) return 'green';
  return 'gray';
}
/** Компания из строки company_stats (prefix — если поля выбраны с префиксом, например c_). */
export function companyOut(r, prefix = '') {
  const g = (k) => r[prefix + k];
  return {
    id: prefix ? r.company_id : r.id,
    name: g('name'),
    form: g('form'),
    kind: g('kind'),
    verified: g('verified'),
    rating: g('rating'),
    reviews: g('reviews'),
    trips: g('trips'),
    blacklisted: g('bl'),
    pro: !!g('pro'),
    banned: !!g('banned'),
    sample: !!g('is_sample'),
    // заблокированная компания всегда «красная», какими бы ни были прежние отзывы
    indicator: g('banned') ? 'red' : (() => {
      const i = indicator(g('rating'), g('reviews'), g('bl'), g('reviewers'));
      // «зелёной» может быть только компания, которую проверил модератор
      return i === 'green' && g('verified') !== 'verified' ? 'gray' : i;
    })(),
    why: indicatorWhy(r, prefix),
  };
}
/** Почему индикатор не зелёный: экраны называют причину словами, а не одним цветом. */
export function indicatorWhy(r, prefix = '') {
  const g = (k) => r[prefix + k];
  if (g('banned')) return 'banned';
  const bl = g('bl') || 0, n = g('reviewers') ?? g('reviews') ?? 0, rating = g('rating');
  if (bl >= 2) return 'blacklist';
  if (n >= 2 && rating < 3) return 'low';
  if (bl >= 1) return 'blacklist';
  if (n < 3) return 'few';
  if (rating < 4) return 'mixed';
  return g('verified') === 'verified' ? null : 'unverified';
}
export const COMPANY_COLS = (a, p) =>
  ['name', 'form', 'kind', 'verified', 'rating', 'reviews', 'reviewers', 'trips', 'bl', 'pro', 'banned', 'is_sample'].map((k) => `${a}.${k} AS ${p}${k}`).join(', ');

// ---------- объявления ----------
/**
 * Сколько машин по объявлению уже найдено: идущие и завершённые рейсы. Отменённый рейс место освобождает.
 * Объявление принимает отклики, пока найдено меньше машин, чем нужно (listings.trucks).
 */
export const BOOKED = (a) => `(SELECT COUNT(*) FROM trips t WHERE t.listing_id = ${a}.id AND t.status IN ('active', 'completed'))`;
const LISTING_SQL = `
SELECT l.*, u.name AS user_name, u.phone AS user_phone, COALESCE(json_extract(u.settings, '$.showPhone'), 1) AS user_show_phone, ${COMPANY_COLS('cs', 'c_')},
  m.marked AS m_marked, m.note AS m_note, m.hidden AS m_hidden,
  (SELECT COUNT(*) FROM responses r WHERE r.listing_id = l.id AND r.status IN ('sent', 'accepted')) AS responses_count,
  (SELECT r.id || ':' || r.status FROM responses r WHERE r.listing_id = l.id AND r.user_id = :viewer ORDER BY r.id DESC LIMIT 1) AS my_response,
  (SELECT t.id FROM trips t WHERE t.listing_id = l.id AND t.status = 'active' AND (t.customer_company = :viewerCompany OR t.carrier_company = :viewerCompany)
    ORDER BY t.id DESC LIMIT 1) AS trip_id,
  ${BOOKED('l')} AS booked,
  EXISTS (SELECT 1 FROM trips t WHERE t.listing_id = l.id AND t.status IN ('completed', 'failed')) AS had_trip,
  EXISTS (SELECT 1 FROM partners p WHERE p.company_id = :viewerCompany AND p.partner_id = l.company_id) AS is_partner,
  EXISTS (SELECT 1 FROM blocks b WHERE b.company_id = :viewerCompany AND b.blocked_id = l.company_id) AS is_blocked
FROM listings l
JOIN users u ON u.id = l.user_id
JOIN company_stats cs ON cs.id = l.company_id
LEFT JOIN marks m ON m.listing_id = l.id AND m.user_id = :viewer`;

// ---------- быстрый поиск ----------
// Репутация компаний для фильтров поиска считается одним запросом и держится 30 секунд:
// иначе на каждое из тысяч объявлений заново пересчитываются рейтинг, отзывы и чёрный список.
// На большой базе пересборка списков в памяти стоит десятки миллисекунд, а изменения идут каждую секунду — без предела сервер
// только ими и занят. Поэтому чем дороже пересборка, тем реже она делается: не чаще чем раз в 20 её длительностей
// и не реже раза в 3 секунды. На маленькой базе (пересборка быстрее 5 мс) всё обновляется сразу, как раньше.
const rest = (cost) => (cost < 5 ? 0 : Math.min(3000, cost * 20));
const stale = (c, ttl) => Date.now() - c.at > ttl || (c.ver !== dataVersion() && Date.now() - c.at >= rest(c.cost || 0));
const timed = (fn) => { const t = performance.now(); const value = fn(); return [value, performance.now() - t]; };

let companyCache = { at: 0, ver: -1, map: null };
export function companyMap() {
  if (!companyCache.map || stale(companyCache, 30_000)) {
    const ver = dataVersion();
    const [map, cost] = timed(() => new Map(q('SELECT * FROM company_stats').map((r) => [r.id, companyOut(r)])));
    companyCache = { at: Date.now(), ver, map, cost };
  }
  return companyCache.map;
}
export function companyById(id) {
  const c = companyOut(q1('SELECT * FROM company_stats WHERE id = ?', id));
  companyCache.map?.set(id, c);
  return c;
}
/** Сбросить кэш репутации: после проверки, блокировки компании, нового отзыва. Список объявлений тоже перечитается сразу. */
export const resetCompanyCache = () => { companyCache.map = null; pool.at = 0; };

/**
 * Активные объявления в памяти — для поиска и подбора. Перечитываются из базы, только когда изменились объявления,
 * рейсы или компании (dataVersion), и не реже раза в минуту (истекают даты). Здесь лишь поля для фильтров и сортировки;
 * полные карточки (отклики, рейсы, отметки) загружаются только для показываемой страницы — hydrate().
 */
// Тестовые компании проверяющих (server/review.js): их объявления видят только они сами, настоящим людям они не показываются нигде.
// И наоборот: проверяющий видит только тестовые компании и объявления. Вход в его аккаунт есть у посторонних людей
// (проверяющие магазинов, тестировщики), поэтому до настоящих людей, их телефонов и объявлений он не дотягивается.
// Компания тестовая, если тестовый у неё владелец: человек, перешедший в чужую компанию, её тестовой не делает.
export const REVIEW_CO = (col) => `EXISTS (SELECT 1 FROM users ru WHERE ru.company_id = ${col} AND ru.is_review = 1 AND ru.company_role = 'owner')`;
export const isReviewCompany = (companyId) => !!q1(`SELECT 1 WHERE ${REVIEW_CO('?')}`, companyId);
/** Тестовая компания проверяющего или образец «Пример» (server/samples.js): в счётчики, цены и витрину для гостей не идёт. */
export const HIDDEN_CO = (col) => `(${REVIEW_CO(col)} OR EXISTS (SELECT 1 FROM companies sc WHERE sc.id = ${col} AND sc.is_sample = 1))`;
export const isSampleCompany = (companyId) => !!q1('SELECT 1 FROM companies WHERE id = ? AND is_sample = 1', companyId);
/** Образцу нельзя откликнуться, написать или заказать услугу: за ним нет человека. */
export function noSample(companyId) {
  if (isSampleCompany(companyId)) throw bad('sample', 'Это пример объявления, на него нельзя откликнуться', 409);
}
/** Может ли пользователь видеть эту компанию и её объявления: настоящие видят настоящих, тестовые — тестовых. Модератору видно всё. */
export const seesCompany = (viewer, companyId) => !!viewer.is_admin || isReviewCompany(companyId) === isReviewCompany(viewer.company_id);
/** Условие SQL для списков: компания из колонки `col` с той же стороны, что и зритель; параметр — sideOf(viewer). */
export const SAME_SIDE = (col, param = ':rv') => `(${REVIEW_CO(col)}) = ${param}`;
export const sideOf = (viewer) => (isReviewCompany(viewer.company_id) ? 1 : 0);
/**
 * Объявления для гостя (экран входа, ссылка из мессенджера, предпросмотр ссылки): только то, что и так видно в поиске,
 * без контактов, адресов, описания и названия компании. С номером — одно объявление, если оно сейчас открыто.
 */
/** Объявление логиста «ищу машину на рейс» несёт его ставку перевозчику: заказчику этого рейса его не показываем —
 *  иначе он видит наценку рядом со своей ценой. Выражение даёт компанию заказчика (или NULL). */
export const HIDE_FROM = (a) => `(SELECT pt.customer_company FROM trips pt WHERE pt.id = ${a}.parent_trip_id)`;
/** Скрыто ли объявление от этой компании (см. HIDE_FROM). */
export const hiddenFrom = (listingId, companyId) => !!q1(`SELECT 1 FROM listings l WHERE l.id = ? AND ${HIDE_FROM('l')} = ?`, listingId, companyId);
export function publicListings(id = null) {
  return q(
    `SELECT l.id, l.kind, l.points, l.body_type, l.cargo_type, l.weight, l.volume, l.date_from, l.date_to, l.rate, l.currency, l.distance_km
     FROM listings l JOIN companies c ON c.id = l.company_id
     WHERE ${id === null ? '' : 'l.id = :id AND '}l.status = 'active' AND l.date_to >= :today AND c.banned = 0
       AND ${BOOKED('l')} < l.trucks AND NOT ${HIDDEN_CO('c.id')} AND l.parent_trip_id IS NULL
     ORDER BY l.id DESC LIMIT 12`,
    // одно объявление ищется по номеру, а не перебором всех активных
    id === null ? { today: today() } : { today: today(), id: Number.isInteger(id) ? id : -1 },
  ).map((r) => ({
    id: r.id, kind: r.kind, points: j(r.points, []).filter((p) => cityById.has(p)), bodyType: r.body_type, cargoType: r.cargo_type, weight: r.weight, volume: r.volume,
    dateFrom: r.date_from, dateTo: r.date_to, rate: r.rate, currency: r.currency, distanceKm: r.distance_km,
  }));
}

/** То же для готовых списков: функция «компания с той же стороны, что и зритель» (ответ на компанию запоминается). */
export function sameSide(viewer) {
  if (viewer.is_admin) return () => true;
  const mine = isReviewCompany(viewer.company_id);
  const seen = new Map();
  return (companyId) => {
    if (!seen.has(companyId)) seen.set(companyId, isReviewCompany(companyId) === mine);
    return seen.get(companyId);
  };
}

let pool = { ver: -1, at: 0, rows: [] };
function activePool() {
  if (stale(pool, 60_000)) {
    const ver = dataVersion();
    const t0 = performance.now();
    const rows = q(
      `SELECT l.id, l.kind, l.points, l.body_type, l.cargo_type, l.weight, l.volume, l.loading, l.date_from, l.date_to, l.pay_terms, l.adr_class, l.flags,
         l.rate, l.currency, l.distance_km, l.created_at, l.boosted_until, l.company_id, l.trucks, l.vehicle_kind, l.licenses, ${BOOKED('l')} AS booked, ${REVIEW_CO('l.company_id')} AS review, c.is_sample AS sample,
         ${HIDE_FROM('l')} AS hide_from
       FROM listings l JOIN companies c ON c.id = l.company_id
       WHERE l.status = 'active' AND c.banned = 0 AND l.date_to >= ? ORDER BY l.id DESC`,
      today(),
    );
    pool = {
      ver, at: Date.now(),
      rows: rows.filter((r) => r.booked < r.trucks).map((r) => {
        const points = j(r.points, []);
        const international = new Set(points.map((id) => cityById.get(id)?.country)).size > 1;
        return {
          id: r.id, kind: r.kind, points, bodyType: r.body_type, cargoType: r.cargo_type, weight: r.weight, volume: r.volume, loading: j(r.loading, []),
          dateFrom: r.date_from, dateTo: r.date_to, payTerms: j(r.pay_terms, []), adrClass: r.adr_class, flags: customsOnlyIntl(j(r.flags, []), international), rate: r.rate, currency: r.currency,
          distanceKm: r.distance_km, createdAt: r.created_at, boostedUntil: r.boosted_until, companyId: r.company_id,
          vehicleKind: r.vehicle_kind, licenses: j(r.licenses, []), review: !!r.review, sample: !!r.sample, hideFrom: r.hide_from,
          international,
        };
      }),
    };
    pool.cost = performance.now() - t0;
  }
  return pool.rows;
}
/** Объявления вида kind, которые видит пользователь: без скрытых им объявлений и компаний из его личного чёрного списка. */
export function lightListings(viewer, kind, { exceptCompany = null, samples = true } = {}) {
  const companies = companyMap();
  const hidden = new Set(q('SELECT listing_id FROM marks WHERE user_id = ? AND hidden = 1', viewer.id).map((r) => r.listing_id));
  const blocked = new Set(q('SELECT blocked_id FROM blocks WHERE company_id = ?', viewer.company_id).map((r) => r.blocked_id));
  const partners = new Set(q('SELECT partner_id FROM partners WHERE company_id = ?', viewer.company_id).map((r) => r.partner_id));
  const t = today();
  const at = now();
  const reviewer = isReviewCompany(viewer.company_id);
  const out = [];
  for (const r of activePool()) {
    if (r.kind !== kind || r.review !== reviewer || r.dateTo < t || hidden.has(r.id) || blocked.has(r.companyId) || r.companyId === exceptCompany || (!samples && r.sample)
      || r.hideFrom === viewer.company_id) continue;
    out.push({ ...r, boosted: !!r.boostedUntil && r.boostedUntil > at, partner: partners.has(r.companyId), company: companies.get(r.companyId) || companyById(r.companyId) });
  }
  return out;
}
/** Полные карточки для отобранных лёгких объявлений — в том же порядке, с найденными при отборе полями. */
export function hydrate(viewer, light) {
  if (!light.length) return [];
  const full = new Map(listings(viewer, `l.id IN (SELECT value FROM json_each(:ids)) AND l.status = 'active' AND cs.banned = 0`, { ids: JSON.stringify(light.map((l) => l.id)) }, '').map((l) => [l.id, l]));
  return light.filter((l) => full.has(l.id)).map((l) => ({ ...full.get(l.id), ...(l.detourKm !== undefined && { detourKm: l.detourKm }), ...(l.match && { match: l.match }) }));
}

/** Объявления по условию where (именованные параметры), уже в виде JSON для клиента. */
/** `opts.contact` — отдать телефон автора и точные адреса: только для открытой карточки (в списках их нет, см. server/contacts.js). */
export function listings(viewer, where, params = {}, tail = 'ORDER BY l.id DESC', opts = {}) {
  return q(`${LISTING_SQL} WHERE ${where} ${tail}`, { viewer: viewer.id, viewerCompany: viewer.company_id, ...params }).map((r) => listingOut(r, viewer, opts));
}
export function listingOut(r, viewer, opts = {}) {
  const points = j(r.points, []);
  const countries = new Set(points.map((id) => cityById.get(id)?.country));
  const [respId, respStatus] = (r.my_response || '').split(':');
  const mine = r.company_id === viewer.company_id;
  // контакты — автору и в открытой карточке; компании, которую автор скрыл, не отдаются вовсе
  const contact = mine || (!!opts.contact && !r.is_blocked);
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    points,
    fromId: r.from_id,
    toId: r.to_id,
    brand: r.brand,
    bodyType: r.body_type,
    cargoType: r.cargo_type,
    weight: r.weight,
    volume: r.volume,
    loading: j(r.loading, []),
    dateFrom: r.date_from,
    dateTo: r.date_to,
    payTerms: j(r.pay_terms, []),
    adrClass: r.adr_class,
    flags: customsOnlyIntl(j(r.flags, []), countries.size > 1),
    views: r.views,
    partner: !!r.is_partner,
    blocked: !!r.is_blocked,
    rate: r.rate,
    currency: r.currency,
    description: r.description,
    distanceKm: r.distance_km,
    countries: [...countries],
    international: countries.size > 1,
    boosted: !!r.boosted_until && r.boosted_until > now(),
    boostedUntil: r.boosted_until && r.boosted_until > now() ? r.boosted_until : null,
    createdAt: r.created_at,
    tripId: r.trip_id || null,
    trucks: r.trucks,
    booked: r.booked,
    // по объявлению уже был рейс: вернуть его в активные нельзя, только «Разместить снова»
    hadTrip: !!r.had_trip,
    // все машины найдены — отклики больше не принимаются
    full: r.booked >= r.trucks,
    loadAddress: contact ? r.load_address : '',
    unloadAddress: contact ? r.unload_address : '',
    loadTime: r.load_time,
    // контакты на погрузке и выгрузке — только автору (для правки); исполнителю они приходят в рейсе
    ...(mine ? { loadContact: r.load_contact || '', loadPhone: r.load_phone || '', unloadContact: r.unload_contact || '', unloadPhone: r.unload_phone || '' } : {}),
    vehicleKind: r.vehicle_kind || null,
    licenses: j(r.licenses, []),
    aiFilled: !!r.ai_filled,
    company: companyOut(r, 'c_'),
    // владелец может скрыть телефон в настройках — тогда связь только через отклик и чат
    // hasPhone — телефон есть и не скрыт: списки показывают это без самого номера
    user: { id: r.user_id, name: r.user_name, phone: contact && (mine || r.user_show_phone) ? r.user_phone : null, hasPhone: mine || !!r.user_show_phone },
    mine,
    mark: { marked: !!r.m_marked, note: r.m_note || '', hidden: !!r.m_hidden },
    responsesCount: r.responses_count,
    myResponse: respId ? { id: Number(respId), status: respStatus } : null,
  };
}

// ---------- профиль ----------
// на отзыв даётся трое суток после рейса: сразу работу не блокируем
export const REVIEW_GRACE_HOURS = 72;
export function pendingReviews(user) {
  return q(
    `SELECT t.id AS tripId, c.name AS companyName, t.finished_at AS finishedAt, l.points FROM trips t
     JOIN companies c ON c.id = CASE WHEN t.customer_company = :c THEN t.carrier_company ELSE t.customer_company END
     LEFT JOIN listings l ON l.id = t.listing_id
     WHERE t.status = 'completed' AND (t.customer_company = :c OR t.carrier_company = :c)
       AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.trip_id = t.id AND r.author_company = :c)`,
    { c: user.company_id },
  ).map((r) => ({ ...r, points: j(r.points, []) })); // маршрут — чтобы в окне отзыва было видно, о каком рейсе речь
}
export function requireNoPendingReviews(user) {
  if (user.company_role === 'driver') return;
  const limit = new Date(Date.now() - REVIEW_GRACE_HOURS * 3600_000).toISOString();
  if (pendingReviews(user).some((r) => r.finishedAt < limit)) throw bad('review_required', 'Сначала оставьте отзыв о завершённом рейсе', 409);
}
export function meOut(user) {
  const c = q1('SELECT cs.*, c.balance, c.plan_until, c.verify_note, c.verify_at, c.verify_method, c.verify_signer, c.ban_reason FROM company_stats cs JOIN companies c ON c.id = cs.id WHERE cs.id = ?', user.company_id);
  return {
    user: {
      id: user.id,
      name: user.name,
      phone: user.phone,
      email: user.email,
      role: user.role,
      isAdmin: !!user.is_admin,
      companyRole: user.company_role,
      settings: j(user.settings, {}),
    },
    company: { ...companyOut(c), bin: c.bin, binValid: isValidBin(c.bin), about: c.about, cityId: c.city_id, balance: user.company_role === 'driver' ? 0 : c.balance, verifyNote: c.verify_note, verifyAt: c.verify_at || null, verifyMethod: c.verify_method || '', verifySigner: c.verify_method === 'ecp' ? c.verify_signer : '', banReason: c.ban_reason, planUntil: c.pro ? c.plan_until : null },
    counters: {
      notifications: q1('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', user.id).n,
      unread: user.company_role === 'driver' ? 0 : q1(
        `SELECT COUNT(*) AS n FROM messages m JOIN chats c ON c.id = m.chat_id JOIN users s ON s.id = m.sender_id
         WHERE m.is_read = 0 AND s.company_id != :c AND (c.owner_company = :c OR c.peer_company = :c)
           AND ${SAME_SIDE('s.company_id')}`, // переписка с тестовыми аккаунтами скрыта в списке чатов — и в счётчике её нет
        { c: user.company_id, rv: sideOf(user) },
      ).n,
      responses: user.company_role === 'driver' ? 0 : q1(
        `SELECT COUNT(*) AS n FROM responses r JOIN listings l ON l.id = r.listing_id WHERE l.company_id = ? AND r.status = 'sent'`,
        user.company_id,
      ).n,
      // водителю из команды — только рейсы, на которые его назначили
      trips: user.company_role === 'driver'
        ? q1(`SELECT COUNT(*) AS n FROM trips WHERE status = 'active' AND driver_user = ?`, user.id).n
        : q1(`SELECT COUNT(*) AS n FROM trips WHERE status = 'active' AND (customer_company = :c OR carrier_company = :c)`, { c: user.company_id }).n
          // и таможенные оформления, которые ждут этой компании: брокер не отметил, заказчик не подтвердил
          + q1(`SELECT (SELECT COUNT(*) FROM broker_jobs WHERE broker_company = :c AND status = 'active')
              + (SELECT COUNT(*) FROM broker_jobs WHERE customer_company = :c AND status = 'done') AS n`, { c: user.company_id }).n,
    },
    // отзыв о партнёре оставляет тот, кто ведёт сделки, — водителя из команды не блокируем
    pendingReviews: user.company_role === 'driver' ? [] : pendingReviews(user),
  };
}
