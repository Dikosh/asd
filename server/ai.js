// ИИ-помощник: «заполнить объявление из текста или фото» и «поиск обычной фразой».
//
// Модель только раскладывает текст по полям — ничего не публикует и не ищет сама. Ответ проверяет сервер:
// города подбираются по своему справочнику (findPlace), кузов и груз — только из своих списков, числа и даты —
// в тех же пределах, что у формы. Объявление создаёт человек обычной кнопкой «Разместить», со всеми правилами площадки.
//
// Включается ключом ANTHROPIC_API_KEY в /etc/jolda.env (модель — AI_MODEL, по умолчанию Claude Haiku 5.5).
// Без ключа кнопки ИИ на сайте и в приложении не показываются (meta.ai = false).
// Текст отправляется в Anthropic (США), поэтому: перед первым разбором человек соглашается (settings.aiConsent),
// а телефоны, почта, ИИН/БИН и госномера вырезаются из текста до отправки. Фото так не очистить — об этом сказано в согласии.
//
// Голос (кнопка «Сказать») распознаёт Yandex SpeechKit в регионе Казахстан (ключ YANDEX_SPEECHKIT_API_KEY):
// запись превращается в текст, а дальше тот же разбор. Без ключа кнопки голоса нет (meta.voice = false).
import Anthropic from '@anthropic-ai/sdk';
import { cityById, findPlace } from './geo.js';
import { run } from './db.js';
import * as L from './lib.js';
import { track } from './analytics.js';

const { bad } = L;
export const ai = {
  key: (process.env.ANTHROPIC_API_KEY || '').trim(),
  model: (process.env.AI_MODEL || 'claude-haiku-5-5').trim(),
  baseURL: (process.env.AI_BASE_URL || '').trim() || undefined, // свой адрес — только для проверки без Anthropic
  dailyMax: Number(process.env.AI_DAILY_MAX || 3000), // вызовов на всю площадку в сутки: защита бюджета
};
export const aiOn = () => !!ai.key;
export const stt = {
  key: (process.env.YANDEX_SPEECHKIT_API_KEY || '').trim(),
  url: (process.env.SPEECHKIT_URL || 'https://stt.api.yandexcloud.kz').trim().replace(/\/$/, ''),
  dailyMax: Number(process.env.VOICE_DAILY_MAX || 3000),
};
export const voiceOn = () => aiOn() && !!stt.key;
/**
 * С этого времени текст согласия называет и Yandex (голос). Согласие, данное раньше, спрашивается ещё раз.
 * Клиенты берут отметку из meta.aiConsentFrom.
 */
export const AI_CONSENT_FROM = '2026-12-06T06:00:00.000Z';
let client = null;
export const anthropic = () => (client ||= new Anthropic({ apiKey: ai.key, baseURL: ai.baseURL, timeout: 25_000, maxRetries: 1 }));
/** Для тестов: другой адрес или ключ — новый клиент. */
export function resetAiClient() {
  client = null;
}

// Названия по-русски — подсказка модели, какой код что значит. Ключи обязаны совпадать с L.BODY и L.CARGO (тест ai.test.js).
export const BODY_RU = {
  tent: 'Тент (фура-тент, еврофура)', ref: 'Рефрижератор (реф)', isotherm: 'Изотерм', board: 'Бортовой', container: 'Контейнеровоз', tank: 'Цистерна',
  tipper: 'Самосвал', trawl: 'Трал (низкорамник)', carrier: 'Автовоз', grain: 'Зерновоз', van: 'Фургон (газель, будка)',
  jumbo: 'Джамбо', mega: 'Мега', coupling: 'Сцепка', allmetal: 'Цельнометаллический', platform: 'Площадка без бортов', open: 'Открытый',
  timber: 'Лесовоз', cattle: 'Скотовоз', cement: 'Цементовоз', gas: 'Газовоз', bitumen: 'Битумовоз', foodtank: 'Пищевая цистерна',
  chemtank: 'Химическая цистерна', crane: 'Манипулятор', tow: 'Эвакуатор', concrete: 'Бетоносмеситель', pickup: 'Пикап',
  minibus: 'Микроавтобус', bus: 'Автобус', tractor: 'Тягач без прицепа',
};
export const CARGO_RU = {
  food: 'Продукты питания', frozen: 'Замороженные продукты', chilled: 'Охлаждённые продукты', fruit: 'Овощи и фрукты', drinks: 'Напитки и вода', alcohol: 'Алкоголь', sugar: 'Сахар, мука, крупы',
  meat: 'Мясо и птица', fish: 'Рыба и морепродукты', dairy: 'Молочная продукция', eggs: 'Яйца', confectionery: 'Кондитерские изделия', canned: 'Консервы', salt: 'Соль', vegoil: 'Растительное масло',
  agro: 'Зерно и сельхозпродукция', feed: 'Корма и комбикорм', fertilizer: 'Удобрения', hay: 'Сено и солома', cotton: 'Хлопок', livestock: 'Живые животные', seeds: 'Семена', oilseeds: 'Масличные культуры', plants: 'Цветы и растения',
  building: 'Стройматериалы', cement: 'Цемент и сухие смеси', brick: 'Кирпич и блоки', bulk: 'Песок, щебень, грунт', timber: 'Лес и пиломатериалы', glass: 'Стекло', precast: 'Ж/б изделия и плиты', drywall: 'Гипсокартон',
  insulation: 'Утеплитель и минвата', roofing: 'Кровля и профнастил', tiles: 'Плитка и сантехника', windows: 'Окна и двери', boards: 'ДСП, МДФ, фанера', pallets: 'Поддоны',
  metal: 'Металл', rolled: 'Металлопрокат', pipes: 'Трубы', scrap: 'Металлолом', coal: 'Уголь', ore: 'Руда и концентрат', nonferrous: 'Цветной металл', rebar: 'Арматура', wastepaper: 'Макулатура', recycling: 'Отходы и вторсырьё',
  consumer: 'Товары народного потребления', appliances: 'Бытовая техника и электроника', furniture: 'Мебель', textile: 'Одежда, обувь, текстиль', household: 'Бытовая химия и косметика', medicine: 'Медикаменты',
  paper: 'Бумага и картон', packaging: 'Тара и упаковка', plastic: 'Пластик и полимеры', chemicals: 'Химия (неопасная)', toys: 'Игрушки', sport: 'Спорттовары', books: 'Книги и печатная продукция', dishes: 'Посуда', marketplace: 'Товары для маркетплейсов',
  equipment: 'Оборудование', machinery: 'Спецтехника и сельхозтехника', cars: 'Автомобили', parts: 'Запчасти и шины', cable: 'Кабель и электротехника', trucks: 'Грузовики и прицепы', motorcycles: 'Мототехника', boats: 'Лодки и катера', solar: 'Солнечные панели',
  groupage: 'Сборный груз', container: 'Контейнер', oversize: 'Негабарит', adr: 'Опасный груз (ADR)', fuel: 'ГСМ и наливные', moving: 'Переезд и личные вещи', palletized: 'Груз на паллетах', bigbag: 'Груз в биг-бэгах',
  valuables: 'Ценный груз', humanitarian: 'Гуманитарный груз', parcels: 'Посылки и почта', other: 'Другое',
};
export const PAY_RU = { prepay: 'предоплата', cash: 'наличными', card: 'на карту', cashless_vat: 'безнал с НДС', cashless_novat: 'безнал без НДС' };
export const LOADING_RU = { top: 'верхняя', rear: 'задняя', full: 'с полной растентовкой', side: 'боковая' };
const list = (o) => Object.entries(o).map(([k, v]) => `${k} — ${v}`).join('; ');

/**
 * Вырезать из текста то, что не нужно для разбора и не должно уходить за рубеж: телефоны, почту, ИИН/БИН, госномера,
 * номера карт. Маршрут, вес, кузов и ставка остаются.
 */
export function scrub(text) {
  return String(text || '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[почта]')
    .replace(/(?<!\d)(?:\d[ -]?){15,18}\d(?!\d)/g, '[номер]') // карта
    .replace(/(?<![\d\w])(?:\+?[78]|\+?998|\+?996|\+?86)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)/g, '[телефон]')
    .replace(/(?<!\d)\d{12}(?!\d)/g, '[ИИН/БИН]')
    // госномера: казахстанский 123 ABC 02 и российский А123ВС 777 — только заглавными, иначе «500 тыс 20» тоже похоже
    .replace(/(?<![\w\d])\d{3}\s?[A-Z]{2,3}\s?\d{2}(?![\w\d])/g, '[госномер]')
    .replace(/(?<![\wА-Яа-я\d])[АВЕКМНОРСТУХ]\s?\d{3}\s?[АВЕКМНОРСТУХ]{2}\s?\d{2,3}(?![\w\d])/g, '[госномер]');
}

// ---------- схемы ответа ----------
const S = (type) => ({ anyOf: [{ type }, { type: 'null' }] });
const E = (values) => ({ anyOf: [{ type: 'string', enum: values }, { type: 'null' }] });
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const PLACE = obj({ name: { type: 'string' }, region: { type: 'string' } });
const LISTING_FIELDS = ['from', 'to', 'via', 'dateFrom', 'dateTo', 'bodyType', 'cargoType', 'weight', 'volume', 'trucks', 'rate', 'currency', 'payTerms', 'loading', 'adrClass', 'loadAddress', 'unloadAddress', 'loadTime', 'brand', 'note'];
// У Claude в строгой схеме не больше 16 полей «или пусто» (anyOf), поэтому в разборе заявки пустое значение —
// пустая строка, 0 или пустой список, а не null: cleanListing всё равно отбрасывает их как незаполненные.
const STR = { type: 'string' };
const NUM = { type: 'number' };
const EMPTY_OK = (values) => ({ type: 'string', enum: [...values, ''] });
export const LISTING_SCHEMA = obj({
  isListing: { type: 'boolean' },
  from: PLACE,
  to: PLACE,
  via: { type: 'array', items: PLACE },
  dateFrom: STR,
  dateTo: STR,
  bodyType: EMPTY_OK(L.BODY),
  cargoType: EMPTY_OK(L.CARGO),
  weight: NUM,
  volume: NUM,
  trucks: { type: 'integer' },
  rate: NUM,
  currency: EMPTY_OK(L.CURRENCIES),
  payTerms: { type: 'array', items: { type: 'string', enum: L.PAY } },
  loading: { type: 'array', items: { type: 'string', enum: L.LOADING } },
  adrClass: { type: 'integer' },
  loadAddress: STR,
  unloadAddress: STR,
  loadTime: STR,
  brand: STR,
  note: STR,
  uncertain: { type: 'array', items: { type: 'string', enum: LISTING_FIELDS } },
});
export const SEARCH_SCHEMA = obj({
  kind: { type: 'string', enum: ['cargo', 'truck'] },
  from: { anyOf: [PLACE, { type: 'null' }] },
  to: { anyOf: [PLACE, { type: 'null' }] },
  via: { anyOf: [PLACE, { type: 'null' }] },
  dateFrom: S('string'),
  dateTo: S('string'),
  bodyType: E(L.BODY),
  cargoType: E(L.CARGO),
  weightMin: S('number'),
  weightMax: S('number'),
  withRate: { type: 'boolean' },
  verified: { type: 'boolean' },
});

const WEEK = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
/** Сегодня по времени Казахстана (UTC+5): «завтра» и «в пятницу» считаются от него. */
export function todayKz() {
  const d = new Date(Date.now() + 5 * 3600_000);
  return { iso: d.toISOString().slice(0, 10), day: WEEK[d.getUTCDay()] };
}

export const COMMON = `Ты помогаешь бирже грузов и транспорта Ovi (Казахстан и соседние страны). Люди пишут на казахском, русском, английском, китайском или вперемешку, с ошибками и сленгом.
Правила:
- Текст мог прийти из голосового ввода: слова записаны на слух, бывают без знаков препинания, с ошибками распознавания и вперемешку по-казахски и по-русски («грусы за алма аты в астану» — груз из Алматы в Астану, «Алматыдан Астанаға» — из Алматы в Астану). Восстанавливай смысл по контексту грузоперевозок.
- Города называй так, как они называются сейчас по-русски, в именительном падеже (Чимкент → Шымкент, Алма-Ата → Алматы, «в Караганде» → Караганда, Усть-Каменогорск оставь), область или страну — в region, если она понятна из текста или это небольшой посёлок; иначе region — пустая строка.
- Даты — в формате ГГГГ-ММ-ДД. «Сегодня», «завтра», «в пятницу», «на следующей неделе» считай от сегодняшней даты ниже; дата в прошлом без года — значит в следующем году.
- Сленг кузовов: фура без уточнения — обычно тент (отметь bodyType как неуверенное), еврофура — тент, реф/рефка — рефрижератор, газель/будка — фургон, шаланда/площадка — площадка без бортов, низкорамник — трал.
- Вес — в тоннах (кг переведи: 1500 кг = 1.5), объём — в кубометрах.
- Ничего не выдумывай: чего нет в тексте — null или пустой список.`;

const LISTING_PROMPT = (kind) => `${COMMON}
Задача: из текста заявки заполнить поля объявления о ${kind === 'truck' ? 'свободной машине (транспорте)' : 'грузе'}.
- В этой задаче вместо null: пустая строка "" для текста, дат, кодов и мест (name: ""), 0 для чисел, пустой список для списков.
- isListing = false, если в тексте нет ни маршрута, ни груза, ни машины (например, посторонний вопрос) — тогда остальное пустое.
- from — пункт погрузки${kind === 'truck' ? ' (где машина свободна)' : ''}, to — пункт выгрузки${kind === 'truck' ? ' (куда готова ехать; нет — name "")' : ''}, via — промежуточные пункты по порядку.
- dateFrom/dateTo — период погрузки${kind === 'truck' ? ' (когда машина свободна)' : ''}; одна дата — обе одинаковые.
- rate — ставка за всю перевозку числом. В тенге «500» или «500к» в грузоперевозках почти всегда значит 500 000 — так и запиши и отметь rate как неуверенное. Ставка за км или за тонну — пересчитай на весь рейс, только если хватает данных, иначе 0 и запиши в note. Валюта: тенге/тг/₸ — KZT, доллары/$/у.е. — USD, рубли — RUB; не указана — "".
- trucks — сколько машин нужно (не сказано — 0). adrClass — только если класс опасности назван явно.
- brand — марка машины (для объявления о транспорте), loadTime — время погрузки, если названо.
- note — коротко то, что важно и не попало в поля (особые условия, «растаможка на месте», «нужен коник»). Без телефонов, имён и ссылок. Нет — "".
- uncertain — поля, которые ты угадал, а не прочитал прямо.
Коды кузова (bodyType): ${list(BODY_RU)}.
Коды груза (cargoType): ${list(CARGO_RU)}.
Оплата (payTerms): ${list(PAY_RU)}. Загрузка (loading): ${list(LOADING_RU)}.`;

const SEARCH_PROMPT = `${COMMON}
Задача: превратить фразу человека в фильтр поиска.
- kind: cargo — если ищут груз (обычно перевозчик или водитель: «найди груз», «я фура, что есть из…»); truck — если ищут машину («нужна машина», «найди фуру под груз»).
- from/to/via — откуда, куда, через; если город один и неясно — это from.
- dateFrom/dateTo — когда; «завтра» — обе даты завтра; не сказано — null.
- bodyType — кузов, который назван или подразумевается (у перевозчика это его машина); не назван — null. cargoType — тип груза, если назван.
- weightMin/weightMax — в тоннах: «до 20 т» — weightMax 20; «машина 20 тонн» при поиске груза — weightMax 20.
- withRate — только объявления с указанной ставкой, если об этом просят. verified — только проверенные компании, если об этом просят.
Коды кузова: ${list(BODY_RU)}.
Коды груза: ${list(CARGO_RU)}.`;

/** Счётчик вызовов на площадку за сутки (в памяти процесса, как и остальные пределы). */
const days = {};
export function budget(what = 'ai', max = ai.dailyMax) {
  const d = new Date().toISOString().slice(0, 10);
  if (days[what]?.d !== d) days[what] = { d, n: 0 };
  if (days[what].n >= max) throw bad('ai_busy', 'Помощник сейчас перегружен — заполните вручную или попробуйте позже', 503);
  days[what].n++;
}

/** Один запрос к модели со строгой схемой ответа. Сбой, отказ или обрыв — понятная ошибка, форма остаётся ручной. */
async function ask(system, content, schema) {
  const haiku = ai.model.startsWith('claude-haiku');
  let msg;
  try {
    msg = await anthropic().messages.create({
      model: ai.model,
      max_tokens: 2000,
      // на Haiku размышления не нужны: задача — разложить текст по полям, быстрый ответ важнее
      ...(haiku ? { thinking: { type: 'disabled' } } : {}),
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content }],
    });
  } catch (e) {
    console.error('[ai]', e?.status || '', e?.message || e);
    throw bad('ai_failed', 'Помощник сейчас недоступен — заполните вручную', 503);
  }
  if (msg.stop_reason !== 'end_turn') {
    console.error('[ai] stop_reason', msg.stop_reason);
    throw bad('ai_failed', 'Помощник не смог разобрать текст — заполните вручную', 422);
  }
  const text = msg.content.find((b) => b.type === 'text')?.text || '';
  const u = msg.usage || {};
  console.log(`[ai] ${ai.model} in=${u.input_tokens || 0} cache=${u.cache_read_input_tokens || 0} out=${u.output_tokens || 0}`);
  try {
    return JSON.parse(text);
  } catch {
    throw bad('ai_failed', 'Помощник не смог разобрать текст — заполните вручную', 422);
  }
}

// ---------- проверка ответа модели ----------
const inRange = (v, max) => (typeof v === 'number' && isFinite(v) && v > 0 && v <= max ? Math.round(v * 100) / 100 : null);
const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : '');
const isoDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) ? v : null);
/** Даты в пределах формы: не раньше сегодня, не дальше полугода, конец не раньше начала. */
function dates(from, to, today) {
  const max = new Date(Date.parse(today) + 180 * 86400_000).toISOString().slice(0, 10);
  let a = isoDate(from);
  let b = isoDate(to) || a;
  if (a && (a < today || a > max)) a = null;
  if (b && (b < today || b > max)) b = null;
  if (a && b && b < a) b = a;
  if (!a && b) a = b;
  return { dateFrom: a, dateTo: b };
}
/** Место из ответа модели → номер в справочнике; не нашли — название уходит в unresolved, человек выберет сам. */
function place(p, unresolved, field) {
  if (!p || typeof p.name !== 'string' || !p.name.trim()) return null;
  const c = findPlace(p.name, p.region || '');
  if (!c) {
    unresolved.push({ field, name: p.name.trim().slice(0, 60) });
    return null;
  }
  return c.id;
}

/** Ответ модели → поля формы объявления. Всё, что не прошло проверку, просто не заполняется. */
export function cleanListing(raw, kind, today = todayKz().iso) {
  const unresolved = [];
  const from = place(raw.from, unresolved, 'from');
  const to = place(raw.to, unresolved, 'to');
  const via = (Array.isArray(raw.via) ? raw.via : []).slice(0, 6).map((p) => place(p, unresolved, 'via')).filter(Boolean);
  const points = [from, ...via, to].filter((p, i, a) => p && (i === 0 || p !== a[i - 1]));
  const cargoType = L.CARGO.includes(raw.cargoType) && kind === 'cargo' ? raw.cargoType : null;
  const adr = Number.isInteger(raw.adrClass) && raw.adrClass >= 1 && raw.adrClass <= 9 ? raw.adrClass : null;
  const trucks = Number.isInteger(raw.trucks) && raw.trucks >= 1 && raw.trucks <= 50 ? raw.trucks : null;
  const fields = {
    from, to, via,
    ...dates(raw.dateFrom, raw.dateTo, today),
    bodyType: L.BODY.includes(raw.bodyType) ? raw.bodyType : null,
    cargoType,
    weight: inRange(raw.weight, 500),
    volume: inRange(raw.volume, 1000),
    trucks: kind === 'cargo' ? trucks : null,
    rate: inRange(raw.rate, 1e9),
    currency: L.CURRENCIES.includes(raw.currency) ? raw.currency : null,
    payTerms: (Array.isArray(raw.payTerms) ? raw.payTerms : []).filter((x) => L.PAY.includes(x)),
    loading: (Array.isArray(raw.loading) ? raw.loading : []).filter((x) => L.LOADING.includes(x)),
    adrClass: cargoType === 'adr' ? adr : null,
    loadAddress: kind === 'cargo' ? scrub(str(raw.loadAddress, 200)) : '',
    unloadAddress: kind === 'cargo' ? scrub(str(raw.unloadAddress, 200)) : '',
    loadTime: kind === 'cargo' ? str(raw.loadTime, 40) : '',
    brand: kind === 'truck' ? str(raw.brand, 60) : '',
    note: scrub(str(raw.note, 500)),
  };
  // точки маршрута — по порядку; от и до остаются отдельными полями для подсказки «не нашли город»
  const uncertain = (Array.isArray(raw.uncertain) ? raw.uncertain : []).filter((x) => LISTING_FIELDS.includes(x) && fields[x] != null && fields[x] !== '' && !(Array.isArray(fields[x]) && !fields[x].length));
  const filled = LISTING_FIELDS.filter((k) => k !== 'via' && fields[k] != null && fields[k] !== '' && !(Array.isArray(fields[k]) && !fields[k].length));
  return { ok: raw.isListing !== false && (points.length > 0 || filled.length > 0), fields: { ...fields, points }, filled, uncertain, unresolved };
}

/** Ответ модели → параметры поиска (те же имена, что принимает /api/listings и страница поиска). */
export function cleanSearch(raw, today = todayKz().iso) {
  const unresolved = [];
  const filter = {};
  const from = place(raw.from, unresolved, 'from');
  const to = place(raw.to, unresolved, 'to');
  const via = place(raw.via, unresolved, 'via');
  if (from) filter.from = from;
  if (to && to !== from) filter.to = to;
  if (via && via !== from && via !== to) filter.via = via;
  const d = dates(raw.dateFrom, raw.dateTo, today);
  if (d.dateFrom) filter.dateFrom = d.dateFrom;
  if (d.dateTo) filter.dateTo = d.dateTo;
  if (L.BODY.includes(raw.bodyType)) filter.body = raw.bodyType;
  if (L.CARGO.includes(raw.cargoType)) filter.cargoType = raw.cargoType;
  const wMin = inRange(raw.weightMin, 500);
  const wMax = inRange(raw.weightMax, 500);
  if (wMin) filter.wMin = String(wMin);
  if (wMax && (!wMin || wMax >= wMin)) filter.wMax = String(wMax);
  if (raw.withRate === true) filter.withRate = '1';
  if (raw.verified === true) filter.verified = '1';
  return { kind: raw.kind === 'truck' ? 'truck' : 'cargo', filter, unresolved };
}

// ---------- адреса API ----------
const IMAGE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
/** Согласие на передачу текста в ИИ: один раз, запоминается в настройках человека. */
export function consent(req, given) {
  const s = L.j(req.user.settings, {});
  if (s.aiConsent && s.aiConsent >= AI_CONSENT_FROM) return;
  if (given !== true) throw bad('ai_consent', 'Нужно согласие на обработку текста помощником', 428);
  s.aiConsent = new Date().toISOString();
  run('UPDATE users SET settings = ? WHERE id = ?', JSON.stringify(s), req.user.id);
  req.user.settings = JSON.stringify(s);
}
export function guard(req, perHour) {
  if (!aiOn()) throw bad('ai_off', 'Помощник не подключён — заполните вручную', 503);
  L.rateLimit(`ai:${req.user.id}`, perHour, 3600_000, 'Слишком много запросов к помощнику — попробуйте через час или заполните вручную');
  L.rateLimit(`aid:${req.user.company_id}`, 300, 86400_000, 'Помощник на сегодня исчерпан для вашей компании — заполните вручную');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WAV_LANGS = { kk: ['kk-KZ', 'ru-RU'], ru: ['ru-RU', 'kk-KZ'], en: ['en-US', 'ru-RU', 'kk-KZ'], zh: ['ru-RU', 'kk-KZ', 'en-US'] };
/**
 * Запись WAV → текст через SpeechKit v3 (асинхронный разбор файла: отправить, затем спросить результат).
 * Короткая фраза готова примерно через секунду; ждём не дольше 20 секунд.
 */
export async function recognize(wav, lang) {
  const headers = { Authorization: `Api-Key ${stt.key}`, 'Content-Type': 'application/json' };
  const fail = (why) => {
    console.error('[voice]', why);
    return bad('voice_failed', 'Не получилось распознать голос — напишите текстом', 503);
  };
  let op;
  try {
    const r = await fetch(`${stt.url}/stt/v3/recognizeFileAsync`, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        content: wav.toString('base64'),
        recognitionModel: {
          model: 'general',
          audioFormat: { containerAudio: { containerAudioType: 'WAV' } },
          textNormalization: { textNormalization: 'TEXT_NORMALIZATION_ENABLED' },
          languageRestriction: { restrictionType: 'WHITELIST', languageCode: WAV_LANGS[lang] || WAV_LANGS.ru },
        },
      }),
    });
    if (!r.ok) throw fail(`start ${r.status} ${(await r.text()).slice(0, 200)}`);
    op = (await r.json()).id;
  } catch (e) {
    throw e?.code === 'voice_failed' ? e : fail(e?.message || e);
  }
  if (!op) throw fail('no operation id');
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    await sleep(500);
    let body;
    try {
      const r = await fetch(`${stt.url}/stt/v3/getRecognition?operationId=${encodeURIComponent(op)}`, { headers, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) continue; // ещё не готово
      body = await r.text();
    } catch {
      continue;
    }
    if (!body.trim()) continue;
    // ответ — строки JSON; берём итоговые куски каждого канала по порядку, обработанные («двадцать» → «20»), если есть
    const parts = new Map();
    for (const line of body.trim().split('\n')) {
      let res;
      try {
        res = JSON.parse(line).result || {};
      } catch {
        continue;
      }
      const ref = res.finalRefinement?.normalizedText?.alternatives?.[0]?.text;
      const fin = res.final?.alternatives?.[0]?.text;
      const idx = `${res.channelTag || 0}:${String(res.finalRefinement?.finalIndex ?? res.final?.finalIndex ?? parts.size).padStart(6, '0')}`;
      if (ref) parts.set(idx, ref);
      else if (fin && !parts.has(idx)) parts.set(idx, fin);
    }
    const text = [...parts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, t]) => t.trim()).filter(Boolean).join(' ');
    return text.slice(0, 4000);
  }
  throw fail('timeout');
}

export default function aiRoutes(app) {
  // Текст или фото заявки → поля формы объявления. Объявление не создаётся.
  app.post('/api/ai/listing', L.auth, L.staff, async (req, res) => {
    const b = req.body || {};
    const kind = b.kind === 'truck' ? 'truck' : 'cargo';
    const text = typeof b.text === 'string' ? b.text.slice(0, 4000) : '';
    const img = typeof b.image === 'string' ? IMAGE.exec(b.image) : null;
    if (b.image && !img) throw bad('bad_image', 'Фото не подходит: нужен снимок JPG, PNG или WebP');
    if (img && img[2].length > 7_000_000) throw bad('file_size', 'Файл больше 5 МБ');
    if (!text.trim() && !img) throw bad('empty', 'Вставьте текст заявки или выберите фото');
    guard(req, 40);
    consent(req, b.consent);
    budget();
    const today = todayKz();
    const content = [];
    if (img) content.push({ type: 'image', source: { type: 'base64', media_type: img[1], data: img[2] } });
    content.push({ type: 'text', text: `Сегодня ${today.iso}, ${today.day}.\n\nТекст заявки:\n${scrub(text) || '(только фото)'}` });
    const raw = await ask(LISTING_PROMPT(kind), content, LISTING_SCHEMA);
    const out = cleanListing(raw, kind, today.iso);
    if (!out.ok) throw bad('ai_nothing', 'Не нашли в тексте маршрута или груза — проверьте текст или заполните вручную', 422);
    track(req, 'AI Assistant Used', { mode: 'form' });
    res.json(out);
  });

  // Запись голоса → текст. Дальше клиент отправляет текст в /api/ai/listing или /api/ai/search, как набранный.
  app.post('/api/ai/voice', L.auth, async (req, res) => {
    const b = req.body || {};
    if (!voiceOn()) throw bad('voice_off', 'Голос пока не подключён — напишите текстом', 503);
    const raw = typeof b.audio === 'string' && /^[A-Za-z0-9+/=]+$/.test(b.audio) ? Buffer.from(b.audio, 'base64') : null;
    // WAV, 16 бит, один канал; больше ~1 минуты при 16 кГц не принимаем
    if (!raw || raw.length < 44 || raw.toString('ascii', 0, 4) !== 'RIFF' || raw.toString('ascii', 8, 12) !== 'WAVE') throw bad('bad_audio', 'Запись не подходит — попробуйте ещё раз');
    if (raw.length > 2_200_000) throw bad('audio_long', 'Запись слишком длинная — говорите до минуты');
    guard(req, 60);
    consent(req, b.consent);
    budget('voice', stt.dailyMax);
    const text = await recognize(raw, ['kk', 'ru', 'en', 'zh'].includes(b.lang) ? b.lang : 'ru');
    if (!text) throw bad('voice_empty', 'Не расслышали — скажите ещё раз ближе к микрофону', 422);
    track(req, 'AI Assistant Used', { mode: 'voice' });
    res.json({ text });
  });

  // Фраза → фильтр поиска («фура тент из Костаная в Алматы на завтра»).
  app.post('/api/ai/search', L.auth, async (req, res) => {
    const b = req.body || {};
    const text = typeof b.text === 'string' ? b.text.trim().slice(0, 500) : '';
    if (!text) throw bad('empty', 'Напишите, что ищете');
    guard(req, 60);
    consent(req, b.consent);
    budget();
    const today = todayKz();
    const raw = await ask(SEARCH_PROMPT, [{ type: 'text', text: `Сегодня ${today.iso}, ${today.day}.\n\nФраза: ${scrub(text)}` }], SEARCH_SCHEMA);
    track(req, 'AI Assistant Used', { mode: 'search' });
    res.json(cleanSearch(raw, today.iso));
  });
}

/** Город по номеру для сообщений клиенту (в тестах удобно проверять названия). */
export const placeName = (id) => cityById.get(id)?.ru || id;
