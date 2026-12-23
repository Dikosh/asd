// Точка входа: API + раздача собранного интерфейса.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, q1, run } from './db.js';
import { DEMO, HttpError, PROD, TILE_ORIGIN, closeStreams, ip, loadUser, publicListings } from './lib.js';
import { cityById } from './geo.js';
import authRoutes, { rateLimit, syncAdmins } from './routes/auth.js';
import listingRoutes, { expireListings } from './routes/listings.js';
import dealRoutes, { autoCompleteTrips } from './routes/deals.js';
import companyRoutes from './routes/company.js';
import extraRoutes from './routes/extras.js';
import relocationRoutes from './routes/relocation.js';
import serviceRoutes from './routes/services.js';
import brokerRoutes, { autoCompleteBrokerJobs } from './routes/brokers.js';
import shipperRoutes from './routes/shippers.js';
import helplistRoutes from './routes/helplist.js';
import aiRoutes from './ai.js';
import assistantRoutes from './assistant.js';
import surveyRoutes from './survey.js';
import { loadRates } from './rates.js';
import { checkHealth, reportFailure } from './health.js';
import { seed } from './seed.js';
import { startTelegram } from './telegram.js';
import { forwardWebhook, handleWebhook, signed, wa } from './whatsapp.js';
import { closeReview } from './review.js';
import { syncSamples } from './samples.js';
import { analyticsOn, flushAnalytics, track } from './analytics.js';

// Что может менять водитель из команды: вести рейс и свои личные настройки. Остальное — сотрудники и владелец.
// По ссылке водителя (/drive/…) право даёт сама ссылка, поэтому вошедшему водителю она тоже доступна.
const DRIVER_WRITE = [/^\/trips\/\d+\/(stage|gps|positions?|files)$/, /^\/drive\/[^/]+\/(stage|gps|positions?|files)$/, /^\/notifications\/read$/, /^\/push\//, /^\/me$/, /^\/auth\//, /^\/feedback$/, /^\/team\/accept$/];
// Что водитель из команды видит: свои рейсы и их файлы, профиль, команду, справочные разделы. Список разрешающий:
// объявления, ставки, отклики, чаты, деньги и всё, что появится позже, для него закрыто, пока не добавлено сюда.
const DRIVER_READ = [
  /^\/(me|meta|events|notifications|news|places|team|jobs|services|shippers|helplist)$/, /^\/trips(\/\d+)?$/, /^\/files\/\d+$/, /^\/companies(\/\d+)?$/,
  /^\/shippers\/\d+\/logo$/, /^\/(jobs|services)\/\d+\/reviews$/, /^\/feedback\/mine$/, /^\/(push|tools|drive|track|public|auth)\//,
];

// адреса загрузки файлов: только здесь тело запроса может быть большим (до 8 МБ)
const UPLOAD_PATHS = /^\/api\/(documents|chats\/\d+\/files|trips\/\d+\/files|drive\/[^/]+\/files|admin\/shippers(\/\d+)?|ai\/(listing|voice))$/;

// Отказы, которые важны для аналитики (server/analytics.js): неудачный вход — по причине, упор в предел — по адресу-шаблону
// (без номеров объявлений). Остальные ошибки проверки — это не поведение, а опечатки, их не пишем.
const LOGIN_PATHS = { '/api/auth/request-code': 'request', '/api/auth/verify': 'verify', '/api/auth/whatsapp': 'whatsapp' };
function trackRefusal(req, err) {
  const path = req.originalUrl.split('?')[0];
  const step = LOGIN_PATHS[path];
  if (step) {
    const via = req.body?.via;
    const method = step === 'whatsapp' ? 'whatsapp' : step === 'request' ? (via === 'telegram' || via === 'whatsapp' ? via : 'sms') : undefined;
    // «число не совпало» и «не удалось ответить» уже записал обработчик сообщений WhatsApp — экран лишь узнаёт об этом
    if (err.code !== 'validation' && err.code !== 'wa_denied' && err.code !== 'wa_failed') track(req, 'Login Failed', { method, step, reason: err.code });
    return;
  }
  // limit, rate_limit — пределы площадки; alert_limit и balance — упор в тариф или баланс (интерес к платному)
  if (req.user && ['limit', 'rate_limit', 'alert_limit', 'balance'].includes(err.code)) {
    track(req, 'Limit Hit', { code: err.code, route: `${req.method} ${req.baseUrl || ''}${req.route?.path || ''}` || 'unknown' });
  }
}

// аналитика сайта (web/src/analytics.ts) отправляет события только на этот адрес Amplitude; выключена — адреса в списке нет
const ANALYTICS_ORIGIN = analyticsOn ? ' https://api2.amplitude.com' : '';

export function createApp() {
  const app = express();
  // Заголовкам X-Forwarded-* верим, только если сервер действительно стоит за прокси (TRUST_PROXY=1).
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // сервер карт должен видеть, с какого сайта идёт запрос (иначе OpenStreetMap отвечает «Access blocked»)
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org ${TILE_ORIGIN}; style-src 'self' 'unsafe-inline'; connect-src 'self'${ANALYTICS_ORIGIN}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
    );
    if (PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  // Кто пришёл и не слишком ли часто — выясняется до разбора тела запроса: иначе большими запросами можно нагружать
  // сервер без входа и поверх предела частоты.
  app.use('/api', loadUser, (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    // общий предел частоты запросов: защищает от перебора и случайных циклов в клиенте
    rateLimit(req.user ? `u:${req.user.id}` : `a:${ip(req)}`, 600, 60_000, 'Слишком много запросов, подождите минуту');
    next();
  });
  // Сообщения WhatsApp от Meta. Подпись считается по телу запроса как есть, поэтому разбор — до общего express.json
  app.get('/api/whatsapp/webhook', (req, res) => {
    const ok = wa.verify && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === wa.verify;
    if (!ok) throw new HttpError(403, 'forbidden', 'Нет доступа');
    res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
  });
  app.post('/api/whatsapp/webhook', express.raw({ type: () => true, limit: '1mb' }), (req, res) => {
    if (!signed(req.body, req.get('x-hub-signature-256'))) throw new HttpError(403, 'forbidden', 'Нет доступа');
    let data;
    try {
      data = JSON.parse(req.body.toString('utf8'));
    } catch {
      throw new HttpError(400, 'bad_json', 'Запрос повреждён — попробуйте ещё раз');
    }
    res.json({ ok: true }); // ответ сразу: иначе Meta присылает то же самое ещё раз
    handleWebhook(data).catch((e) => console.error('[whatsapp]', e));
    forwardWebhook(req.body, req.get('x-hub-signature-256'), data);
  });
  // большое тело запроса нужно только для загрузки файла: вошедшему — до 8 МБ, по ссылке водителя — тоже (право даёт ссылка),
  // и таких загрузок с одного адреса или аккаунта — не больше 20 в минуту
  app.use(UPLOAD_PATHS, (req, _res, next) => {
    if (!req.user && !req.originalUrl.startsWith('/api/drive/')) return next(new HttpError(401, 'unauthorized', 'Требуется вход'));
    rateLimit(req.user ? `up:${req.user.id}` : `up:${ip(req)}`, 20, 60_000, 'Слишком много запросов, подождите минуту');
    next();
  }, express.json({ limit: '8mb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use('/api', (req, res, next) => {
    const u = req.user;
    if (u?.company_role === 'driver') {
      const blocked = !(req.method === 'GET' ? DRIVER_READ : DRIVER_WRITE).some((r) => r.test(req.path));
      if (blocked) return next(new HttpError(403, 'forbidden', 'Водителю это действие недоступно — обратитесь к владельцу компании'));
    }
    next();
  });

  authRoutes(app);
  listingRoutes(app);
  dealRoutes(app);
  companyRoutes(app);
  extraRoutes(app);
  relocationRoutes(app);
  serviceRoutes(app);
  brokerRoutes(app);
  shipperRoutes(app);
  helplistRoutes(app);
  surveyRoutes(app);
  aiRoutes(app);
  assistantRoutes(app);

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'not_found', 'Нет такого метода')));

  // Ссылки водителя (/d/…) и получателя (/t/…) на телефоне с Ovi открываются в приложении, а не в браузере:
  // в приложении GPS идёт и с погашенным экраном. iOS берёт список из apple-app-site-association, Android — из assetlinks.json.
  // Отпечатки ключей Android: ключ загрузки и ключ подписи Google Play (ANDROID_CERT_SHA256 — через запятую, если сменится).
  const IOS_APP_ID = process.env.IOS_APP_ID || 'BZ8254969M.kz.ovi.mobile';
  const ANDROID_PACKAGE = process.env.ANDROID_PACKAGE || 'kz.ovi.app';
  const ANDROID_CERTS = (process.env.ANDROID_CERT_SHA256
    || '0E:A4:D8:63:2A:7B:4D:AA:36:FC:2C:54:76:98:ED:9E:10:4D:CA:58:F6:BD:2C:52:FC:A2:BC:FF:AC:6C:75:4B,' // ключ подписи Google Play (сборки из магазина)
    + '4C:A7:C2:83:FE:C3:E5:CF:C4:2E:3D:51:7B:24:E2:2F:3C:B5:55:3C:32:34:F2:43:27:A3:8C:67:FD:93:8E:BA') // ключ загрузки (свои сборки)
    .split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
  const APP_PATHS = ['/d/*', '/t/*'];
  app.get(['/.well-known/apple-app-site-association', '/apple-app-site-association'], (_req, res) => {
    res.type('application/json').send(JSON.stringify({ applinks: { details: [{ appIDs: [IOS_APP_ID], components: APP_PATHS.map((p) => ({ '/': p })) }] } }));
  });
  app.get('/.well-known/assetlinks.json', (_req, res) => {
    res.type('application/json').send(JSON.stringify([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: ANDROID_CERTS } }]));
  });
  // поисковикам: внутренние разделы и личные ссылки рейсов не индексировать (и без собранного сайта, например в проверке)
  app.get('/robots.txt', (_req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /api/\nDisallow: /cabinet\nDisallow: /t/\nDisallow: /d/\nDisallow: /survey\n'));
  const dist = process.env.WEB_DIST || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web/dist');
  if (fs.existsSync(dist)) {
    // сервис-воркер должен обновляться сразу, остальное можно кэшировать
    app.get(/^\/(t|d)\//, (_req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); });
    app.get('/sw.js', (_req, res) => res.sendFile(path.join(dist, 'sw.js'), { headers: { 'Cache-Control': 'no-cache' } }));
    // файлы сборки названы по содержимому — их можно хранить долго; отсутствующий файл сборки — это 404, а не главная
    // страница вместо скрипта (после обновления у открытой вкладки иначе получалась белая страница без объяснений)
    // dist.prev — сборка до последнего обновления (её оставляет установщик): вкладка, открытая до обновления, догружает оттуда свои файлы
    const assets = { index: false, immutable: true, maxAge: '30d' };
    app.use('/assets', express.static(path.join(dist, 'assets'), assets), express.static(path.join(`${dist}.prev`, 'assets'), assets), (_req, res) => res.status(404).type('text/plain').send('Not found'));
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    const page = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    // файла нет (favicon.ico, og-image.png, старая ссылка на картинку) — 404, а не страница сайта вместо картинки
    app.get(/\.[a-z0-9]{2,5}$/i, (_req, res) => res.status(404).type('text/plain').send('Not found'));
    app.get(/.*/, (req, res) => {
      // ссылка на объявление в мессенджере: в предпросмотре — маршрут и ставка, а не общий заголовок сайта
      const id = /^\/listing\/(\d{1,12})$/.exec(req.path)?.[1];
      let l;
      // тот же предел, что у объявлений для гостей: перебором адресов объявления не собрать. Сверх него — обычная страница
      try {
        if (id) {
          rateLimit('pub:' + ip(req), 60, 60_000);
          [l] = publicListings(Number(id));
        }
      } catch { /* предел исчерпан — страница без предпросмотра */ }
      res.set('Cache-Control', 'no-cache').type('html').send(l ? withPreview(page, l, req.hostname) : withSiteTags(page, req.hostname));
    });
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (res.headersSent) return res.destroy();
    if (err instanceof HttpError) {
      trackRefusal(_req, err);
      return res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
    }
    // большое тело на адресах загрузки — это файл больше допустимого: так и говорим
    if (err.type === 'entity.too.large') return res.status(413).json(UPLOAD_PATHS.test(_req.originalUrl.split('?')[0]) ? { error: 'file_size', message: 'Файл больше 5 МБ' } : { error: 'too_large', message: 'Слишком большой запрос' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json', message: 'Запрос повреждён — попробуйте ещё раз' });
    // прочие ошибки разбора запроса (кодировка, обрыв, неверный адрес) — это ошибка клиента, а не сервера
    if (err.status >= 400 && err.status < 500 && !err.code?.startsWith?.('SQLITE')) return res.status(400).json({ error: 'bad_request', message: 'Запрос повреждён — попробуйте ещё раз' });
    console.error(err);
    reportFailure(err);
    res.status(500).json({ error: 'internal', message: 'Внутренняя ошибка сервера' });
  });
  return app;
}

const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Страница с заголовком объявления для предпросмотра ссылки. Тексты по-русски: робот мессенджера языка не сообщает. */
export function withPreview(page, l, host) {
  const city = (id) => cityById.get(id)?.ru || '';
  const day = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
  const kind = { cargo: 'Груз', truck: 'Машина', relocation: 'Перегон' }[l.kind] || 'Объявление';
  const title = `${kind}: ${city(l.points[0])} → ${city(l.points[l.points.length - 1])}`;
  const text = [
    l.weight && `${l.weight} т`,
    l.volume && `${l.volume} м³`,
    l.distanceKm && `${l.distanceKm} км`,
    l.rate && `${String(l.rate).replace(/\B(?=(\d{3})+$)/g, ' ')} ${l.currency === 'KZT' ? '₸' : l.currency}`,
    l.dateFrom === l.dateTo ? day(l.dateFrom) : `${day(l.dateFrom)}–${day(l.dateTo)}`,
  ].filter(Boolean).join(' · ');
  const tags = [
    `<title>${esc(title)} — Ovi</title>`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Ovi" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(text)}. Контакты и отклик — после входа в Ovi" />`,
    `<meta property="og:url" content="https://${esc(host)}/listing/${l.id}" />`,
    `<meta property="og:image" content="https://${esc(host)}/icon-512.png" />`,
  ].join('\n    ');
  return page.replace(/<title>[^<]*<\/title>/, tags);
}

/** Предпросмотр ссылки на сайт (главная, разделы) в мессенджере: название, описание и значок, а не голый адрес. */
export function withSiteTags(page, host) {
  const tags = [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Ovi" />`,
    `<meta property="og:title" content="Ovi — биржа грузов и транспорта" />`,
    `<meta property="og:description" content="Грузы и машины по Казахстану и международным направлениям, отклики, GPS-рейсы и проверка компаний" />`,
    `<meta property="og:image" content="https://${esc(host)}/icon-512.png" />`,
  ].join('\n    ');
  return page.replace('</title>', `</title>\n    ${tags}`);
}

/** Фоновые работы: истёкшие объявления, зависшие рейсы, старые сессии, курсы валют. */
export function housekeeping() {
  try {
    expireListings();
    autoCompleteTrips();
    autoCompleteBrokerJobs();
    syncSamples(); // образцам «Пример» продлеваем сроки
    run(`DELETE FROM sessions WHERE COALESCE(used_at, created_at) < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')`);
    run(`DELETE FROM login_codes WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 days')`);
    // вход истёк сам — уведомления на его устройство тоже прекращаются
    for (const table of ['push_subs', 'push_devices']) run(`DELETE FROM ${table} WHERE sid IS NOT NULL AND sid NOT IN (SELECT token FROM sessions)`);
    run(`DELETE FROM invites WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-14 days')`);
    // связка номера с чатом Telegram, которой полгода не входили: номер мог сменить владельца — пусть подтвердит заново
    // связка, по которой идёт рассылка объявлений (server/tgfeed.js), пользуется — её не снимаем
    run(`DELETE FROM tg_links WHERE COALESCE(used_at, created_at) < strftime('%Y-%m-%dT%H:%M:%fZ','now','-180 days')
         AND NOT EXISTS (SELECT 1 FROM searches s JOIN users u ON u.id = s.user_id WHERE s.tg = 1 AND u.phone = tg_links.phone)`);
    run(`DELETE FROM route_cache WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days')`);
    // отметка об удалённом аккаунте с плохой историей (не с блокировкой) живёт год
    run(`DELETE FROM departed WHERE banned = 0 AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-365 days')`);
    // на боевом сервере — присмотр за резервными копиями и местом на диске
    if (PROD) checkHealth();
  } catch (e) {
    console.error('[housekeeping]', e);
  }
  loadRates();
}

/**
 * Переход из демо-режима в боевой. В демо код входа виден на экране, поэтому под любым номером мог войти кто угодно.
 * При первом запуске без демо закрываем все входы, открытые за время демо, и отвязываем устройства от уведомлений:
 * каждый входит заново, уже по коду из SMS.
 */
export function demoBase() {
  const prev = q1(`SELECT value FROM app_state WHERE key = 'demo'`)?.value;
  // база старше этой отметки: если в ней есть демо-пользователи, значит демо включали
  return prev === undefined ? !!q1('SELECT 1 FROM users WHERE is_demo = 1 LIMIT 1') : prev === '1';
}
export function leaveDemoMode() {
  const wasDemo = demoBase();
  if (!DEMO && wasDemo) {
    for (const table of ['sessions', 'login_codes', 'known_devices', 'push_subs', 'push_devices']) run(`DELETE FROM ${table}`);
    console.warn('Демо-режим выключен: все входы, открытые во время демо, закрыты. Демо-аккаунты больше не действуют.');
  }
  run(`INSERT INTO app_state(key, value) VALUES('demo', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, DEMO ? '1' : '0');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // демо открывает вход под любым номером и под администратором — на сервере в интернете только с явным подтверждением
  if (DEMO && PROD && process.env.DEMO_CONFIRM !== '1') {
    console.error('Сервер не запущен: включён демо-режим (DEMO_MODE=1) на боевом сервере. В демо любой посетитель входит под любым номером и как администратор.\n'
      + 'Для настоящих пользователей уберите DEMO_MODE. Если это стенд для показа, подтвердите: DEMO_CONFIRM=1.');
    process.exit(1);
  }
  if (DEMO && PROD) console.warn('ВНИМАНИЕ: демо-режим на сервере в боевой конфигурации — вход под любой ролью открыт всем. Только для показа.');
  // В демо любой посетитель мог стать администратором и выдать кому угодно «проверено», баланс и тариф. Такую базу
  // боевой не делаем: настоящие пользователи начинают с чистой. Установщик при выключении демо сам убирает её в архив.
  if (!DEMO && PROD && demoBase() && process.env.DEMO_DATA_KEEP !== '1') {
    console.error('Сервер не запущен: база создана в демо-режиме, а демо выключено. В ней остались компании, проверки, балансы и объявления, '
      + 'сделанные когда угодно и кем угодно. Уберите базу демо-стенда (папка данных) и запустите с чистой. '
      + 'Оставить её осознанно: DEMO_DATA_KEEP=1.');
    process.exit(1);
  }
  leaveDemoMode();
  syncAdmins();
  closeReview();
  syncSamples();
  if (DEMO && !q1('SELECT 1 FROM users LIMIT 1')) seed();
  const port = Number(process.env.PORT || 3000);
  housekeeping();
  setInterval(housekeeping, 15 * 60_000).unref();
  // HOST=127.0.0.1 (так ставит установщик): программа принимает соединения только от веб-сервера на той же машине
  const server = createApp().listen(port, process.env.HOST || undefined);
  server.on('listening', () => console.log(`Ovi: http://localhost:${port}${DEMO ? ' (демо-режим)' : ''}`));
  startTelegram(); // бот с кодами входа; без TELEGRAM_BOT_TOKEN ничего не делает
  server.on('error', (e) => {
    console.error(`Не удалось запустить сервер на порту ${port}: ${e.code === 'EADDRINUSE' ? 'порт занят' : e.message}`);
    process.exit(1);
  });
  // Остановка (обновление, перезагрузка сервера): новые соединения не принимаются, начатые запросы успевают завершиться,
  // потоки событий закрываются, база закрывается чисто. Не уложились в четыре секунды — выходим как есть.
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    const exit = () => {
      try { db.close(); } catch { /* база уже закрыта */ }
      process.exit(0);
    };
    server.close(() => flushAnalytics().finally(exit));
    closeStreams();
    server.closeIdleConnections();
    setTimeout(exit, 4000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  // необработанная ошибка в одном запросе не должна останавливать сервер для всех
  process.on('uncaughtException', (e) => { console.error('[uncaught]', e); reportFailure(e); });
  process.on('unhandledRejection', (e) => { console.error('[unhandled]', e); reportFailure(e); });
}
