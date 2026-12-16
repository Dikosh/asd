// Новые объявления по сохранённому поиску — в Telegram, каждое отдельным сообщением с контактами (как на fa-fa).
//
// Включается галочкой «В Telegram» у сохранённого поиска (searches.tg). Сообщения идут в чат, привязанный к номеру
// человека (tg_links — та же связка, что и для кодов входа). Нет связки — сайт и приложение дают ссылку на бота
// с меткой `feed`: человек делится номером, и рассылка начинается. Команда /stop в боте выключает её у всех поисков.
//
// Телефон в сообщении — это открытая карточка: он идёт в счёт предела контактов (contactAllowed). Предел исчерпан
// или автор скрыл номер — сообщение уходит без телефона, со ссылкой на объявление.
import { q1, run } from './db.js';
import { cityById } from './geo.js';
import { contactAllowed } from './contacts.js';
import * as L from './lib.js';
import { tgCall, tgLink, tgBot } from './telegram.js';

/** Адрес сайта для ссылок в сообщениях. */
export const SITE_URL = (process.env.SITE_URL || 'https://ovi.kz').replace(/\/+$/, '');
/** Сколько сообщений рассылки человек получает за сутки: дальше — только push, чтобы чат не превратился в поток. */
export const FEED_DAY = 200;

const LANGS = ['ru', 'kz', 'en', 'zh'];
const T = {
  cargo: ['Новый груз', 'Жаңа жүк', 'New cargo', '新货源'],
  truck: ['Новая машина', 'Жаңа көлік', 'New truck', '新车源'],
  relocation: ['Новая заявка на перегон', 'Айдап апаруға жаңа өтінім', 'New vehicle relocation request', '新的调车需求'],
  search: ['по поиску «{name}»', '«{name}» іздеуі бойынша', 'for your search “{name}”', '来自您的搜索“{name}”'],
  t: ['т', 'т', 't', '吨'],
  m3: ['м³', 'м³', 'm³', '立方米'],
  km: ['км', 'км', 'km', '公里'],
  deal: ['Ставка договорная', 'Баға келісім бойынша', 'Rate negotiable', '运价面议'],
  verified: ['проверена', 'тексерілген', 'verified', '已认证'],
  noPhone: ['Телефон — в карточке объявления', 'Телефон — хабарландыру карточкасында', 'Phone number is in the listing', '电话见信息详情'],
  open: ['Открыть в Ovi', 'Ovi-де ашу', 'Open in Ovi', '在 Ovi 中打开'],
  stop: ['Выключить рассылку: /stop', 'Таратуды өшіру: /stop', 'Turn off: /stop', '关闭推送：/stop'],
  // ответы бота
  feedLinked: [
    'Готово. Новые объявления по вашим сохранённым поискам будут приходить в этот чат. Выключить: /stop',
    'Дайын. Сақталған іздеулеріңіз бойынша жаңа хабарландырулар осы чатқа келеді. Өшіру: /stop',
    'Done. New listings for your saved searches will arrive in this chat. Turn off: /stop',
    '完成。您保存的搜索有新信息时，将发送到此聊天。关闭：/stop',
  ],
  stopped: [
    'Рассылка выключена. Включить снова можно у сохранённого поиска в Ovi.',
    'Тарату өшірілді. Ovi-дегі сақталған іздеуде қайта қосуға болады.',
    'Notifications are off. You can turn them on again on a saved search in Ovi.',
    '推送已关闭。可在 Ovi 的已保存搜索中重新开启。',
  ],
};
const BODY = {"tent":["Тент","Тент","Tilt","篷布车"],"ref":["Рефрижератор","Рефрижератор","Reefer","冷藏车"],"isotherm":["Изотерм","Изотерм","Insulated","保温车"],"board":["Бортовой","Бортты","Dropside","栏板车"],"container":["Контейнеровоз","Контейнер тасығыш","Container chassis","集装箱运输车"],"tank":["Цистерна","Цистерна","Tanker","罐车"],"tipper":["Самосвал","Самосвал","Tipper","自卸车"],"trawl":["Трал","Трал","Lowboy","低平板车"],"carrier":["Автовоз","Автокөлік тасығыш","Car carrier","轿运车"],"grain":["Зерновоз","Астық тасығыш","Grain truck","运粮车"],"van":["Фургон","Фургон","Box van","厢式货车"],"jumbo":["Джамбо","Джамбо","Jumbo","Jumbo 大容积车"],"mega":["Мега","Мега","Mega","Mega 大容积车"],"coupling":["Сцепка","Тіркеме","Road train","挂车组合"],"allmetal":["Цельнометаллический","Тұтас металды","All-metal van","全金属厢式车"],"platform":["Площадка без бортов","Бортсыз платформа","Flatbed","无栏板平板车"],"open":["Открытый","Ашық","Open-top","敞篷车"],"timber":["Лесовоз","Ағаш тасығыш","Timber truck","运木车"],"cattle":["Скотовоз","Мал тасығыш","Livestock truck","牲畜运输车"],"cement":["Цементовоз","Цемент тасығыш","Cement tanker","水泥罐车"],"gas":["Газовоз","Газ тасығыш","Gas tanker","液化气罐车"],"bitumen":["Битумовоз","Битум тасығыш","Bitumen tanker","沥青罐车"],"foodtank":["Пищевая цистерна","Азық-түлік цистернасы","Food-grade tanker","食品级罐车"],"chemtank":["Химическая цистерна","Химиялық цистерна","Chemical tanker","化工罐车"],"crane":["Манипулятор","Манипулятор","Crane truck","随车吊"],"tow":["Эвакуатор","Эвакуатор","Tow truck","清障车"],"concrete":["Бетоносмеситель","Бетон араластырғыш","Concrete mixer","混凝土搅拌车"],"pickup":["Пикап","Пикап","Pickup","皮卡"],"minibus":["Микроавтобус","Микроавтобус","Minibus","小型客车"],"bus":["Автобус","Автобус","Bus","客车"],"tractor":["Тягач","Тартқыш","Tractor unit","牵引车"]};
const CUR = { KZT: '₸', USD: '$', RUB: '₽' };

const ix = (lang) => Math.max(0, LANGS.indexOf(lang));
export const feedText = (key, lang, vars = {}) => {
  let out = T[key][ix(lang)];
  for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
  return out;
};
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const city = (id, lang) => {
  const c = cityById.get(id);
  return c ? (lang === 'kz' ? c.kz : lang === 'en' ? c.en : lang === 'zh' ? c.zh || c.en : c.ru) : '—';
};
const num = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const day = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '');

/** Текст сообщения об объявлении (HTML для Telegram). Отдельно — для тестов. */
export function feedMessage(l, lang, searchName) {
  const i = ix(lang);
  const lines = [`<b>${esc(feedText(l.kind, lang))}</b> · ${esc(feedText('search', lang, { name: searchName }))}`];
  lines.push(`<b>${esc(l.points.map((id) => city(id, lang)).join(' → '))}</b>${l.distanceKm ? ` · ${num(l.distanceKm)} ${T.km[i]}` : ''}`);
  const dates = l.dateFrom === l.dateTo ? day(l.dateFrom) : `${day(l.dateFrom)}–${day(l.dateTo)}`;
  const what = [
    l.bodyType && (BODY[l.bodyType]?.[i] || l.bodyType),
    l.kind === 'relocation' ? l.brand : l.cargoType,
    l.weight && `${String(l.weight).replace('.', ',')} ${T.t[i]}`,
    l.volume && `${String(l.volume).replace('.', ',')} ${T.m3[i]}`,
  ].filter(Boolean);
  lines.push([dates, ...what].map(esc).join(' · '));
  lines.push(esc(l.rate ? `${num(l.rate)} ${CUR[l.currency] || l.currency}` : T.deal[i]));
  const c = l.company || {};
  if (c.name) lines.push(`${esc([c.form, c.name].filter(Boolean).join(' '))}${c.verified === 'verified' ? ` ✓ ${T.verified[i]}` : ''}`);
  lines.push(l.user?.phone ? `☎ <b>${esc(l.user.phone)}</b>${l.user.name ? ` ${esc(l.user.name)}` : ''}` : esc(T.noPhone[i]));
  lines.push('', `<a href="${SITE_URL}/listing/${l.id}">${esc(T.open[i])}</a>`, esc(T.stop[i]));
  return lines.join('\n');
}

// Telegram разрешает около 30 сообщений в секунду: рассылка идёт по очереди, по одному сообщению.
let queue = Promise.resolve();
const sentToday = new Map(); // «пользователь:день» → сколько ушло
let sentDay = '';

/**
 * Отправить объявление в Telegram человеку, у которого у поиска стоит «В Telegram». Возвращает false, если чат не
 * привязан или дневной предел исчерпан. Отправка — в фоне: размещение объявления её не ждёт.
 */
export function feedListing(user, listingId, searchName) {
  if (!tgBot()) return false;
  const link = tgLink(user.phone);
  if (!link) return false;
  const now = L.today();
  if (now !== sentDay) {
    sentToday.clear();
    sentDay = now;
  }
  const n = sentToday.get(user.id) || 0;
  if (n >= FEED_DAY) return false;
  const viewer = { id: user.id, company_id: user.company_id, is_admin: 0 };
  let [l] = L.listings(viewer, 'l.id = :id', { id: listingId }, '');
  if (!l) return false;
  // телефон — только если автор его не скрыл и предел открытых карточек позволяет (уже открытая сегодня — без счёта)
  if (l.user.hasPhone && contactAllowed(viewer, `l:${listingId}`)) [l] = L.listings(viewer, 'l.id = :id', { id: listingId }, '', { contact: true });
  sentToday.set(user.id, n + 1);
  const lang = L.j(user.settings, {}).lang || link.lang;
  const text = feedMessage(l, lang, searchName);
  queue = queue.then(async () => {
    const r = await tgCall('sendMessage', { chat_id: link.chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    if (!r.ok && (r.error_code === 403 || (r.error_code === 400 && /chat not found/i.test(r.description || '')))) {
      // бота удалили или заблокировали: связку снимаем, галочки — тоже, чтобы не слать в пустоту
      run('DELETE FROM tg_links WHERE phone = ?', link.phone);
      stopFeed(link.phone);
    } else if (!r.ok) console.error(`[telegram] рассылка: ${r.error_code} ${r.description || ''}`.trim());
    await new Promise((res) => setTimeout(res, 40));
  });
  return true;
}

/** Выключить рассылку во всех поисках человека с этим номером. */
export function stopFeed(phone) {
  return run('UPDATE searches SET tg = 0 WHERE tg = 1 AND user_id IN (SELECT id FROM users WHERE phone = ?)', phone).changes;
}

/** Ссылка на бота для подключения рассылки; пусто, если бот не подключён. */
export const feedUrl = () => (tgBot() ? `https://t.me/${tgBot()}?start=feed` : '');
/** Привязан ли Telegram к номеру. */
export const feedLinked = (phone) => !!q1('SELECT 1 FROM tg_links WHERE phone = ?', phone);
/** Для тестов: дождаться отправки всей очереди. */
export const feedIdle = () => queue;
