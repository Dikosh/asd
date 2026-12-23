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
const CARGO = {"food":["Продукты питания","Азық-түлік","Food","食品"],"frozen":["Замороженные продукты","Мұздатылған өнімдер","Frozen food","冷冻食品"],"chilled":["Охлаждённые продукты","Салқындатылған өнімдер","Chilled food","冷藏食品"],"fruit":["Овощи и фрукты","Көкөніс пен жеміс","Fruit and vegetables","蔬菜水果"],"drinks":["Напитки и вода","Сусындар мен су","Drinks and water","饮料和水"],"alcohol":["Алкоголь","Алкоголь","Alcohol","酒类"],"sugar":["Сахар, мука, крупы","Қант, ұн, жарма","Sugar, flour, grains","糖、面粉、谷物"],"agro":["Зерно и сельхозпродукция","Астық және ауыл шаруашылығы өнімдері","Grain and farm produce","粮食及农产品"],"feed":["Корма и комбикорм","Жем және құрама жем","Animal feed","饲料"],"fertilizer":["Удобрения","Тыңайтқыштар","Fertilizers","化肥"],"hay":["Сено и солома","Шөп пен сабан","Hay and straw","干草和秸秆"],"cotton":["Хлопок","Мақта","Cotton","棉花"],"livestock":["Живые животные","Тірі мал","Live animals","活体动物"],"building":["Стройматериалы","Құрылыс материалдары","Building materials","建材"],"cement":["Цемент и сухие смеси","Цемент және құрғақ қоспалар","Cement and dry mixes","水泥和干混料"],"brick":["Кирпич и блоки","Кірпіш пен блоктар","Bricks and blocks","砖和砌块"],"bulk":["Песок, щебень, грунт","Құм, қиыршық тас, топырақ","Sand, gravel, soil","沙子、碎石、土方"],"timber":["Лес и пиломатериалы","Ағаш және кесілген ағаш","Timber and lumber","木材和锯材"],"glass":["Стекло","Шыны","Glass","玻璃"],"metal":["Металл","Металл","Metal","金属"],"rolled":["Металлопрокат","Илемделген металл","Rolled metal","钢材"],"pipes":["Трубы","Құбырлар","Pipes","管材"],"scrap":["Металлолом","Металл сынығы","Scrap metal","废金属"],"coal":["Уголь","Көмір","Coal","煤炭"],"ore":["Руда и концентрат","Кен және концентрат","Ore and concentrate","矿石和精矿"],"consumer":["Товары народного потребления","Халық тұтынатын тауарлар","Consumer goods","日用消费品"],"appliances":["Бытовая техника и электроника","Тұрмыстық техника және электроника","Home appliances and electronics","家电和电子产品"],"furniture":["Мебель","Жиһаз","Furniture","家具"],"textile":["Одежда, обувь, текстиль","Киім, аяқ киім, тоқыма","Clothing, footwear, textiles","服装、鞋类、纺织品"],"household":["Бытовая химия и косметика","Тұрмыстық химия және косметика","Household chemicals and cosmetics","日化和化妆品"],"medicine":["Медикаменты","Дәрі-дәрмек","Medicines","药品"],"paper":["Бумага и картон","Қағаз және картон","Paper and cardboard","纸和纸板"],"packaging":["Тара и упаковка","Ыдыс және қаптама","Containers and packaging","包装材料"],"plastic":["Пластик и полимеры","Пластик және полимерлер","Plastics and polymers","塑料和聚合物"],"chemicals":["Химия (неопасная)","Химия (қауіпсіз)","Chemicals (non-hazardous)","化学品（非危险）"],"equipment":["Оборудование","Жабдық","Equipment","设备"],"machinery":["Спецтехника и сельхозтехника","Арнайы техника және ауыл шаруашылығы техникасы","Special and farm machinery","工程和农业机械"],"cars":["Автомобили","Автомобильдер","Cars","汽车"],"parts":["Запчасти и шины","Қосалқы бөлшектер мен шиналар","Spare parts and tyres","配件和轮胎"],"cable":["Кабель и электротехника","Кабель және электр техникасы","Cable and electrical goods","电缆和电工产品"],"groupage":["Сборный груз","Құрама жүк","Groupage (LTL)","拼车货（零担）"],"container":["Контейнер","Контейнер","Container","集装箱"],"oversize":["Негабарит","Габариттен тыс жүк","Oversized","超限货物"],"adr":["Опасный груз (ADR)","Қауіпті жүк (ADR)","Dangerous goods (ADR)","危险品（ADR）"],"fuel":["ГСМ и наливные","ЖЖМ және құйылмалы жүктер","Fuel and liquid bulk","燃油及液体散货"],"moving":["Переезд и личные вещи","Көшу және жеке заттар","Moving and personal belongings","搬家和个人物品"],"other":["Другое","Басқа","Other","其他"],"meat":["Мясо и птица","Ет және құс еті","Meat and poultry","肉类和禽类"],"fish":["Рыба и морепродукты","Балық және теңіз өнімдері","Fish and seafood","鱼类和海鲜"],"dairy":["Молочная продукция","Сүт өнімдері","Dairy products","乳制品"],"eggs":["Яйца","Жұмыртқа","Eggs","鸡蛋"],"confectionery":["Кондитерские изделия","Кондитер өнімдері","Confectionery","糕点糖果"],"canned":["Консервы","Консервілер","Canned goods","罐头食品"],"salt":["Соль","Тұз","Salt","盐"],"vegoil":["Растительное масло","Өсімдік майы","Vegetable oil","植物油"],"seeds":["Семена","Тұқымдар","Seeds","种子"],"oilseeds":["Масличные культуры","Майлы дақылдар","Oilseeds","油料作物"],"plants":["Цветы и растения","Гүлдер мен өсімдіктер","Flowers and plants","花卉和植物"],"precast":["Ж/б изделия и плиты","Темірбетон бұйымдары мен плиталар","Precast concrete and slabs","预制混凝土构件"],"drywall":["Гипсокартон","Гипсокартон","Drywall","石膏板"],"insulation":["Утеплитель и минвата","Жылытқыш және минвата","Insulation and mineral wool","保温材料和矿棉"],"roofing":["Кровля и профнастил","Шатыр материалдары және профнастил","Roofing and profiled sheets","屋面材料和压型钢板"],"tiles":["Плитка и сантехника","Плитка және сантехника","Tiles and sanitary ware","瓷砖和卫浴"],"windows":["Окна и двери","Терезелер мен есіктер","Windows and doors","门窗"],"boards":["ДСП, МДФ, фанера","ДСП, МДФ, фанера","Chipboard, MDF, plywood","刨花板、中密度板、胶合板"],"pallets":["Поддоны","Поддондар","Pallets (empty)","托盘（空）"],"nonferrous":["Цветной металл","Түсті металл","Non-ferrous metal","有色金属"],"rebar":["Арматура","Арматура","Rebar","钢筋"],"wastepaper":["Макулатура","Қағаз қалдықтары","Waste paper","废纸"],"recycling":["Отходы и вторсырьё","Қалдықтар және қайталама шикізат","Waste and recyclables","废料和再生原料"],"toys":["Игрушки","Ойыншықтар","Toys","玩具"],"sport":["Спорттовары","Спорт тауарлары","Sporting goods","体育用品"],"books":["Книги и печатная продукция","Кітаптар және баспа өнімдері","Books and printed matter","书籍和印刷品"],"dishes":["Посуда","Ыдыс-аяқ","Tableware","餐具"],"marketplace":["Товары для маркетплейсов","Маркетплейстерге арналған тауарлар","Marketplace goods","电商平台商品"],"trucks":["Грузовики и прицепы","Жүк көліктері мен тіркемелер","Trucks and trailers","卡车和挂车"],"motorcycles":["Мототехника","Мототехника","Motorcycles","摩托车"],"boats":["Лодки и катера","Қайықтар мен катерлер","Boats","船艇"],"solar":["Солнечные панели","Күн панельдері","Solar panels","太阳能板"],"palletized":["Груз на паллетах","Паллеттегі жүк","Palletized cargo","托盘货物"],"bigbag":["Груз в биг-бэгах","Биг-бэгтегі жүк","Big bags","吨袋货物"],"valuables":["Ценный груз","Құнды жүк","Valuable cargo","贵重货物"],"humanitarian":["Гуманитарный груз","Гуманитарлық жүк","Humanitarian aid","人道主义物资"],"parcels":["Посылки и почта","Сәлемдемелер мен пошта","Parcels and mail","包裹和邮件"]};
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
    l.kind === 'relocation' ? l.brand : l.cargoType && (CARGO[l.cargoType]?.[i] || l.cargoType),
    l.weight && `${String(l.weight).replace('.', ',')} ${T.t[i]}`,
    l.volume && `${String(l.volume).replace('.', ',')} ${T.m3[i]}`,
  ].filter(Boolean);
  lines.push([dates, ...what].map(esc).join(' · '));
  lines.push(esc(l.rate ? `${num(l.rate)} ${CUR[l.currency] || l.currency}` : T.deal[i]));
  const c = l.company || {};
  if (c.name) lines.push(esc([c.form, c.name].filter(Boolean).join(' ')));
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
