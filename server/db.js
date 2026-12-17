// SQLite-хранилище на встроенном модуле node:sqlite (без нативных зависимостей).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'jolda.db'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');

const TS = `TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

db.exec(`
CREATE TABLE IF NOT EXISTS companies(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, form TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'customer',
  bin TEXT, about TEXT NOT NULL DEFAULT '', city_id TEXT,
  verified TEXT NOT NULL DEFAULT 'none', balance INTEGER NOT NULL DEFAULT 0, created_at ${TS});
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, email TEXT NOT NULL, role TEXT NOT NULL,
  company_id INTEGER NOT NULL REFERENCES companies(id), is_admin INTEGER NOT NULL DEFAULT 0,
  settings TEXT NOT NULL DEFAULT '{}', created_at ${TS});
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created_at ${TS});
CREATE TABLE IF NOT EXISTS documents(
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), user_id INTEGER NOT NULL,
  kind TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, path TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at ${TS});
CREATE TABLE IF NOT EXISTS vehicles(
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), brand TEXT NOT NULL, plate TEXT NOT NULL DEFAULT '',
  body_type TEXT, weight REAL, volume REAL, loading TEXT NOT NULL DEFAULT '[]', created_at ${TS});
CREATE TABLE IF NOT EXISTS employees(
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
  position TEXT NOT NULL DEFAULT '', license_cats TEXT NOT NULL DEFAULT '', experience INTEGER,
  esutd TEXT NOT NULL DEFAULT 'unknown', esutd_number TEXT NOT NULL DEFAULT '', created_at ${TS});
CREATE TABLE IF NOT EXISTS listings(
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), company_id INTEGER NOT NULL REFERENCES companies(id),
  status TEXT NOT NULL DEFAULT 'active', points TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL,
  brand TEXT NOT NULL DEFAULT '', body_type TEXT, cargo_type TEXT, weight REAL, volume REAL, loading TEXT NOT NULL DEFAULT '[]',
  date_from TEXT NOT NULL, date_to TEXT NOT NULL, pay_terms TEXT NOT NULL DEFAULT '[]', rate REAL, currency TEXT NOT NULL DEFAULT 'KZT',
  description TEXT NOT NULL DEFAULT '', distance_km INTEGER NOT NULL DEFAULT 0, boosted_until TEXT, created_at ${TS}, closed_at TEXT);
CREATE INDEX IF NOT EXISTS listings_kind_status ON listings(kind, status);
CREATE TABLE IF NOT EXISTS marks(
  user_id INTEGER NOT NULL, listing_id INTEGER NOT NULL REFERENCES listings(id), marked INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '', hidden INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id, listing_id));
CREATE TABLE IF NOT EXISTS searches(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, params TEXT NOT NULL, created_at ${TS});
CREATE TABLE IF NOT EXISTS responses(
  id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id), user_id INTEGER NOT NULL REFERENCES users(id),
  company_id INTEGER NOT NULL, message TEXT NOT NULL, price REAL, currency TEXT NOT NULL DEFAULT 'KZT',
  status TEXT NOT NULL DEFAULT 'sent', created_at ${TS});
CREATE TABLE IF NOT EXISTS chats(
  id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id), owner_id INTEGER NOT NULL, peer_id INTEGER NOT NULL,
  created_at ${TS}, UNIQUE(listing_id, owner_id, peer_id));
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id), sender_id INTEGER NOT NULL, text TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0, created_at ${TS});
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
CREATE TABLE IF NOT EXISTS trips(
  id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id), response_id INTEGER,
  customer_user INTEGER NOT NULL, customer_company INTEGER NOT NULL, carrier_user INTEGER NOT NULL, carrier_company INTEGER NOT NULL,
  price REAL, currency TEXT NOT NULL DEFAULT 'KZT', status TEXT NOT NULL DEFAULT 'active', stage TEXT NOT NULL DEFAULT 'planned',
  share_gps INTEGER NOT NULL DEFAULT 0, track_token TEXT NOT NULL UNIQUE, created_at ${TS}, finished_at TEXT);
CREATE TABLE IF NOT EXISTS trip_events(id INTEGER PRIMARY KEY, trip_id INTEGER NOT NULL REFERENCES trips(id), stage TEXT NOT NULL, at ${TS});
CREATE TABLE IF NOT EXISTS positions(id INTEGER PRIMARY KEY, trip_id INTEGER NOT NULL REFERENCES trips(id), lat REAL NOT NULL, lon REAL NOT NULL, speed REAL, at ${TS});
CREATE INDEX IF NOT EXISTS positions_trip ON positions(trip_id, id);
-- точки, накопленные без связи, приходят позже живых: порядок пути и последняя позиция — по времени точки
CREATE INDEX IF NOT EXISTS positions_trip_at ON positions(trip_id, at);
CREATE TABLE IF NOT EXISTS reviews(
  id INTEGER PRIMARY KEY, trip_id INTEGER NOT NULL REFERENCES trips(id), author_user INTEGER NOT NULL, author_company INTEGER NOT NULL,
  target_company INTEGER NOT NULL, rating INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '', created_at ${TS}, UNIQUE(trip_id, author_company));
CREATE TABLE IF NOT EXISTS blacklist(
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), author_user INTEGER NOT NULL, author_company INTEGER NOT NULL,
  reason TEXT NOT NULL, review TEXT NOT NULL DEFAULT '', created_at ${TS}, UNIQUE(company_id, author_company));
CREATE TABLE IF NOT EXISTS jobs(
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), company_id INTEGER NOT NULL,
  title TEXT NOT NULL, city_id TEXT, vehicle TEXT NOT NULL DEFAULT '', license_cats TEXT NOT NULL DEFAULT '', experience INTEGER,
  salary TEXT NOT NULL DEFAULT '', date_from TEXT, description TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', created_at ${TS});
CREATE TABLE IF NOT EXISTS transactions(id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, amount INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at ${TS});

`);

// ---- расширения схемы: новые таблицы и столбцы добавляются без потери данных ----
db.exec(`
CREATE TABLE IF NOT EXISTS invites(
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'manager', created_at ${TS});
CREATE TABLE IF NOT EXISTS listing_views(listing_id INTEGER NOT NULL, user_id INTEGER NOT NULL, day TEXT NOT NULL, PRIMARY KEY(listing_id, user_id, day));
CREATE TABLE IF NOT EXISTS blocks(company_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, created_at ${TS}, PRIMARY KEY(company_id, blocked_id));
CREATE TABLE IF NOT EXISTS partners(company_id INTEGER NOT NULL, partner_id INTEGER NOT NULL, created_at ${TS}, PRIMARY KEY(company_id, partner_id));
CREATE TABLE IF NOT EXISTS complaints(
  id INTEGER PRIMARY KEY, listing_id INTEGER, company_id INTEGER, author_user INTEGER NOT NULL, author_company INTEGER NOT NULL,
  reason TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', created_at ${TS});
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '', is_read INTEGER NOT NULL DEFAULT 0, created_at ${TS});
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);
CREATE TABLE IF NOT EXISTS push_subs(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, endpoint TEXT NOT NULL UNIQUE, keys TEXT NOT NULL, created_at ${TS});
CREATE TABLE IF NOT EXISTS news(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, title_kz TEXT NOT NULL DEFAULT '', body_kz TEXT NOT NULL DEFAULT '',
  title_en TEXT NOT NULL DEFAULT '', body_en TEXT NOT NULL DEFAULT '', created_at ${TS});
CREATE TABLE IF NOT EXISTS feedback(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at ${TS});
CREATE TABLE IF NOT EXISTS route_cache(key TEXT PRIMARY KEY, km INTEGER NOT NULL, geometry TEXT NOT NULL, created_at ${TS});
`);
/** Добавить столбец, если его ещё нет. true — столбец только что добавлен. */
function addColumn(table, column, definition) {
  if (db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}
addColumn('notifications', 'vars', `TEXT NOT NULL DEFAULT '{}'`);
addColumn('users', 'company_role', `TEXT NOT NULL DEFAULT 'owner'`);
addColumn('listings', 'adr_class', 'INTEGER');
addColumn('listings', 'flags', `TEXT NOT NULL DEFAULT '[]'`);
addColumn('listings', 'views', 'INTEGER NOT NULL DEFAULT 0');
addColumn('searches', 'notify', 'INTEGER NOT NULL DEFAULT 0');
// когда сохранённый поиск открывали в последний раз — от этого времени считается «+N новых» (пусто — с создания)
addColumn('searches', 'seen_at', 'TEXT');
addColumn('searches', 'tg', 'INTEGER NOT NULL DEFAULT 0'); // новые объявления по поиску — в Telegram (server/tgfeed.js)
addColumn('companies', 'plan', `TEXT NOT NULL DEFAULT 'free'`);
addColumn('companies', 'plan_until', 'TEXT');
addColumn('companies', 'banned', 'INTEGER NOT NULL DEFAULT 0');
addColumn('companies', 'ban_reason', `TEXT NOT NULL DEFAULT ''`);
addColumn('documents', 'note', `TEXT NOT NULL DEFAULT ''`);
addColumn('feedback', 'reply', `TEXT NOT NULL DEFAULT ''`);
addColumn('feedback', 'replied_at', 'TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS mod_log(id INTEGER PRIMARY KEY, admin_user INTEGER NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at ${TS})`);
addColumn('companies', 'verify_note', `TEXT NOT NULL DEFAULT ''`);
addColumn('companies', 'verify_at', 'TEXT'); // когда отправлена последняя заявка на проверку
// проверена подписью ЭЦП (server/ecp.js): кем подписано — ФИО из сертификата
addColumn('companies', 'verify_method', `TEXT NOT NULL DEFAULT ''`);
addColumn('companies', 'verify_signer', `TEXT NOT NULL DEFAULT ''`);
// образец с пометкой «Пример» (server/samples.js): виден всем, но откликнуться на него нельзя и в счётчики он не идёт
addColumn('companies', 'is_sample', 'INTEGER NOT NULL DEFAULT 0');
addColumn('trips', 'driver_token', 'TEXT');
addColumn('trips', 'fail_reason', `TEXT NOT NULL DEFAULT ''`);
addColumn('trips', 'failed_by', 'INTEGER');
addColumn('trips', 'sim', 'INTEGER NOT NULL DEFAULT 0');
addColumn('blacklist', 'reply', `TEXT NOT NULL DEFAULT ''`);
addColumn('users', 'accepted_terms', 'TEXT');
addColumn('users', 'is_demo', 'INTEGER NOT NULL DEFAULT 0');
// тестовый аккаунт проверяющего из магазина приложений (server/review.js)
addColumn('users', 'is_review', 'INTEGER NOT NULL DEFAULT 0');
addColumn('trips', 'terms', 'TEXT');
addColumn('invites', 'user_id', 'INTEGER');
// чат принадлежит двум компаниям: его видят все их сотрудники
addColumn('chats', 'owner_company', 'INTEGER');
addColumn('chats', 'peer_company', 'INTEGER');
// заявка: сколько машин нужно, точные адреса и время погрузки
addColumn('listings', 'trucks', 'INTEGER NOT NULL DEFAULT 1');
addColumn('listings', 'load_address', `TEXT NOT NULL DEFAULT ''`);
addColumn('listings', 'unload_address', `TEXT NOT NULL DEFAULT ''`);
addColumn('listings', 'load_time', `TEXT NOT NULL DEFAULT ''`);
// кто встретит машину на погрузке и выгрузке: видят только стороны рейса и водитель, в карточке объявления их нет
addColumn('listings', 'load_contact', `TEXT NOT NULL DEFAULT ''`);
addColumn('listings', 'load_phone', `TEXT NOT NULL DEFAULT ''`);
addColumn('listings', 'unload_contact', `TEXT NOT NULL DEFAULT ''`);
addColumn('listings', 'unload_phone', `TEXT NOT NULL DEFAULT ''`);
// отклик: сколько машин предлагают и какая машина из парка
addColumn('responses', 'trucks', 'INTEGER NOT NULL DEFAULT 1');
addColumn('responses', 'vehicle_id', 'INTEGER');
// «под ключ»: перевозчик, логист или экспедитор берёт и перевозку, и растаможку — одна цена за всё
addColumn('responses', 'turnkey', 'INTEGER NOT NULL DEFAULT 0');
// рейс: машина и водитель, которых назначил перевозчик; без подтверждения рейс не начинается
addColumn('trips', 'vehicle_brand', `TEXT NOT NULL DEFAULT ''`);
addColumn('trips', 'plate', `TEXT NOT NULL DEFAULT ''`);
addColumn('trips', 'trailer_plate', `TEXT NOT NULL DEFAULT ''`);
addColumn('trips', 'driver_user', 'INTEGER');
addColumn('trips', 'driver_name', `TEXT NOT NULL DEFAULT ''`);
addColumn('trips', 'driver_phone', `TEXT NOT NULL DEFAULT ''`);
// файлы в чате и рейсе (фото груза, ТТН, CMR, акты): scope = 'chat' | 'trip', ref_id — id чата или рейса
db.exec(`CREATE TABLE IF NOT EXISTS files(
  id INTEGER PRIMARY KEY, scope TEXT NOT NULL, ref_id INTEGER NOT NULL, user_id INTEGER, company_id INTEGER, kind TEXT NOT NULL DEFAULT 'other',
  filename TEXT NOT NULL, mime TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
  by_driver_link INTEGER NOT NULL DEFAULT 0, created_at ${TS});
CREATE INDEX IF NOT EXISTS files_ref ON files(scope, ref_id);`);
addColumn('messages', 'file_id', 'INTEGER');
// Отзыв водителю после рейса: его оставляет заказчик, отзыв о компании-перевозчике остаётся отдельным.
// Водитель узнаётся по номеру телефона: у водителя по ссылке аккаунта может не быть, а при найме номер тот же.
db.exec(`CREATE TABLE IF NOT EXISTS driver_reviews(
  id INTEGER PRIMARY KEY, trip_id INTEGER NOT NULL, author_user INTEGER NOT NULL, author_company INTEGER NOT NULL,
  driver_phone TEXT NOT NULL, driver_name TEXT NOT NULL DEFAULT '', rating INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '', created_at ${TS},
  UNIQUE(trip_id, author_company));
CREATE INDEX IF NOT EXISTS driver_reviews_phone ON driver_reviews(driver_phone);`);
// Каталог услуг: сделки в системе нет (заказчик звонит исполнителю), поэтому отзыв — только после отметки «Работали вместе»,
// которую подтвердил исполнитель. После подтверждения стороны оценивают друг друга, как после рейса.
db.exec(`CREATE TABLE IF NOT EXISTS service_deals(
  id INTEGER PRIMARY KEY, service_id INTEGER NOT NULL, provider_company INTEGER NOT NULL, customer_company INTEGER NOT NULL, customer_user INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', created_at ${TS}, decided_at TEXT, UNIQUE(service_id, customer_company));
CREATE INDEX IF NOT EXISTS service_deals_provider ON service_deals(provider_company, status);
CREATE TABLE IF NOT EXISTS service_reviews(
  id INTEGER PRIMARY KEY, deal_id INTEGER NOT NULL, service_id INTEGER NOT NULL, author_user INTEGER NOT NULL, author_company INTEGER NOT NULL,
  target_company INTEGER NOT NULL, rating INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '', created_at ${TS}, UNIQUE(deal_id, author_company));
CREATE INDEX IF NOT EXISTS service_reviews_service ON service_reviews(service_id);
CREATE INDEX IF NOT EXISTS service_reviews_target ON service_reviews(target_company);`);
// Таможенное оформление по грузу: заказчик выбрал брокера из откликов (статус active). Брокер отмечает «Таможня пройдена» (done),
// заказчик подтверждает (completed; без ответа — сам через 3 дня), после этого стороны оценивают друг друга. Отменить можно до подтверждения.
db.exec(`CREATE TABLE IF NOT EXISTS broker_jobs(
  id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL, response_id INTEGER NOT NULL UNIQUE, customer_company INTEGER NOT NULL, customer_user INTEGER NOT NULL,
  broker_company INTEGER NOT NULL, broker_user INTEGER NOT NULL, price REAL, currency TEXT NOT NULL DEFAULT 'KZT', status TEXT NOT NULL DEFAULT 'active',
  created_at ${TS}, done_at TEXT, completed_at TEXT);
CREATE INDEX IF NOT EXISTS broker_jobs_customer ON broker_jobs(customer_company, status);
CREATE INDEX IF NOT EXISTS broker_jobs_broker ON broker_jobs(broker_company, status);
CREATE INDEX IF NOT EXISTS broker_jobs_listing ON broker_jobs(listing_id);
CREATE TABLE IF NOT EXISTS broker_reviews(
  id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL, author_user INTEGER NOT NULL, author_company INTEGER NOT NULL, target_company INTEGER NOT NULL,
  rating INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '', created_at ${TS}, UNIQUE(job_id, author_company));
CREATE INDEX IF NOT EXISTS broker_reviews_target ON broker_reviews(target_company);`);
// оформление «под ключ»: растаможку делает перевозчик рейса, цена входит в рейс; отзыв — общий, по рейсу
addColumn('broker_jobs', 'trip_id', 'INTEGER');
// оформление «под ключ» ищется по отклику: оно общее для всех рейсов этого отклика (груз на несколько машин)
db.exec('CREATE INDEX IF NOT EXISTS broker_jobs_response ON broker_jobs(response_id)');
// ТТН и путевой лист по рейсу: Ovi заполняет бланк из рейса, компания правит поля перед печатью.
// У каждой стороны рейса своя копия правок: заказчик и перевозчик не переписывают бланк друг другу.
db.exec(`CREATE TABLE IF NOT EXISTS trip_docs(
  trip_id INTEGER NOT NULL, company_id INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', user_id INTEGER, updated_at ${TS},
  PRIMARY KEY(trip_id, company_id, kind))`);
// перегон: что перегнать и какие права нужны; профиль перегонщика у пользователя
addColumn('listings', 'vehicle_kind', 'TEXT');
addColumn('listings', 'licenses', `TEXT NOT NULL DEFAULT '[]'`);
addColumn('users', 'relocator', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'licenses', `TEXT NOT NULL DEFAULT '[]'`);
addColumn('users', 'relocator_city', 'TEXT');
addColumn('users', 'relocator_note', `TEXT NOT NULL DEFAULT ''`);
// платный каталог услуг: перегон, сопровождение негабарита, таможенный брокер. Карточка видна, пока оплачено размещение
db.exec(`CREATE TABLE IF NOT EXISTS services(
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), user_id INTEGER NOT NULL REFERENCES users(id),
  category TEXT NOT NULL, title TEXT NOT NULL, cities TEXT NOT NULL DEFAULT '[]', all_country INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', paid_until TEXT, removed INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0, created_at ${TS});
CREATE INDEX IF NOT EXISTS services_cat ON services(category, paid_until);`);
// крупные заказчики (сети, производители) со своими сайтами заявок — добавляет администратор после договорённости
db.exec(`CREATE TABLE IF NOT EXISTS shippers(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, about TEXT NOT NULL DEFAULT '', cities TEXT NOT NULL DEFAULT '[]', cargo TEXT NOT NULL DEFAULT '[]',
  logo TEXT, visible INTEGER NOT NULL DEFAULT 1, clicks INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0, created_at ${TS})`);
// «Полезные телефоны» (как Helplist на других биржах): тёплые боксы, отогрев, мастера, запчасти по городам — ведёт администратор
db.exec(`CREATE TABLE IF NOT EXISTS helplist(
  id INTEGER PRIMARY KEY, city_id TEXT NOT NULL, category TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at ${TS})`);
db.exec('CREATE INDEX IF NOT EXISTS helplist_city ON helplist(city_id, category)');
// когда человек последний раз заходил — для показателей активности
addColumn('users', 'last_seen', 'TEXT');
// устройства мобильного приложения для push через Firebase (FCM): токен устройства, платформа 'android' | 'ios'
db.exec(`CREATE TABLE IF NOT EXISTS push_devices(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, token TEXT NOT NULL UNIQUE, platform TEXT NOT NULL, created_at ${TS}, updated_at ${TS});
CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices(user_id, updated_at);`);
// когда входом последний раз пользовались: вход действует 30 дней с этого момента, а не со дня входа
addColumn('sessions', 'used_at', 'TEXT');
// Коды входа из SMS. Код привязан к тому, кто его запросил (ticket — cookie `otp` этого устройства), и неверные вводы
// считаются на сам код: посторонний не может ни «сжечь» чужой код, ни закрыть вход по чужому номеру.
// Строки живут двое суток — по ним считаются суточные пределы SMS (на номер, на адрес, на всю площадку).
db.exec(`DROP TABLE IF EXISTS otps;
CREATE TABLE IF NOT EXISTS login_codes(
  ticket TEXT PRIMARY KEY, phone TEXT NOT NULL, code TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  reg_token TEXT, ip TEXT NOT NULL DEFAULT '', known INTEGER NOT NULL DEFAULT 0, created_at ${TS});
CREATE INDEX IF NOT EXISTS login_codes_phone ON login_codes(phone, created_at);
CREATE INDEX IF NOT EXISTS login_codes_created ON login_codes(created_at);
CREATE TABLE IF NOT EXISTS known_devices(token TEXT PRIMARY KEY, phone TEXT NOT NULL, created_at ${TS});
CREATE INDEX IF NOT EXISTS known_devices_phone ON known_devices(phone);`);
// уведомления привязаны к входу, с которого их включили: закрыт вход — на это устройство они больше не приходят
// код входа через бота в Telegram: каким путём ушёл код и метка из ссылки на бота, пока человек не поделился номером
// площадка переименована: Jolda → Timma (20.11.2026) → Ovi (24.11.2026): демо-компания модераторов на уже работающем стенде
db.exec(`UPDATE companies SET name = 'Ovi Модерация' WHERE name IN ('Jolda Модерация', 'Timma Модерация')`);
addColumn('login_codes', 'channel', `TEXT NOT NULL DEFAULT 'sms'`);
addColumn('login_codes', 'tg_start', 'TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS tg_links(phone TEXT PRIMARY KEY, chat_id INTEGER NOT NULL, lang TEXT NOT NULL DEFAULT 'ru', created_at ${TS});
CREATE INDEX IF NOT EXISTS tg_links_chat ON tg_links(chat_id);
CREATE INDEX IF NOT EXISTS login_codes_tg ON login_codes(tg_start) WHERE tg_start IS NOT NULL;`);
addColumn('tg_links', 'used_at', 'TEXT');
// вход через WhatsApp (server/whatsapp.js): метка из готового сообщения, число с экрана, язык и состояние:
// new → pick (ждём число) → ok (можно входить); no — число не совпало, fail — ответить не удалось;
// warned — на метку уже ответили отказом (срок вышел, не тот номер): с верного номера войти ещё можно, второго отказа не будет
for (const c of ['wa_start', 'wa_pick', 'wa_lang', 'wa_state']) addColumn('login_codes', c, 'TEXT');
// устройство и платформа Amplitude того, кто начал вход (server/analytics.js): WhatsApp подтверждает вход без его запроса
for (const c of ['amp_device', 'amp_platform']) addColumn('login_codes', c, 'TEXT');
db.exec(`CREATE INDEX IF NOT EXISTS login_codes_wa ON login_codes(wa_start) WHERE wa_start IS NOT NULL;`);
addColumn('push_subs', 'sid', 'TEXT');
addColumn('push_devices', 'sid', 'TEXT');
// отметки об удалённых аккаунтах с блокировкой или плохой историей (server/departed.js): отпечаток номера или БИН, не сами данные
db.exec(`CREATE TABLE IF NOT EXISTS departed(mark TEXT PRIMARY KEY, company_id INTEGER NOT NULL, banned INTEGER NOT NULL DEFAULT 0, ban_reason TEXT NOT NULL DEFAULT '', created_at ${TS})`);
// служебные отметки сервера между запусками (например, в каком режиме он работал в прошлый раз)
db.exec('CREATE TABLE IF NOT EXISTS app_state(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
// рейсы, созданные до появления подтверждения, считаются подтверждёнными — их не останавливаем
if (addColumn('trips', 'confirmed_at', 'TEXT')) db.exec('UPDATE trips SET confirmed_at = created_at');
// машину на рейс ищут на площадке: объявление логиста и рейс с водителем, найденным по нему, связаны с рейсом заказчика
addColumn('listings', 'parent_trip_id', 'INTEGER');
addColumn('trips', 'parent_trip_id', 'INTEGER');
// рейс без GPS по согласию сторон: перевозчик предлагает (asked), заказчик соглашается (agreed); пусто — GPS обязателен
addColumn('trips', 'no_gps', 'TEXT');
// кузов назначенной машины из парка: в карточке рейса показывается он, а не кузов, который просил заказчик
addColumn('trips', 'vehicle_body', 'TEXT');
// объявление заполнил ИИ-помощник по тексту или фото (server/ai.js), автор проверил и разместил сам
addColumn('listings', 'ai_filled', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE INDEX IF NOT EXISTS listings_parent_trip ON listings(parent_trip_id) WHERE parent_trip_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS trips_parent_trip ON trips(parent_trip_id) WHERE parent_trip_id IS NOT NULL;`);
db.exec(`
UPDATE chats SET owner_company = (SELECT company_id FROM users WHERE id = chats.owner_id) WHERE owner_company IS NULL;
UPDATE chats SET peer_company = (SELECT company_id FROM users WHERE id = chats.peer_id) WHERE peer_company IS NULL;
UPDATE trips SET driver_token = lower(hex(randomblob(14))) WHERE driver_token IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS trips_driver_token ON trips(driver_token);
CREATE INDEX IF NOT EXISTS listings_company ON listings(company_id, status);
CREATE INDEX IF NOT EXISTS responses_listing ON responses(listing_id, status);
CREATE INDEX IF NOT EXISTS trips_listing ON trips(listing_id, status);
CREATE INDEX IF NOT EXISTS trips_driver ON trips(driver_user, status);
-- репутация компании считает её завершённые рейсы и отзывы о ней: без этих индексов каждый пересчёт перебирал все рейсы
-- столько раз, сколько компаний (секунды на 2000 компаний и 20 000 рейсов; с индексами — сотые доли секунды)
CREATE INDEX IF NOT EXISTS trips_customer ON trips(customer_company, status);
CREATE INDEX IF NOT EXISTS trips_carrier ON trips(carrier_company, status);
DROP INDEX IF EXISTS reviews_target;
CREATE INDEX IF NOT EXISTS reviews_target_author ON reviews(target_company, author_company, id);
-- то, что сервер спрашивает на каждом шагу: сотрудники компании, история рейса, чаты и отклики компании
CREATE INDEX IF NOT EXISTS users_company ON users(company_id);
CREATE INDEX IF NOT EXISTS users_admin ON users(is_admin) WHERE is_admin = 1;
CREATE INDEX IF NOT EXISTS users_relocator ON users(relocator) WHERE relocator = 1;
CREATE INDEX IF NOT EXISTS trip_events_trip ON trip_events(trip_id, id);
CREATE INDEX IF NOT EXISTS trips_response ON trips(response_id);
CREATE INDEX IF NOT EXISTS chats_owner ON chats(owner_company);
CREATE INDEX IF NOT EXISTS chats_peer ON chats(peer_company);
CREATE INDEX IF NOT EXISTS responses_company ON responses(company_id, status);
-- отклики «на рассмотрении» — их мало, а спрашивают о них постоянно (значок новых откликов, закрытие объявления)
CREATE INDEX IF NOT EXISTS responses_sent ON responses(listing_id) WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS listings_status_date ON listings(status, date_to);
CREATE INDEX IF NOT EXISTS blacklist_author ON blacklist(author_company);
-- кабинет компании и служебные таблицы
CREATE INDEX IF NOT EXISTS documents_company ON documents(company_id);
CREATE INDEX IF NOT EXISTS vehicles_company ON vehicles(company_id);
CREATE INDEX IF NOT EXISTS employees_company ON employees(company_id);
CREATE INDEX IF NOT EXISTS searches_user ON searches(user_id);
CREATE INDEX IF NOT EXISTS transactions_company ON transactions(company_id, id);
CREATE INDEX IF NOT EXISTS invites_company ON invites(company_id);
CREATE INDEX IF NOT EXISTS feedback_user ON feedback(user_id);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs(user_id);
CREATE INDEX IF NOT EXISTS push_subs_sid ON push_subs(sid);
CREATE INDEX IF NOT EXISTS push_devices_sid ON push_devices(sid);
`);

db.exec(`
DROP VIEW IF EXISTS company_stats;
DROP VIEW IF EXISTS rated_reviews;
DROP VIEW IF EXISTS visible_reviews;
DROP VIEW IF EXISTS visible_service_reviews;
DROP VIEW IF EXISTS visible_broker_reviews;
-- Отзыв по таможенному оформлению — по тому же правилу: оба оставили или прошло 7 дней.
CREATE VIEW visible_broker_reviews AS SELECT r.* FROM broker_reviews r
WHERE EXISTS (SELECT 1 FROM broker_reviews o WHERE o.job_id = r.job_id AND o.author_company = r.target_company)
   OR r.created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days');
-- Отзыв по услуге виден, когда отзыв оставили обе стороны или прошло 7 дней — так же, как по рейсу.
CREATE VIEW visible_service_reviews AS SELECT r.* FROM service_reviews r
WHERE EXISTS (SELECT 1 FROM service_reviews o WHERE o.deal_id = r.deal_id AND o.author_company = r.target_company)
   OR r.created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days');
CREATE VIEW visible_reviews AS SELECT r.* FROM reviews r
WHERE EXISTS (SELECT 1 FROM reviews o WHERE o.trip_id = r.trip_id AND o.author_company = r.target_company)
   OR r.created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days');
-- В рейтинге от каждой компании учитывается один, самый свежий отзыв: серия рейсов между двумя «своими» компаниями его не накручивает.
-- В рейтинг идут только отзывы проверенных компаний: пачка компаний-однодневок его не накрутит и не обрушит.
CREATE VIEW rated_reviews AS SELECT r.* FROM visible_reviews r JOIN companies a ON a.id = r.author_company
WHERE a.verified = 'verified' AND a.banned = 0 AND NOT EXISTS (SELECT 1 FROM visible_reviews n WHERE n.target_company = r.target_company AND n.author_company = r.author_company AND n.id > r.id);
-- Отзыв учитывается в рейтинге, когда отзывы оставили обе стороны рейса или прошло 7 дней:
-- так нельзя ответить оценкой на оценку.
CREATE VIEW company_stats AS SELECT c.id, c.name, c.form, c.kind, c.bin, c.about, c.city_id, c.verified, c.created_at, c.banned, c.is_sample,
  CASE WHEN c.plan = 'pro' AND c.plan_until > strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 1 ELSE 0 END AS pro,
  (SELECT ROUND(AVG(rating), 1) FROM rated_reviews r WHERE r.target_company = c.id) AS rating,
  (SELECT COUNT(*) FROM visible_reviews r WHERE r.target_company = c.id) AS reviews,
  (SELECT COUNT(*) FROM rated_reviews r WHERE r.target_company = c.id) AS reviewers,
  -- два простых подсчёта вместо одного с «или»: каждый идёт по своему индексу при любом состоянии базы.
  -- Компания не бывает заказчиком и перевозчиком в одном рейсе (на своё объявление откликнуться нельзя), так что сумма точна.
  (SELECT COUNT(*) FROM trips t WHERE t.customer_company = c.id AND t.status = 'completed')
    + (SELECT COUNT(*) FROM trips t WHERE t.carrier_company = c.id AND t.status = 'completed') AS trips,
  (SELECT COUNT(*) FROM blacklist b JOIN companies a ON a.id = b.author_company WHERE b.company_id = c.id AND a.verified = 'verified' AND a.banned = 0) AS bl
FROM companies c;
`);

const cache = new Map();
const stmt = (sql) => {
  let s = cache.get(sql);
  if (!s) cache.set(sql, (s = db.prepare(sql)));
  return s;
};
// Версия данных для поиска: растёт при любой записи в объявления, рейсы, компании, отзывы или чёрный список.
// Поиск держит активные объявления в памяти и перечитывает их, только когда версия изменилась.
// Счётчик просмотров объявления на выдачу не влияет и версию не меняет.
let version = 0;
export const dataVersion = () => version;
const TOUCHES = /^\s*(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+(?:listings|trips|companies|reviews|blacklist)\b/i;
const touch = (sql) => {
  if (TOUCHES.test(sql) && !/SET views = views/.test(sql)) version++;
};

/** Все строки. Параметры — позиционные (?) или один объект с именованными (:name). */
export const q = (sql, ...p) => stmt(sql).all(...p);
export const q1 = (sql, ...p) => stmt(sql).get(...p);
export const run = (sql, ...p) => {
  touch(sql);
  return stmt(sql).run(...p);
};
export const insert = (sql, ...p) => {
  touch(sql);
  return Number(stmt(sql).run(...p).lastInsertRowid);
};

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  version++; // транзакция может менять объявления — поиск перечитает их
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
