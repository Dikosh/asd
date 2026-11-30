// Гость и ссылки: объявление по присланной ссылке (без контактов), предпросмотр в мессенджере, файлы сборки после
// обновления, повторная регистрация того же номера, предел телефонов в разделе «Работа», рейсы водителя после
// перехода в другую компанию, остановка сервера.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-public-'));
process.env.DEMO_MODE = '1';
// сборка сайта: нынешняя и прежняя (её оставляет установщик при обновлении)
const dist = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-dist-')), 'dist');
fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
fs.mkdirSync(path.join(`${dist}.prev`, 'assets'), { recursive: true });
fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><head><title>Ovi</title></head><body><div id="root"></div></body></html>');
fs.writeFileSync(path.join(dist, 'assets', 'index-new.js'), 'console.log("new")');
fs.writeFileSync(path.join(`${dist}.prev`, 'assets', 'index-old.js'), 'console.log("old")');
process.env.WEB_DIST = dist;
const { createApp, withPreview } = await import('../server/index.js');
const { q, q1, run, insert } = await import('../server/db.js');
const { resetContacts, JOB_CONTACTS_DAY } = await import('../server/contacts.js');
const { closeStreams } = await import('../server/lib.js');

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { closeStreams(); server.close(); server.closeAllConnections(); });

function client() {
  const c = { cookie: '' };
  c.call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: c.cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) c.cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const ok = async (method, url, body) => {
    const r = await c.call(method, url, body);
    assert.ok(r.status < 300, `${method} ${url} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  return Object.assign(c, { get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b) });
}
async function signIn(phone, reg) {
  const c = client();
  const { devCode } = await c.post('/api/auth/request-code', { phone });
  const v = await c.post('/api/auth/verify', { phone, code: devCode });
  const me = v.registered ? v : await c.post('/api/auth/register', { regToken: v.regToken, accept: true, ...reg });
  return Object.assign(c, { me });
}
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const guest = (url) => fetch(base + url);

test('объявление по ссылке: гость видит маршрут и ставку, но не контакты; закрытое и несуществующее — 404', async () => {
  const customer = await signIn('+77063300001', { name: 'Заказчик', companyName: 'Ссылка Груз', companyForm: 'ТОО', role: 'customer' });
  const { id } = await customer.post('/api/listings', { kind: 'cargo', points: ['shymkent', 'almaty'], weight: 12, rate: 450000, dateFrom: day(0), dateTo: day(3), contactName: 'Секретный Контакт' });

  const res = await guest(`/api/public/listings/${id}`);
  assert.equal(res.status, 200);
  const l = await res.json();
  assert.deepEqual(Object.keys(l).sort(), ['bodyType', 'cargoType', 'currency', 'dateFrom', 'dateTo', 'distanceKm', 'id', 'kind', 'points', 'rate', 'volume', 'weight'], 'только безопасные поля');
  assert.deepEqual(l.points, ['shymkent', 'almaty']);
  assert.equal(l.rate, 450000);
  assert.doesNotMatch(JSON.stringify(l), /7706330|Секретный|Ссылка Груз/);

  for (const bad of ['999999', 'abc', '1e3', `${id}x`, '-1']) assert.equal((await guest(`/api/public/listings/${bad}`)).status, 404, bad);

  // предпросмотр ссылки в мессенджере: маршрут и ставка вместо общего заголовка; посторонние страницы — как были
  const html = await (await guest(`/listing/${id}`)).text();
  assert.match(html, /<title>Груз: Шымкент → Алматы — Ovi<\/title>/);
  assert.match(html, /og:description" content="12 т[^"]*450 000 ₸/);
  assert.match(html, new RegExp(`og:url" content="https://127\\.0\\.0\\.1/listing/${id}"`));
  assert.doesNotMatch(html, /7706330|Секретный|Ссылка Груз/);
  for (const url of ['/listing/999999', '/cabinet', '/'])
    assert.match(await (await guest(url)).text(), /<title>Ovi<\/title>/, url);

  run(`UPDATE listings SET status = 'closed' WHERE id = ?`, id);
  assert.equal((await guest(`/api/public/listings/${id}`)).status, 404);
  assert.match(await (await guest(`/listing/${id}`)).text(), /<title>Ovi<\/title>/, 'закрытое объявление в предпросмотр не попадает');
});

test('предпросмотр: чужой текст в адресе сайта не становится разметкой', () => {
  const page = '<html><head><title>Ovi</title></head></html>';
  const out = withPreview(page, { id: 5, kind: 'truck', points: ['almaty', 'astana'], weight: null, volume: null, distanceKm: null, rate: null, currency: 'KZT', dateFrom: '2026-12-01', dateTo: '2026-12-01' }, 'x"><script>alert(1)</script>');
  assert.doesNotMatch(out, /<script>/);
  assert.match(out, /<title>Машина: Алматы → Астана — Ovi<\/title>/);
  assert.match(out, /og:description" content="01\.12\. Контакты/);
});

test('файлы сборки: новые и прежние отдаются надолго, отсутствующий — 404, а не главная страница', async () => {
  for (const f of ['index-new.js', 'index-old.js']) {
    const res = await guest(`/assets/${f}`);
    assert.equal(res.status, 200, f);
    assert.match(res.headers.get('cache-control'), /immutable/, f);
    assert.match(await res.text(), /console\.log/);
  }
  const gone = await guest('/assets/index-gone.js');
  assert.equal(gone.status, 404);
  assert.doesNotMatch(await gone.text(), /<html/);
  assert.match((await guest('/')).headers.get('cache-control'), /no-cache/, 'сама страница не кэшируется — обновление видно сразу');
});

test('номер уже зарегистрирован по другому подтверждению — понятный отказ, а не сбой', async () => {
  const phone = '+77063300010';
  const reg = { accept: true, name: 'Две Вкладки', companyName: 'Вкладки', companyForm: 'ИП', role: 'carrier' };
  const a = client();
  const va = await a.post('/api/auth/verify', { phone, code: (await a.post('/api/auth/request-code', { phone })).devCode });
  // пока первая вкладка думает, номер зарегистрировали (вторая вкладка, второй телефон)
  const company = insert('INSERT INTO companies(name, form, kind) VALUES(?, ?, ?)', 'Вкладки', 'ИП', 'carrier');
  insert('INSERT INTO users(phone, name, email, role, company_id) VALUES(?, ?, ?, ?, ?)', phone, 'Две Вкладки', '', 'carrier', company);
  const r = await a.call('POST', '/api/auth/register', { regToken: va.regToken, ...reg });
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.equal(r.data.error, 'exists');
  assert.equal(q1('SELECT COUNT(*) AS n FROM users WHERE phone = ?', phone).n, 1);
});

test('раздел «Работа»: в списке телефоны — в пределах дневного счёта, дальше номер открывается кнопкой; свои и своей компании видны всегда', async () => {
  const hr = await signIn('+77063300020', { name: 'Кадровик', companyName: 'Много Вакансий', companyForm: 'ТОО', role: 'carrier' });
  const seeker = await signIn('+77063300021', { name: 'Соискатель', companyName: 'Ищу Работу', companyForm: 'ИП', role: 'carrier' });
  await hr.post('/api/team/invite', { phone: '+77063300022', role: 'manager' });
  const mate = await signIn('+77063300022', { name: 'Коллега Кадровика', joinInvite: true });
  const total = JOB_CONTACTS_DAY + 15;
  for (let i = 0; i < total; i++)
    insert('INSERT INTO jobs(kind, user_id, company_id, title, city_id, phone) VALUES(?, ?, ?, ?, ?, ?)', 'vacancy', hr.me.user.id, hr.me.company.id, `Водитель ${i}`, 'almaty', '+77063300020');
  await seeker.post('/api/jobs', { kind: 'vacancy', title: 'Своё объявление', cityId: 'almaty' });
  resetContacts();

  const first = await seeker.get('/api/jobs?kind=vacancy');
  const foreign = first.filter((j) => !j.mine);
  assert.equal(foreign.length, total);
  assert.equal(foreign.filter((j) => j.phone).length, JOB_CONTACTS_DAY, 'телефонов — ровно предел');
  assert.ok(foreign.every((j) => !!j.phone !== j.phoneHidden), 'номер либо показан, либо помечен скрытым');
  assert.ok(first.find((j) => j.mine).phone, 'своё объявление — с телефоном');
  // повторный запрос показывает те же номера, новых не добавляет
  const again = (await seeker.get('/api/jobs?kind=vacancy')).filter((j) => !j.mine && j.phone).map((j) => j.id);
  assert.deepEqual(again, foreign.filter((j) => j.phone).map((j) => j.id));
  // скрытый номер открывается кнопкой — и после этого виден в списке
  const hidden = foreign.find((j) => j.phoneHidden);
  assert.equal((await seeker.post(`/api/jobs/${hidden.id}/phone`)).phone, '+77063300020');
  assert.ok((await seeker.get('/api/jobs?kind=vacancy')).find((j) => j.id === hidden.id).phone);
  assert.equal((await seeker.call('POST', '/api/jobs/999999/phone')).status, 404);
  // автор и его коллега по компании видят все свои, счёт на них не тратится
  assert.equal((await hr.get('/api/jobs?kind=vacancy')).filter((j) => j.mine && j.phone).length, total);
  assert.equal((await mate.get('/api/jobs?kind=vacancy')).filter((j) => j.companyId === hr.me.company.id && j.phone).length, total);
  resetContacts();
});

test('пачка точек GPS с телефона, у которого спешат или отстают часы, не теряется', async () => {
  const customer = await signIn('+77063300050', { name: 'Заказчик', companyName: 'Груз Часы', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn('+77063300051', { name: 'Перевозчик', companyName: 'Авто Часы', companyForm: 'ТОО', role: 'carrier' });
  const { id } = await customer.post('/api/listings', { kind: 'cargo', points: ['almaty', 'taraz'], weight: 10, dateFrom: day(0), dateTo: day(3) });
  const r = await carrier.post(`/api/listings/${id}/responses`, { message: 'Беру' });
  const { tripId } = await customer.post(`/api/responses/${r.id}/accept`);
  await carrier.post(`/api/trips/${tripId}/assign`, { brand: 'MAN', plate: '123 ABC 02', driverName: 'Водитель', driverPhone: '+77010000001' });
  await carrier.post(`/api/trips/${tripId}/gps`, { share: true });
  // часы телефона спешат на 10 минут: без поправки сервер отбросил бы все точки как «из будущего»
  const fast = 10 * 60_000;
  const at = (secAgo, skew) => new Date(Date.now() + skew - secAgo * 1000).toISOString();
  const ahead = await carrier.post(`/api/trips/${tripId}/positions`, { now: at(0, fast), points: [{ lat: 43.25, lon: 76.9, at: at(120, fast) }, { lat: 43.26, lon: 76.88, at: at(60, fast) }] });
  assert.equal(ahead.saved, 2);
  // те же часы без подсказки `now` (прежнее приложение) — поведение прежнее: точки из будущего не принимаются
  assert.equal((await carrier.post(`/api/trips/${tripId}/positions`, { points: [{ lat: 43.27, lon: 76.86, at: at(0, fast) }] })).saved, 0);
  // часы отстают на 10 минут: точки ложатся после уже записанных, а не «в прошлое»
  const behind = await carrier.post(`/api/trips/${tripId}/positions`, { now: at(0, -fast), points: [{ lat: 43.27, lon: 76.86, at: at(20, -fast) }] });
  assert.equal(behind.saved, 1);
  const stored = q('SELECT at FROM positions WHERE trip_id = ? ORDER BY id', tripId).map((p) => Date.parse(p.at));
  assert.equal(stored.length, 3);
  assert.ok(stored.every((ms) => Math.abs(Date.now() - ms) < 130_000), 'время точек — по часам сервера');
  assert.deepEqual(stored, [...stored].sort((x, y) => x - y));
});

test('шестая вкладка: самой старой сообщается, что поток у неё забрали, — она не переподключается по кругу', async () => {
  const user = await signIn('+77063300060', { name: 'Много Вкладок', companyName: 'Вкладки Шесть', companyForm: 'ИП', role: 'carrier' });
  const open = async () => {
    const res = await fetch(`${base}/api/events`, { headers: { Cookie: user.cookie } });
    const reader = res.body.getReader();
    await reader.read();
    return reader;
  };
  const tabs = [];
  for (let i = 0; i < 5; i++) tabs.push(await open());
  await open();
  let text = '';
  for (let i = 0; i < 5; i++) {
    const { value, done } = await tabs[0].read();
    if (value) text += new TextDecoder().decode(value);
    if (done) break;
  }
  assert.match(text, /event: replaced/);
});

test('водитель перешёл в другую компанию — рейсы прежней в его списке не остаются', async () => {
  const customer = await signIn('+77063300030', { name: 'Заказчик', companyName: 'Груз Переход', companyForm: 'ТОО', role: 'customer' });
  const owner = await signIn('+77063300031', { name: 'Владелец', companyName: 'Парк Переход', companyForm: 'ТОО', role: 'carrier' });
  const other = await signIn('+77063300033', { name: 'Другой', companyName: 'Новый Парк', companyForm: 'ТОО', role: 'carrier' });
  await owner.post('/api/team/invite', { phone: '+77063300032', role: 'driver' });
  const driver = await signIn('+77063300032', { name: 'Водитель Ержан', joinInvite: true });
  const { id } = await customer.post('/api/listings', { kind: 'cargo', points: ['shymkent', 'taraz'], weight: 10, dateFrom: day(0), dateTo: day(3) });
  const r = await owner.post(`/api/listings/${id}/responses`, { message: 'Беру' });
  const { tripId } = await customer.post(`/api/responses/${r.id}/accept`);
  await owner.post(`/api/trips/${tripId}/assign`, { brand: 'Scania', plate: '777 ZZZ 13', driverUserId: driver.me.user.id });
  assert.deepEqual((await driver.get('/api/trips')).map((t) => t.id), [tripId]);

  run('UPDATE users SET company_id = ? WHERE id = ?', other.me.company.id, driver.me.user.id);
  assert.deepEqual(await driver.get('/api/trips'), []);
  assert.equal((await driver.call('GET', `/api/trips/${tripId}`)).status, 404);
});

test('остановка сервера: открытые потоки событий закрываются, клиент узнаёт об этом сразу', async () => {
  const user = await signIn('+77063300040', { name: 'Слушатель', companyName: 'Поток', companyForm: 'ИП', role: 'carrier' });
  const res = await fetch(`${base}/api/events`, { headers: { Cookie: user.cookie } });
  const reader = res.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /connected/);
  closeStreams();
  let done = false;
  for (let i = 0; i < 5 && !done; i++) done = (await reader.read()).done;
  assert.ok(done, 'поток закрыт сервером');
});
