// Ядро клиента: API, типы, язык, справочники, форматирование, контекст приложения.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { analyticsDevice } from './analytics';

// ---------- типы ----------
export interface City { id: string; ru: string; kz: string; en: string; zh: string; country: string; lat: number; lon: number; region: string }
export interface Company {
  id: number; name: string; form: string; kind: string; verified: string; rating: number | null;
  reviews: number; trips: number; blacklisted: number; pro?: boolean; banned?: boolean; indicator: 'green' | 'red' | 'gray'; why?: string | null;
  /** образец с пометкой «Пример»: за ним нет человека, откликнуться нельзя */
  sample?: boolean;
}
export interface Listing {
  id: number; kind: Kind; status: 'active' | 'closed' | 'archived' | 'removed'; points: string[]; fromId: string; toId: string;
  brand: string; bodyType: string | null; cargoType: string | null; weight: number | null; volume: number | null; loading: string[];
  dateFrom: string; dateTo: string; payTerms: string[]; rate: number | null; currency: string; description: string; distanceKm: number;
  international: boolean; boosted: boolean; boostedUntil?: string | null; createdAt: string; tripId: number | null; company: Company;
  user: { id: number; name: string; phone: string | null; hasPhone?: boolean }; contactLimit?: boolean; mine: boolean; mark: { marked: boolean; note: string; hidden: boolean };
  adrClass: number | null; flags: string[]; views: number; partner: boolean; blocked: boolean; countries: string[];
  responsesCount: number; hadTrip?: boolean; myResponse: { id: number; status: string } | null; match?: { score: number; detourKm: number }; detourKm?: number;
  trucks: number; booked: number; full: boolean; loadAddress: string; unloadAddress: string; loadTime: string; vehicleKind: string | null; licenses: string[];
  loadContact?: string; loadPhone?: string; unloadContact?: string; unloadPhone?: string;
  aiFilled?: boolean; // заполнено помощником ИИ, автор проверил
}
/** Рейс по объявлению — в карточке объявления (у груза на несколько машин их несколько). */
export interface ListingTrip {
  id: number; status: string; stage: string; plate: string; vehicleBrand: string; driverName: string; confirmed: boolean; carrierName: string; customerName: string;
}
export interface Me {
  user: { id: number; name: string; phone: string; email: string; role: string; isAdmin: boolean; companyRole: string; settings: Record<string, any> };
  company: Company & { bin: string | null; binValid: boolean; about: string; cityId: string | null; balance: number; planUntil: string | null; verifyNote: string; verifyAt?: string | null; verifyMethod?: string; verifySigner?: string; banned?: boolean; banReason?: string };
  counters: { notifications: number; unread: number; responses: number; trips: number };
  pendingReviews: { tripId: number; companyName: string; finishedAt: string; points?: string[] }[];
}
/** Вид объявления: груз, транспорт или заявка на перегон машины своим ходом. */
export type Kind = 'cargo' | 'truck' | 'relocation';

export interface Meta {
  demo: boolean; cities: City[]; roles: string[]; body: string[]; cargo: string[]; loading: string[]; pay: string[]; currencies: string[];
  stages: string[]; docKinds: string[]; boostPrice: number; flags: string[]; places: number; relocVehicles: string[]; licenses: string[];
  login?: { sms: boolean; telegram: string; whatsapp?: boolean }; amplitude?: string; amplitudeEnv?: string; support: { phone: string; telegram: string; hours: string }; tiles: { url: string; attribution: string }; limits: { activeFree: number; activePro: number; boostsPro: number };
  ai?: boolean; // помощник ИИ подключён (server/ai.js)
  voice?: boolean; // кнопка «Сказать» (Yandex SpeechKit)
  ecp?: boolean; // проверка компании подписью ЭЦП через NCALayer
  apps?: { ios: string; android: string }; // приложение в магазинах (пустая ссылка — магазина пока нет)
  chat?: boolean; // помощник-чат (server/assistant.js)
  aiConsentFrom?: string; // согласие на ИИ раньше этой отметки спрашивается снова
  plan: { price: number; days: number; free: { seats: number; alerts: number }; pro: { seats: number; alerts: number } }; stats: { cargo: number; truck: number; relocation: number; companies: number; trips: number; shippers: number };
}
export interface Trip {
  id: number; status: 'active' | 'completed' | 'cancelled' | 'failed'; kind?: Kind; stage: string; signalLost?: boolean; failReason?: string; driverToken?: string; autoCompleteAt?: string | null; shareGps: boolean;
  /** рейс без GPS: перевозчик предложил ('asked') или заказчик согласился ('agreed') */
  noGps?: 'asked' | 'agreed' | null; points: string[]; listingId: number;
  /** растаможку взял перевозчик вместе с перевозкой (отклик «под ключ») */
  turnkeyJob?: { id: number; status: 'active' | 'done' | 'completed' } | null;
  /** можно ли предложить рейс без GPS (не перегон и не связка с рейсом другого заказчика) */
  canNoGps?: boolean;
  cargoType: string | null; bodyType: string | null; weight: number | null; volume: number | null; distanceKm: number; price?: number | null; currency: string;
  createdAt: string; finishedAt: string | null; carrier: { companyId: number; name: string; userName: string; phone?: string; form?: string; bin?: string | null };
  customer: { companyId: number; name: string; userName?: string; phone?: string; form?: string; bin?: string | null };
  dateFrom?: string; dateTo?: string; description?: string; loading?: string[]; payTerms?: string[]; brand?: string;
  position: { lat: number; lon: number; speed: number | null; at: string } | null; remainingKm: number | null; etaHours: number | null;
  myRole?: 'customer' | 'carrier'; trackToken?: string; reviewed?: boolean; canReview?: boolean; chatId?: number | null;
  confirmed: boolean; vehicle: { brand: string; plate: string; trailerPlate: string; bodyType: string | null };
  driver?: { userId: number | null; name: string; phone: string; rating?: { rating: number | null; reviews: number } | null }; canRateDriver?: boolean; driverReviewed?: boolean; contacts?: { load: { name: string; phone: string }; unload: { name: string; phone: string } }; loadAddress?: string; unloadAddress?: string; loadTime?: string;
  files?: TripFile[];
  /** машину на рейс ищут на площадке (server/routes/deals.js, truckSearchOut) */
  truckSearch?: { listingId: number | null; tripId: number | null; tripActive: boolean; canStart: boolean }; forTripId?: number;
  adrClass?: number | null; flags?: string[];
  events?: { stage: string; at: string }[]; track?: [number, number][]; reviews?: { rating: number; text: string; author: string; createdAt: string }[];
}

/** Файл рейса или чата: фото груза, ТТН, CMR и т. п. */
export interface TripFile {
  id: number; kind: string; filename: string; mime: string; size: number; note: string; createdAt: string; author: string; byDriverLink: boolean; companyId: number | null;
}

// ---------- API ----------
export class ApiError extends Error {
  field?: string;
  need?: number;
  /** Текст сервера как есть, по-русски: по нему код узнаёт, о чём ошибка; человеку показывают `message` — перевод. */
  raw?: string;
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}
// Названия полей и правила проверки — чтобы ошибку сервера показать на языке пользователя.
export const FIELD_L: Record<string, string> = {
  name: 'Имя', email: 'Почта', companyName: 'Название компании', phone: 'Телефон', code: 'Код', bin: 'БИН', about: 'О компании', weight: 'Вес', volume: 'Объём',
  rate: 'Ставка', price: 'Цена', description: 'Описание', text: 'Текст', message: 'Сообщение', title: 'Заголовок', body: 'Текст', brand: 'Марка', plate: 'Госномер',
  points: 'Маршрут', dateFrom: 'Дата начала', dateTo: 'Дата окончания', reason: 'Причина', review: 'Отзыв', note: 'Комментарий', salary: 'Зарплата', position: 'Должность',
  reply: 'Ответ', vehicle: 'Машина', experience: 'Стаж', rating: 'Оценка', cityId: 'Город', role: 'Роль', kind: 'Тип',
  companyForm: 'Форма компании', trucks: 'Число машин', currency: 'Валюта', licenses: 'Права',
};
export const RULE_L: Record<string, string> = {
  required: 'обязательное поле', min_len: 'не короче {n} симв.', max_len: 'не длиннее {n} симв.', min: 'не меньше {n}', max: 'не больше {n}',
  email: 'проверьте адрес почты', invalid: 'недопустимое значение', gt: 'больше {n}',
};
export async function api<T = any>(url: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    // X-Ovi-Client и номер устройства Amplitude — чтобы серверные события (вход, объявления) легли в историю этого человека
    const headers: Record<string, string> = { 'X-Ovi-Client': 'web' };
    const device = analyticsDevice();
    if (device) headers['X-Amp-Device'] = device;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    res = await fetch('/api' + url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    // браузер не достучался до сервера: понятный текст вместо «Failed to fetch»
    throw new ApiError(0, 'offline', t('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз'));
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const known = data?.rule && FIELD_L[data.field] && RULE_L[data.rule];
    const e = new ApiError(res.status, data?.error || 'error', data?.tpl ? t(data.tpl, data.vars) : known ? `${t(FIELD_L[data.field])}: ${t(RULE_L[data.rule], { n: data.n })}` : data?.message ? t(data.message) : t('Ошибка {n}', { n: res.status }));
    e.field = data?.field;
    e.raw = data?.message;
    e.need = data?.need;
    throw e;
  }
  return data as T;
}

/** Загрузка данных с перезапросом: const { data, reload } = useLoad(() => api('/x'), [deps]). */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  // сервер ответил «нет такого» или «нельзя» — в отличие от пропавшей связи, повторять незачем
  const [gone, setGone] = useState(false);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  // на экране данные именно для нынешних параметров (а не оставшиеся от прежних)
  const shown = useRef(false);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const d = await fnRef.current();
      if (n === seq.current) {
        setData(d);
        setError(null);
        setGone(false);
        shown.current = true;
      }
    } catch (e: any) {
      // связь пропала, а данные на экране уже есть — оставляем их: чат или рейс не подменяется сообщением об ошибке
      if (n === seq.current && !(shown.current && (e?.code === 'offline' || e?.status === 429 || e?.status >= 500))) {
        setError(e.message);
        setGone([400, 403, 404, 410].includes(e?.status));
      }
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    setLoading(true);
    shown.current = false;
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  // связь пропадала — события за это время потеряны, поэтому всё показанное перечитывается
  useEffect(() => {
    resyncers.add(reload);
    return () => { resyncers.delete(reload); };
  }, [reload]);
  return { data, error, gone, loading, reload, setData };
}

// ---------- события сервера (SSE) ----------
type Handler = (data: any) => void;
const handlers = new Map<string, Set<Handler>>();
let source: EventSource | null = null;
// Поток событий оборвался и восстановился (или вернулся интернет): события за это время сервер не досылает,
// поэтому всё загруженное на экране перечитывается — иначе пропущенные отклики и сообщения не видны до смены страницы.
const resyncers = new Set<() => void>();
let lastResync = 0;
let resyncLater: ReturnType<typeof setTimeout> | null = null;
/** Не чаще раза в три секунды; вызов, пришедший раньше, не теряется, а откладывается (браузер сообщает «связь есть» раньше, чем она заработала). */
export function resyncAll() {
  const wait = 3000 - (Date.now() - lastResync);
  if (wait > 0) {
    resyncLater ??= setTimeout(() => { resyncLater = null; resyncAll(); }, wait);
    return;
  }
  lastResync = Date.now();
  resyncers.forEach((f) => f());
  handlers.get('resync')?.forEach((h) => h({}));
}
if (typeof window !== 'undefined') window.addEventListener('online', resyncAll);
let eventsOn = false;
let eventsRetry: ReturnType<typeof setTimeout> | null = null;
let eventsWait = 0;
// поток закрыт сервером, потому что вкладок больше пяти: эта вкладка ждёт, пока к ней вернутся
let parked = false;
// сколько раз подряд поток забирали у этой вкладки: окон на экране больше пяти — перестаём отбирать его друг у друга
let bumps = 0;
let bumpedAt = 0;
if (typeof document !== 'undefined') {
  const back = () => {
    if (document.visibilityState === 'visible' && eventsOn && parked) connectEvents(true, true);
  };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
}
export function connectEvents(on: boolean, missed = false) {
  source?.close();
  source = null;
  if (eventsRetry) clearTimeout(eventsRetry);
  eventsRetry = null;
  eventsOn = on;
  parked = false;
  if (!on) return;
  const es = new EventSource('/api/events');
  source = es;
  let dropped = missed;
  es.onerror = () => {
    dropped = true;
    // сервер ответил ошибкой (перезапуск, обновление) — браузер больше не пробует сам; пробуем мы, всё реже
    if (es.readyState === EventSource.CLOSED && source === es) {
      eventsWait = Math.min(eventsWait ? eventsWait * 2 : 3000, 60_000);
      eventsRetry = setTimeout(() => connectEvents(true, true), eventsWait);
    }
  };
  es.onopen = () => {
    eventsWait = 0;
    if (dropped) resyncAll();
    dropped = false;
  };
  es.addEventListener('replaced', () => {
    if (source !== es) return;
    es.close();
    if (Date.now() - bumpedAt > 60_000) bumps = 0;
    bumpedAt = Date.now();
    bumps++;
    // вкладка на экране — возвращаем поток себе (в фоне останется другая); в фоне — ждём, пока к вкладке вернутся
    if (document.visibilityState === 'visible' && bumps <= 2) eventsRetry = setTimeout(() => connectEvents(true, true), 1000 + Math.random() * 2000);
    else parked = true;
  });
  // logout — вход закрыли (с этого или с другого устройства): страница перечитывает /me и показывает экран входа
  for (const type of ['message', 'read', 'response', 'trip', 'position', 'notify', 'logout']) {
    es.addEventListener(type, (e) => {
      const data = JSON.parse((e as MessageEvent).data || '{}');
      handlers.get(type)?.forEach((h) => h(data));
    });
  }
}
export function useEvent(types: string, handler: Handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const h: Handler = (d) => ref.current(d);
    const list = types.split(' ');
    for (const type of list) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type)!.add(h);
    }
    return () => list.forEach((type) => handlers.get(type)?.delete(h));
  }, [types]);
}

// ---------- язык ----------
export type Lang = 'ru' | 'kz' | 'en' | 'zh';
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const stored = read('lang');
// язык не выбирали — берём язык браузера (казахский, английский, китайский), иначе русский
const browserLang = (): Lang => {
  for (const l of (typeof navigator !== 'undefined' && navigator.languages) || []) {
    const c = l.toLowerCase().slice(0, 2);
    if (c === 'kk') return 'kz';
    if (c === 'en' || c === 'zh' || c === 'ru') return c;
  }
  return 'ru';
};
let lang: Lang = stored === 'kz' || stored === 'en' || stored === 'zh' || stored === 'ru' ? stored : browserLang();
export const getLang = () => lang;
// Словари подгружаются по выбранному языку: все три вместе — треть веса сайта, а человеку нужен один.
const DICT: Partial<Record<Lang, Record<string, string>>> = {};
const LOADERS: Record<Exclude<Lang, 'ru'>, () => Promise<Record<string, string>>> = {
  kz: () => import('./kz').then((m) => m.KZ),
  en: () => import('./en').then((m) => m.EN),
  zh: () => import('./zh').then((m) => m.ZH),
};
/** Загрузить словарь языка (русский — исходный, ему словарь не нужен). До загрузки `t` отдаёт русский текст. */
export async function loadLang(l: Lang) {
  if (l !== 'ru' && !DICT[l]) DICT[l] = await LOADERS[l]();
  applyTitle();
}
/** Название вкладки на языке интерфейса. Заголовок карточки объявления (его подставляет сервер) не трогаем. */
const TITLE = 'Ovi — грузы и транспорт';
function applyTitle() {
  const known = [TITLE, ...Object.values(DICT).map((d) => d?.[TITLE])];
  if (known.includes(document.title)) document.title = t('Ovi — грузы и транспорт');
}
export function storeLang(l: Lang) {
  lang = l;
  try {
    localStorage.setItem('lang', l);
  } catch {
    /* хранилище недоступно — язык действует до перезагрузки */
  }
  document.documentElement.lang = l === 'kz' ? 'kk' : l === 'zh' ? 'zh-CN' : l;
  applyTitle();
}
/** Перевод: ключ — русская строка; для казахского берётся словарь, иначе остаётся русский текст. */
export function t(s: string, vars?: Record<string, string | number>): string {
  let out = DICT[lang]?.[s] ?? s;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
  return out;
}

// ---------- справочники ----------
export const BODY_L: Record<string, string> = {
  tent: 'Тент', ref: 'Рефрижератор', isotherm: 'Изотерм', board: 'Бортовой', container: 'Контейнеровоз', tank: 'Цистерна',
  tipper: 'Самосвал', trawl: 'Трал', carrier: 'Автовоз', grain: 'Зерновоз', van: 'Фургон',
  jumbo: 'Джамбо', mega: 'Мега', coupling: 'Сцепка', allmetal: 'Цельнометаллический', platform: 'Площадка без бортов', open: 'Открытый',
  timber: 'Лесовоз', cattle: 'Скотовоз', cement: 'Цементовоз', gas: 'Газовоз', bitumen: 'Битумовоз', foodtank: 'Пищевая цистерна',
  chemtank: 'Химическая цистерна', crane: 'Манипулятор', tow: 'Эвакуатор', concrete: 'Бетоносмеситель', pickup: 'Пикап',
  minibus: 'Микроавтобус', bus: 'Автобус', tractor: 'Тягач',
};
export const FLAG_L: Record<string, string> = { tir: 'TIR', cmr: 'CMR', ekmt: 'ЕКМТ', t1: 'T1', customs: 'Нужен таможенный брокер' };
export const COUNTRY_L: Record<string, string> = {
  KZ: 'Казахстан', RU: 'Россия', UZ: 'Узбекистан', KG: 'Кыргызстан', CN: 'Китай', TJ: 'Таджикистан', TM: 'Туркменистан', BY: 'Беларусь',
  AZ: 'Азербайджан', GE: 'Грузия', AM: 'Армения', TR: 'Турция', MN: 'Монголия', IR: 'Иран', PL: 'Польша', DE: 'Германия', LT: 'Литва',
  LV: 'Латвия', UA: 'Украина', AF: 'Афганистан',
};
export const CARGO_L: Record<string, string> = {
  food: 'Продукты питания', frozen: 'Замороженные продукты', chilled: 'Охлаждённые продукты', fruit: 'Овощи и фрукты', drinks: 'Напитки и вода', alcohol: 'Алкоголь', sugar: 'Сахар, мука, крупы',
  agro: 'Зерно и сельхозпродукция', feed: 'Корма и комбикорм', fertilizer: 'Удобрения', hay: 'Сено и солома', cotton: 'Хлопок', livestock: 'Живые животные',
  building: 'Стройматериалы', cement: 'Цемент и сухие смеси', brick: 'Кирпич и блоки', bulk: 'Песок, щебень, грунт', timber: 'Лес и пиломатериалы', glass: 'Стекло',
  metal: 'Металл', rolled: 'Металлопрокат', pipes: 'Трубы', scrap: 'Металлолом', coal: 'Уголь', ore: 'Руда и концентрат',
  consumer: 'Товары народного потребления', appliances: 'Бытовая техника и электроника', furniture: 'Мебель', textile: 'Одежда, обувь, текстиль', household: 'Бытовая химия и косметика', medicine: 'Медикаменты', paper: 'Бумага и картон', packaging: 'Тара и упаковка', plastic: 'Пластик и полимеры', chemicals: 'Химия (неопасная)',
  equipment: 'Оборудование', machinery: 'Спецтехника и сельхозтехника', cars: 'Автомобили', parts: 'Запчасти и шины', cable: 'Кабель и электротехника',
  groupage: 'Сборный груз', container: 'Контейнер', oversize: 'Негабарит', adr: 'Опасный груз (ADR)', fuel: 'ГСМ и наливные', moving: 'Переезд и личные вещи', other: 'Другое',
  meat: 'Мясо и птица', fish: 'Рыба и морепродукты', dairy: 'Молочная продукция', eggs: 'Яйца', confectionery: 'Кондитерские изделия', canned: 'Консервы', salt: 'Соль', vegoil: 'Растительное масло', seeds: 'Семена', oilseeds: 'Масличные культуры', plants: 'Цветы и растения', precast: 'Ж/б изделия и плиты', drywall: 'Гипсокартон', insulation: 'Утеплитель и минвата', roofing: 'Кровля и профнастил', tiles: 'Плитка и сантехника', windows: 'Окна и двери', boards: 'ДСП, МДФ, фанера', pallets: 'Поддоны', nonferrous: 'Цветной металл', rebar: 'Арматура', wastepaper: 'Макулатура', recycling: 'Отходы и вторсырьё', toys: 'Игрушки', sport: 'Спорттовары', books: 'Книги и печатная продукция', dishes: 'Посуда', marketplace: 'Товары для маркетплейсов', trucks: 'Грузовики и прицепы', motorcycles: 'Мототехника', boats: 'Лодки и катера', solar: 'Солнечные панели', palletized: 'Груз на паллетах', bigbag: 'Груз в биг-бэгах', valuables: 'Ценный груз', humanitarian: 'Гуманитарный груз', parcels: 'Посылки и почта',
};
/** Группы типов груза для выбора в форме и фильтре: длинный список читается по разделам. */
export const CARGO_GROUPS: [string, string[]][] = [
  ['Продукты', ['food', 'frozen', 'chilled', 'fruit', 'drinks', 'alcohol', 'sugar', 'meat', 'fish', 'dairy', 'eggs', 'confectionery', 'canned', 'salt', 'vegoil']],
  ['Сельское хозяйство', ['agro', 'feed', 'fertilizer', 'hay', 'cotton', 'livestock', 'seeds', 'oilseeds', 'plants']],
  ['Стройматериалы и лес', ['building', 'cement', 'brick', 'bulk', 'timber', 'glass', 'precast', 'drywall', 'insulation', 'roofing', 'tiles', 'windows', 'boards', 'pallets']],
  ['Металл и сырьё', ['metal', 'rolled', 'pipes', 'scrap', 'coal', 'ore', 'nonferrous', 'rebar', 'wastepaper', 'recycling']],
  ['Товары', ['consumer', 'appliances', 'furniture', 'textile', 'household', 'medicine', 'paper', 'packaging', 'plastic', 'chemicals', 'toys', 'sport', 'books', 'dishes', 'marketplace']],
  ['Техника', ['equipment', 'machinery', 'cars', 'parts', 'cable', 'trucks', 'motorcycles', 'boats', 'solar']],
  ['Особые грузы', ['groupage', 'container', 'oversize', 'adr', 'fuel', 'moving', 'palletized', 'bigbag', 'valuables', 'humanitarian', 'parcels', 'other']],
];
export const LOADING_L: Record<string, string> = { top: 'Верхняя', rear: 'Задняя', full: 'С полной растентовкой', side: 'Боковая' };
export const PAY_L: Record<string, string> = { prepay: 'С предоплатой', cash: 'Наличными', card: 'На карту', cashless_vat: 'Безнал с НДС', cashless_novat: 'Безнал без НДС' };
export const ROLE_L: Record<string, string> = { customer: 'Заказчик', carrier: 'Перевозчик', logist: 'Логист', broker: 'Брокер', driver: 'Водитель' };
export const ROLE_HINT: Record<string, string> = {
  customer: 'Размещаю грузы и ищу транспорт', carrier: 'Размещаю транспорт и ищу грузы', logist: 'Логист, экспедитор или владелец груза: размещаю грузы и ищу транспорт',
  broker: 'Оформляю таможню и документы', driver: 'Ищу работу или рейсы',
};
/** Участники в разделе «Работа»: кого можно найти по городу (вид компании → заголовок и пояснение). */
export const WORK_ROLES: Record<string, [string, string]> = {
  logist: ['Логисты и экспедиторы', 'Организуют перевозки, дают грузы в своём городе'],
  carrier: ['Перевозчики', 'Компании и ИП со своими машинами'],
  driver: ['Водители', 'Ищут рейсы и работу'],
  broker: ['Таможенные брокеры', 'Оформляют таможню и документы'],
};
/** Помощник ИИ (заполнение, поиск фразой, голос, чат) скрыт по решению владельца (20.12.2026). Вернуть — true. */
const AI_VISIBLE = false;
/** Настройки площадки, какими их видит интерфейс: без ИИ и без роли «Заказчик» в выборе
 *  (груз размещает логист; у кого эта роль уже есть, работают как раньше). */
export const visibleMeta = (m: Meta): Meta => ({
  ...m,
  ...(AI_VISIBLE ? {} : { ai: false, voice: false, chat: false }),
  roles: m.roles.filter((r) => r !== 'customer'),
});
export const STAGE_L: Record<string, string> = {
  planned: 'Рейс назначен', to_loading: 'Еду на погрузку', loading: 'Погрузка', in_transit: 'В пути', unloading: 'Выгрузка', delivered: 'Доставлено',
};
// у перегона свои названия этапов: перегонщик едет к машине, принимает её, ведёт и сдаёт
export const RELOC_STAGE_L: Record<string, string> = {
  planned: 'Перегон назначен', to_loading: 'Еду к машине', loading: 'Приёмка машины', in_transit: 'В пути', unloading: 'Сдача машины', delivered: 'Машина сдана',
};
/** Название этапа рейса с учётом вида: у перегона — свои. */
export const stageLabel = (stage: string, kind?: string) => t((kind === 'relocation' ? RELOC_STAGE_L : STAGE_L)[stage] || stage);
export const KIND_L: Record<string, string> = { cargo: 'Груз', truck: 'Транспорт', relocation: 'Перегон' };
export const RELOC_VEHICLE_L: Record<string, string> = {
  car: 'Легковой автомобиль', truck: 'Грузовик или тягач', special: 'Спецтехника: погрузчик, трактор, экскаватор', bus: 'Автобус или микроавтобус', moto: 'Мотоцикл', other: 'Другое',
};
/** Категории прав: буквы одинаковы на всех языках, кроме удостоверения тракториста-машиниста. */
export const licenseLabel = (x: string) => (x === 'tractor' ? t('Тракторист-машинист') : x);
export const DOC_L: Record<string, string> = {
  id_card: 'Удостоверение личности', selfie: 'Фото с удостоверением в руках', registration: 'Свидетельство о регистрации', license: 'Лицензия', customs_license: 'Свидетельство таможенного представителя', driver_license: 'Водительские права', other: 'Другое',
};
export const CUR: Record<string, string> = { KZT: '₸', USD: '$', RUB: '₽' };
export const FILE_KIND_L: Record<string, string> = {
  photo: 'Фото груза', ttn: 'ТТН', cmr: 'CMR', act: 'Акт выполненных работ', invoice: 'Счёт', waybill: 'Путевой лист', other: 'Другой документ',
};

/**
 * Подготовить файл к отправке: фото с телефона уменьшаются до 2000 px и пересжимаются в JPEG —
 * так они весят в несколько раз меньше и быстрее уходят по мобильному интернету. PDF отправляется как есть.
 */
export async function prepareUpload(f: File): Promise<{ filename: string; mime: string; data: string }> {
  const asBase64 = (blob: Blob) => new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = () => rej(new Error(t('Не удалось прочитать файл')));
    r.readAsDataURL(blob);
  });
  if (f.type.startsWith('image/') && f.type !== 'image/gif') {
    try {
      const img = await createImageBitmap(f);
      const k = Math.min(1, 2000 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * k);
      canvas.height = Math.round(img.height * k);
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
      if (blob && blob.size < f.size) return { filename: f.name.replace(/\.[^.]+$/, '') + '.jpg', mime: 'image/jpeg', data: await asBase64(blob) };
    } catch {
      /* браузер не умеет пересжимать этот формат — отправим как есть */
    }
  }
  if (f.size > 5 * 1024 * 1024) throw new Error(t('Файл больше 5 МБ'));
  return { filename: f.name, mime: f.type, data: await asBase64(f) };
}
export const opts = (keys: string[], labels: Record<string, string>) => keys.map((k) => ({ value: k, label: t(labels[k] || k) }));
/** Типы груза по группам; тип, которого нет в группах (новый с сервера), — в конце «Другое». */
export const cargoGroups = (keys: string[]) => {
  // ищется и по русскому названию: на казахском или английском интерфейсе «мука» тоже находит свой пункт
  const o = (ks: string[]) => opts(ks, CARGO_L).map((x) => ({ ...x, search: CARGO_L[x.value] || x.value }));
  const grouped = CARGO_GROUPS.map(([label, ids]) => ({ label: t(label), options: o(ids.filter((k) => keys.includes(k))) }));
  const known = new Set(CARGO_GROUPS.flatMap(([, ids]) => ids));
  const rest = keys.filter((k) => !known.has(k));
  if (rest.length) grouped[grouped.length - 1].options.push(...o(rest));
  return grouped.filter((x) => x.options.length);
};

/** Какие кузова обычно берут под вид груза — в выборе кузова они стоят первыми. Копия bodyForCargo в приложении (dicts.dart). */
export const BODY_FOR_CARGO: Record<string, string[]> = {
  food: ['tent', 'ref', 'isotherm', 'van'], frozen: ['ref'], chilled: ['ref', 'isotherm'], fruit: ['ref', 'isotherm', 'tent'],
  drinks: ['tent', 'isotherm', 'van'], alcohol: ['tent', 'isotherm', 'van'], sugar: ['tent', 'board', 'foodtank'], meat: ['ref'],
  fish: ['ref'], dairy: ['ref', 'isotherm'], eggs: ['isotherm', 'ref'], confectionery: ['isotherm', 'ref', 'tent'],
  canned: ['tent', 'isotherm'], salt: ['tent', 'tipper'], vegoil: ['foodtank', 'tent'], agro: ['grain', 'tipper', 'tent'],
  feed: ['grain', 'tent', 'tipper'], fertilizer: ['tent', 'tipper', 'grain'], hay: ['board', 'tent', 'platform'], cotton: ['tent', 'mega', 'jumbo'],
  livestock: ['cattle'], seeds: ['tent', 'grain'], oilseeds: ['grain', 'tipper', 'tent'], plants: ['ref', 'isotherm'],
  building: ['board', 'tent', 'platform', 'crane'], cement: ['cement', 'tent'], brick: ['board', 'crane', 'platform'], bulk: ['tipper'],
  timber: ['timber', 'board', 'platform'], glass: ['tent', 'board'], precast: ['board', 'platform', 'trawl', 'crane'], drywall: ['tent', 'board'],
  insulation: ['tent', 'mega', 'jumbo'], roofing: ['board', 'tent'], tiles: ['tent', 'board'], windows: ['tent', 'board', 'van'],
  boards: ['tent', 'board'], pallets: ['tent', 'board', 'mega'], metal: ['board', 'platform', 'tent', 'trawl'], rolled: ['board', 'platform', 'tent'],
  pipes: ['board', 'platform', 'trawl'], scrap: ['tipper', 'open', 'board'], coal: ['tipper', 'open'], ore: ['tipper'],
  nonferrous: ['tent', 'board', 'allmetal'], rebar: ['board', 'platform', 'tent'], wastepaper: ['tent', 'mega', 'open'], recycling: ['open', 'tipper', 'tent'],
  consumer: ['tent', 'van', 'jumbo', 'mega'], appliances: ['tent', 'van', 'allmetal', 'mega'], furniture: ['tent', 'van', 'jumbo', 'mega'], textile: ['tent', 'van', 'jumbo', 'mega'],
  household: ['tent', 'van'], medicine: ['ref', 'isotherm', 'van'], paper: ['tent', 'allmetal'], packaging: ['tent', 'mega', 'jumbo'],
  plastic: ['tent', 'mega'], chemicals: ['tent', 'chemtank'], toys: ['tent', 'van'], sport: ['tent', 'van'],
  books: ['tent', 'van'], dishes: ['tent', 'van'], marketplace: ['tent', 'van', 'mega'], equipment: ['tent', 'board', 'trawl', 'crane'],
  machinery: ['trawl', 'platform'], cars: ['carrier', 'tow'], parts: ['tent', 'van'], cable: ['tent', 'board'],
  trucks: ['trawl', 'platform'], motorcycles: ['van', 'tent'], boats: ['platform', 'trawl'], solar: ['tent', 'mega'],
  groupage: ['tent', 'van'], container: ['container'], oversize: ['trawl', 'platform'], adr: ['tent', 'chemtank', 'tank'],
  fuel: ['tank', 'chemtank'], moving: ['van', 'tent'], palletized: ['tent', 'van', 'isotherm'], bigbag: ['tent', 'board'],
  valuables: ['allmetal', 'van'], humanitarian: ['tent', 'van'], parcels: ['van', 'tent'],
};
/** Типы кузова для выбора с поиском: под выбранный вид груза сначала подходящие, потом остальные; без груза — весь список. */
export const bodyGroups = (keys: string[], cargo?: string | null) => {
  const o = (ks: string[]) => opts(ks, BODY_L).map((x) => ({ ...x, search: BODY_L[x.value] || x.value }));
  const rec = (cargo ? BODY_FOR_CARGO[cargo] || [] : []).filter((k) => keys.includes(k));
  if (!rec.length) return [{ label: '', options: o(keys) }];
  return [
    { label: t('Подходит для груза «{c}»', { c: t(CARGO_L[cargo!] || cargo!) }), options: o(rec) },
    { label: t('Другие типы кузова'), options: o(keys.filter((k) => !rec.includes(k))) },
  ];
};

/** Название места на текущем языке интерфейса. */
export const placeName = (c: City) => (lang === 'kz' ? c.kz : lang === 'en' ? c.en : lang === 'zh' ? c.zh : c.ru);

// ---------- форматирование ----------
// Казахские названия месяцев задаём сами: не во всех браузерах есть данные локали kk-KZ.
const KZ_MONTHS = ['қаң.', 'ақп.', 'нау.', 'сәу.', 'мам.', 'мау.', 'шіл.', 'там.', 'қыр.', 'қаз.', 'қар.', 'жел.'];
// в английском и китайском интерфейсе — «1,450,000» и «1.5», в русском и казахском — «1 450 000» и «1,5»
export const num = (n: number) => new Intl.NumberFormat(lang === 'en' || lang === 'zh' ? 'en-US' : 'ru-RU').format(n);
export const money = (n: number | null, cur = 'KZT') => (n == null ? t('Договорная') : `${num(n)} ${CUR[cur] || cur}`);
export function fmtDate(iso: string) {
  const d = new Date(iso);
  if (lang === 'kz') return `${d.getDate()} ${KZ_MONTHS[d.getMonth()]}`;
  if (lang === 'zh') return `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.toLocaleDateString(lang === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'short' });
}
const KZ_MONTHS_LONG = ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым', 'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'];
const KZ_DAYS = ['Жс', 'Дс', 'Сс', 'Ср', 'Бс', 'Жм', 'Сб'];
// «16 декабря (Ср)»
export function fmtDay(iso: string) {
  const d = new Date(`${iso}T00:00:00`);
  if (lang === 'kz') return `${d.getDate()} ${KZ_MONTHS_LONG[d.getMonth()]} (${KZ_DAYS[d.getDay()]})`;
  if (lang === 'zh') return `${d.getMonth() + 1}月${d.getDate()}日 (${d.toLocaleDateString('zh-CN', { weekday: 'short' })})`;
  const loc = lang === 'en' ? 'en-GB' : 'ru-RU';
  const wd = d.toLocaleDateString(loc, { weekday: 'short' }).replace('.', '');
  return `${d.toLocaleDateString(loc, { day: 'numeric', month: 'long' })} (${wd.charAt(0).toUpperCase()}${wd.slice(1)})`;
}
export const fmtDates = (a: string, b: string) => (a === b ? fmtDate(a) : `${fmtDate(a)} — ${fmtDate(b)}`);
export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
export function fmtWhen(iso: string) {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? fmtTime(iso) : `${fmtDate(iso)}, ${fmtTime(iso)}`;
}
/** Название компании с формой: «ТОО «Ромашка»», а у водителя без компании — просто имя. */
/** Имя для приветствия из ФИО. Обычно пишут «Фамилия Имя Отчество», но бывает и «Имя Фамилия»:
 *  первое слово с окончанием фамилии (-ов, -ева, -ин, -ұлы…) при втором слове пропускаем. */
const SURNAME = /(ов|ев|ёв|ова|ева|ёва|ин|ын|ский|цкий|ская|цкая|енко|ян|улы|ұлы|кызы|қызы)$/i;
export const greetName = (full: string) => {
  const w = full.trim().split(/\s+/).filter(Boolean);
  return w.length >= 2 && SURNAME.test(w[0]) ? w[1] : w[0] || '';
};
export const companyTitle = (c: { form?: string; name: string }) => (c.form ? `${c.form} «${c.name}»` : c.name);
/** Какое устройство у человека — чтобы подсказать путь к настройкам именно для него. */
export const deviceKind = (): 'ios' | 'android' | 'desktop' => {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
};
/** Дата и время всегда вместе — для этапов рейса и истории операций, где «02:17» без даты непонятно. */
export const fmtStamp = (iso: string) => `${fmtDate(iso)}, ${fmtTime(iso)}`;
export const waLink = (phone: string, text = '') => `https://wa.me/${phone.replace(/\D/g, '')}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
/** Дата по часам человека: по Гринвичу с полуночи до пяти утра по Астане было бы ещё «вчера». */
export const todayStr = (plus = 0) => {
  const d = new Date(Date.now() + plus * 86400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** Черновики объявлений хранятся в браузере: после выхода следующий человек за этим компьютером видеть их не должен. */
/** Черновики принадлежат тому, кто их писал: вошёл другой человек (прежний вход истёк, пока сайт был закрыт) — они стираются. */
export function claimDrafts(userId: number) {
  try {
    const owner = localStorage.getItem('jolda.draft.owner');
    if (owner && owner !== String(userId)) clearDrafts();
    localStorage.setItem('jolda.draft.owner', String(userId));
  } catch {
    /* хранилище недоступно */
  }
}
export function clearDrafts() {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('jolda.draft.')) localStorage.removeItem(k);
  } catch {
    /* хранилище недоступно — черновиков и не было */
  }
}

// ---------- контекст приложения ----------
export interface AppCtx {
  me: Me | null;
  meta: Meta;
  cities: City[];
  lang: Lang;
  setLang: (l: Lang) => void;
  setMe: (m: Me | null) => void;
  reloadMe: () => Promise<void>;
  city: (id: string | null | undefined) => City | undefined;
  cityName: (id: string | null | undefined) => string;
  routeName: (points: string[]) => string;
  toast: (text: string, kind?: 'ok' | 'error') => void;
  /** Выполнить действие и показать ошибку, если она случилась. */
  act: (fn: () => Promise<unknown>, okText?: string) => Promise<boolean>;
}
export const Ctx = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(Ctx);
