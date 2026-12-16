// Рассылка новых объявлений по сохранённому поиску в Telegram (server/tgfeed.js): каждое подходящее объявление —
// отдельным сообщением с телефоном, привязка через бота, /stop, скрытый номер, удалённый бот, предел подписок.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-tgfeed-'));
process.env.DEMO_MODE = '1';
delete process.env.OSRM_URL;
delete process.env.FCM_SERVICE_ACCOUNT;
process.env.TELEGRAM_BOT_TOKEN = '123:test';
process.env.TELEGRAM_BOT_NAME = 'OviTestBot';
const { createApp } = await import('../server/index.js');
const { seed } = await import('../server/seed.js');
const { q1, run } = await import('../server/db.js');
const telegram = await import('../server/telegram.js');
const feed = await import('../server/tgfeed.js');

const sent = [];
const bot = http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  const reply = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  if (body.chat_id === 403) return reply(403, { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' });
  sent.push(body);
  reply(200, { ok: true, result: { message_id: sent.length } });
});

let server;
let base;
before(async () => {
  seed();
  server = createApp().listen(0);
  bot.listen(0);
  await Promise.all([server, bot].map((s) => new Promise((r) => s.once('listening', r))));
  base = `http://127.0.0.1:${server.address().port}`;
  telegram.tg.api = `http://127.0.0.1:${bot.address().port}`;
});
after(() => {
  server.close();
  bot.close();
});

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const ok = async (method, url, body) => {
    const r = await call(method, url, body);
    assert.ok(r.status < 300, `${method} ${url} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  return { call, get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b), patch: (u, b) => ok('PATCH', u, b) };
}
async function demo(role) {
  const c = client();
  c.me = await c.post('/api/auth/demo', { role });
  return c;
}
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const cargo = (over = {}) => ({
  kind: 'cargo', points: ['oral', 'samara'], bodyType: 'tent', cargoType: 'building', weight: 20, volume: 82, loading: ['rear'],
  dateFrom: day(1), dateTo: day(3), payTerms: ['card'], rate: 450000, currency: 'KZT', ...over,
});
const msg = (chat, extra, lang = 'ru') => ({ update_id: 1, message: { message_id: 1, chat: { id: chat, type: 'private' }, from: { id: chat, is_bot: false, first_name: 'Т', language_code: lang }, ...extra } });

test('галочка «В Telegram»: ссылка на бота, привязка номера, каждый подходящий груз — сообщением с телефоном', async () => {
  const carrier = await demo('carrier');
  const customer = await demo('customer');
  const phone = carrier.me.user.phone;
  // свободное место под подписку: у демо-перевозчика часть подписок уже есть
  run('UPDATE searches SET notify = 0, tg = 0 WHERE user_id = ?', carrier.me.user.id);

  const s = await carrier.post('/api/searches', { kind: 'cargo', name: 'Уральск, тент', params: { from: 'oral', body: 'tent' }, tg: true });
  assert.equal(s.tg, true);
  assert.deepEqual(s.telegram, { linked: false, url: 'https://t.me/OviTestBot?start=feed' }, 'чат ещё не привязан — клиент показывает ссылку на бота');

  // человек открыл бота по ссылке и поделился номером
  sent.length = 0;
  await telegram.handleUpdate(msg(7001, { text: '/start feed' }));
  assert.match(sent[0].text, /Поделиться номером/);
  await telegram.handleUpdate(msg(7001, { contact: { phone_number: phone, user_id: 7001 } }));
  assert.match(sent[1].text, /Новые объявления по вашим сохранённым поискам будут приходить в этот чат/);
  assert.equal(q1('SELECT chat_id AS c FROM tg_links WHERE phone = ?', phone).c, 7001);
  assert.equal((await carrier.patch(`/api/searches/${s.id}`, { tg: true })).telegram.linked, true);

  sent.length = 0;
  await customer.post('/api/listings', cargo({ bodyType: 'ref' }));
  const a = await customer.post('/api/listings', cargo());
  const b = await customer.post('/api/listings', cargo({ points: ['oral', 'aktobe'], rate: null }));
  await feed.feedIdle();
  // рефрижератор не подходит; оба тента — отдельными сообщениями, без часового предела, как у push
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map((m) => m.chat_id), [7001, 7001]);
  const [m1, m2] = sent;
  assert.equal(m1.parse_mode, 'HTML');
  assert.match(m1.text, /^<b>Новый груз<\/b> · по поиску «Уральск, тент»\n<b>Уральск → Самара<\/b>/);
  assert.match(m1.text, /Тент · Стройматериалы|Тент/);
  assert.match(m1.text, /20 т · 82 м³/);
  assert.match(m1.text, /450 000 ₸/);
  assert.match(m1.text, new RegExp(`☎ <b>\\${customer.me.user.phone}</b>`), 'телефон заказчика в сообщении');
  assert.match(m1.text, new RegExp(`href="https://ovi.kz/listing/${a.id}"`));
  assert.match(m1.text, /Выключить рассылку: \/stop/);
  assert.match(m2.text, /Ставка договорная/);
  assert.match(m2.text, new RegExp(`/listing/${b.id}`));
  // телефон в Telegram — это открытая карточка: идёт в счёт предела контактов, повтор — без счёта
  const list = await carrier.get('/api/searches');
  assert.equal(list.find((x) => x.id === s.id).tg, true);
});

test('скрытый номер автора в сообщение не попадает', async () => {
  const carrier = await demo('carrier');
  const customer = await demo('customer');
  await customer.patch('/api/me', { settings: { showPhone: false } });
  sent.length = 0;
  await customer.post('/api/listings', cargo({ points: ['oral', 'atyrau'] }));
  await feed.feedIdle();
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].text.includes(customer.me.user.phone));
  assert.match(sent[0].text, /Телефон — в карточке объявления/);
  await customer.patch('/api/me', { settings: { showPhone: true } });
  assert.ok(carrier.me);
});

test('язык сообщения — язык человека в Ovi', async () => {
  const carrier = await demo('carrier');
  const customer = await demo('customer');
  await carrier.patch('/api/me', { settings: { lang: 'kz' } });
  sent.length = 0;
  await customer.post('/api/listings', cargo({ points: ['oral', 'atyrau'], dateFrom: day(2) }));
  await feed.feedIdle();
  assert.match(sent[0].text, /^<b>Жаңа жүк<\/b> · «Уральск, тент» іздеуі бойынша/);
  await carrier.patch('/api/me', { settings: { lang: 'ru' } });
});

test('/stop в боте выключает рассылку у всех поисков; удалённый бот снимает связку и галочки', async () => {
  const carrier = await demo('carrier');
  const customer = await demo('customer');
  sent.length = 0;
  await telegram.handleUpdate(msg(7001, { text: '/stop' }));
  assert.match(sent[0].text, /Рассылка выключена/);
  assert.equal(q1('SELECT COUNT(*) AS n FROM searches WHERE user_id = ? AND tg = 1', carrier.me.user.id).n, 0);
  sent.length = 0;
  await customer.post('/api/listings', cargo({ points: ['oral', 'atyrau'], dateFrom: day(3), dateTo: day(6) }));
  await feed.feedIdle();
  assert.equal(sent.length, 0, 'после /stop сообщений нет');

  // бот заблокирован: первая же неудачная отправка снимает связку и галочки
  const s = (await carrier.get('/api/searches')).find((x) => x.name === 'Уральск, тент');
  await carrier.patch(`/api/searches/${s.id}`, { tg: true });
  run('UPDATE tg_links SET chat_id = 403 WHERE phone = ?', carrier.me.user.phone);
  await customer.post('/api/listings', cargo({ points: ['oral', 'atyrau'], dateFrom: day(4), dateTo: day(7) }));
  await feed.feedIdle();
  assert.equal(q1('SELECT 1 AS x FROM tg_links WHERE phone = ?', carrier.me.user.phone), undefined);
  assert.equal(q1('SELECT tg FROM searches WHERE id = ?', s.id).tg, 0);
});

test('Telegram и push — одна подписка в пределе тарифа; без бота галочку не включить', async () => {
  const carrier = await demo('carrier');
  run('UPDATE searches SET notify = 0, tg = 0 WHERE user_id = ?', carrier.me.user.id);
  for (const name of ['a', 'b']) await carrier.post('/api/searches', { kind: 'cargo', name, params: { from: 'astana' }, notify: true, tg: true });
  await carrier.post('/api/searches', { kind: 'cargo', name: 'c', params: { from: 'astana' }, tg: true });
  const over = await carrier.call('POST', '/api/searches', { kind: 'cargo', name: 'd', params: { from: 'astana' }, tg: true });
  assert.deepEqual([over.status, over.data.error], [402, 'alert_limit']);
  // у поиска уже есть push — добавить ему Telegram можно и на пределе
  const a = (await carrier.get('/api/searches')).find((x) => x.name === 'a');
  assert.equal((await carrier.call('PATCH', `/api/searches/${a.id}`, { notify: false })).status, 200);
  assert.equal((await carrier.call('PATCH', `/api/searches/${a.id}`, {})).status, 400);

  const token = telegram.tg.token;
  telegram.tg.token = '';
  const off = await carrier.call('POST', '/api/searches', { kind: 'cargo', name: 'e', params: {}, tg: true });
  assert.deepEqual([off.status, off.data.error], [503, 'telegram_off']);
  telegram.tg.token = token;
});
