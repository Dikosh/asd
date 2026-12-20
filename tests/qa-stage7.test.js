// Находки проверки «ролями» 05.12.2026, этап 7: отзывы и чёрный список, чат и уведомления, поиск, вход, команда.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-qa-stage7-'));
process.env.DEMO_MODE = '1';
delete process.env.OSRM_URL;
delete process.env.FCM_SERVICE_ACCOUNT;
const { createApp } = await import('../server/index.js');
const L = await import('../server/lib.js');
const { q1, run } = await import('../server/db.js');

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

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
  return { call, get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b), put: (u, b = {}) => ok('PUT', u, b), patch: (u, b = {}) => ok('PATCH', u, b) };
}
let n = 0;
async function signIn(reg, phone = `+7707556${String(++n).padStart(4, '0')}`) {
  const c = client();
  const { devCode } = await c.post('/api/auth/request-code', { phone });
  const v = await c.post('/api/auth/verify', { phone, code: devCode });
  c.me = v.registered ? v : await c.post('/api/auth/register', { regToken: v.regToken, accept: true, ...reg });
  c.phone = phone;
  return c;
}
const day = (k) => new Date(Date.now() + k * 86400_000).toISOString().slice(0, 10);
const customerOf = (name = 'Груз Плюс') => signIn({ name: 'Заказчик Тестов', companyName: name, companyForm: 'ТОО', role: 'customer' });
const carrierOf = (name = 'Жол Жүк') => signIn({ name: 'Перевозчик Тестов', companyName: name, companyForm: 'ИП', role: 'carrier' });
async function tripBetween(customer, carrier, extra = {}) {
  const { id } = await customer.post('/api/listings', { kind: 'cargo', points: ['almaty', 'taldykorgan'], bodyType: 'tent', cargoType: 'food', weight: 10, dateFrom: day(0), dateTo: day(2), rate: 200000, currency: 'KZT', ...extra });
  const r = await carrier.post(`/api/listings/${id}/responses`, { message: 'Возьму', currency: 'KZT' });
  const { tripId } = await customer.post(`/api/responses/${r.id}/accept`);
  return { listingId: id, tripId };
}

async function doneTrip() {
  const customer = await customerOf('Отзыв Груз');
  const carrier = await carrierOf('Отзыв Транс');
  const { tripId } = await tripBetween(customer, carrier);
  await carrier.post(`/api/trips/${tripId}/assign`, { brand: 'Volvo FH', plate: '555 REV 02', driverName: 'Айдар Водитель', driverPhone: '+77071119950' });
  return { customer, carrier, tripId };
}

test('сорвать рейс после «Доставлено» заказчик не может — он подтверждает доставку', async () => {
  const { customer, carrier, tripId } = await doneTrip();
  run(`UPDATE trips SET stage = 'delivered' WHERE id = ?`, tripId);
  const r = await customer.call('POST', `/api/trips/${tripId}/fail`, { reason: 'Передумал платить' });
  assert.equal(r.status, 409);
  assert.match(r.data.message, /Подтвердите/);
  // перевозчик (например, груз повреждён и заказчик пропал) — может
  assert.equal((await carrier.call('POST', `/api/trips/${tripId}/fail`, { reason: 'Заказчик не выходит на связь' })).status, 200);
});

test('чёрный список: ответ — один раз; изменённая запись снимает старый ответ и сообщает компании', async () => {
  const { customer, carrier, tripId } = await doneTrip();
  run(`UPDATE trips SET status = 'completed', finished_at = ? WHERE id = ?`, new Date().toISOString(), tripId);
  const carrierId = carrier.me.company.id;
  await customer.post('/api/blacklist', { companyId: carrierId, reason: 'Опоздал на сутки' });
  const entry = q1('SELECT id FROM blacklist WHERE company_id = ?', carrierId);
  await carrier.post(`/api/blacklist/${entry.id}/reply`, { reply: 'Задержали на границе, предупреждали' });
  const again = await carrier.call('POST', `/api/blacklist/${entry.id}/reply`, { reply: 'Другой текст' });
  assert.equal(again.status, 409);
  assert.equal(q1('SELECT reply FROM blacklist WHERE id = ?', entry.id).reply, 'Задержали на границе, предупреждали', 'первый ответ не перезаписан');
  // правка без изменений — ответ остаётся
  await customer.post('/api/blacklist', { companyId: carrierId, reason: 'Опоздал на сутки' });
  assert.ok(q1('SELECT reply FROM blacklist WHERE id = ?', entry.id).reply);
  // другая причина — прежний ответ относился к другому тексту: снят, компании сообщено, можно ответить снова
  await customer.post('/api/blacklist', { companyId: carrierId, reason: 'Опоздал на трое суток и не отвечал' });
  assert.equal(q1('SELECT reply FROM blacklist WHERE id = ?', entry.id).reply, '');
  assert.ok((await carrier.get('/api/notifications')).some((n) => n.title === 'Запись о вашей компании в чёрном списке изменена'));
  await carrier.post(`/api/blacklist/${entry.id}/reply`, { reply: 'Отвечаем на новый текст' });
});

test('индикатор называет причину цвета: чёрный список, блокировка, не проверена, мало отзывов', () => {
  const r = (o) => ({ banned: 0, bl: 0, reviewers: 5, rating: 4.8, verified: 'verified', ...o });
  assert.equal(L.indicatorWhy(r({})), null);
  assert.equal(L.indicatorWhy(r({ bl: 1 })), 'blacklist');
  assert.equal(L.indicatorWhy(r({ bl: 2 })), 'blacklist');
  assert.equal(L.indicatorWhy(r({ banned: 1 })), 'banned');
  assert.equal(L.indicatorWhy(r({ verified: 'none' })), 'unverified');
  assert.equal(L.indicatorWhy(r({ reviewers: 2 })), 'few');
  assert.equal(L.indicatorWhy(r({ rating: 3.5 })), 'mixed');
  assert.equal(L.indicatorWhy(r({ rating: 2.5 })), 'low');
  assert.equal(L.companyOut({ ...r({ banned: 1 }), id: 1, name: 'X' }).why, 'banned');
});

test('уведомления: неверный номер не отмечает прочитанными все', async () => {
  const c = await carrierOf('Уведомления Тест');
  const { tripId } = await tripBetween(await customerOf('Уведомления Груз'), c);
  assert.ok(tripId);
  const before = (await c.get('/api/notifications')).filter((n) => !n.isRead).length;
  assert.ok(before > 0);
  assert.equal((await c.call('POST', '/api/notifications/read', { id: 'abc' })).status, 400);
  assert.equal((await c.call('POST', '/api/notifications/read', { id: 0 })).status, 400);
  assert.equal((await c.get('/api/notifications')).filter((n) => !n.isRead).length, before);
  await c.post('/api/notifications/read', {});
  assert.equal((await c.get('/api/notifications')).filter((n) => !n.isRead).length, 0);
});

test('предупреждение о мошенниках: ловит уловки, не путает номер заказа и сумму с картой', () => {
  for (const s of ['Код, который пришёл в смс, продиктуйте', 'Перевод на Kaspi номер 8 701 123 45 67', 'Скиньте предоплату на каспи', '4400 4301 2345 6789', 'карта 5469380012345673', 'Продиктуйте код из смс'])
    assert.ok(L.scamHint(s), s);
  for (const s of ['Заказ 1234567890123456', '1 000 000 000 000 000 тенге', 'Код ТН ВЭД 8708 99 970 9', 'Госномер 123 ABC 02, звоните', 'Оплата по счёту после выгрузки'])
    assert.equal(L.scamHint(s), false, s);
});

test('файл больше допустимого — понятный текст, а не «Слишком большой запрос»', async () => {
  const c = await carrierOf('Большой Файл');
  const r = await c.call('POST', '/api/documents', { kind: 'other', filename: 'scan.pdf', data: 'A'.repeat(9 * 1024 * 1024) });
  assert.equal(r.status, 413);
  assert.equal(r.data.message, 'Файл больше 5 МБ');
});

test('поиск: неизвестный город и «с» позже «по» — пусто, а не все объявления', async () => {
  const c = await customerOf('Поиск Пусто');
  await c.post('/api/listings', { kind: 'cargo', points: ['almaty', 'taldykorgan'], bodyType: 'tent', cargoType: 'food', weight: 10, dateFrom: day(0), dateTo: day(2), rate: 200000, currency: 'KZT' });
  const carrier = await carrierOf('Поиск Ищет');
  const items = async (qs) => { const r = await carrier.get(`/api/listings?kind=cargo&${qs}`); return r.items ?? r; };
  assert.ok((await items('from=almaty')).length > 0);
  assert.equal((await items('from=nosuchcity')).length, 0);
  assert.equal((await items(`dateFrom=${day(3)}&dateTo=${day(1)}`)).length, 0);
});

test('вход и профиль: БИН с пробелами, понятные тексты ошибок полей, номер с примером, цена «больше 0»', async () => {
  const c = await carrierOf('Профиль Пробелы');
  await c.patch('/api/company', { bin: '9705 4010 0004' });
  assert.equal(q1('SELECT bin FROM companies WHERE id = ?', c.me.company.id).bin, '970540100004');
  // неверная форма компании: не «companyForm: недопустимое значение»
  const anon = client();
  const { devCode } = await anon.post('/api/auth/request-code', { phone: '+77075569999' });
  const v = await anon.post('/api/auth/verify', { phone: '+77075569999', code: devCode });
  const r = await anon.call('POST', '/api/auth/register', { regToken: v.regToken, accept: true, name: 'Тест Формы', companyName: 'Форма Тест', companyForm: 'ООО', role: 'carrier' });
  assert.equal(r.status, 400);
  assert.doesNotMatch(r.data.message, /companyForm/);
  assert.match(r.data.message, /Форма компании/);
  // неверный номер — с примером
  assert.match((await client().call('POST', '/api/auth/request-code', { phone: '+86123' })).data.message, /Пример: \+7 701/);
  // цена 0 в отклике — «больше 0», а не «не меньше 0»
  const owner = await customerOf('Цена Ноль');
  const { id } = await owner.post('/api/listings', { kind: 'cargo', points: ['almaty', 'taldykorgan'], bodyType: 'tent', cargoType: 'food', weight: 10, dateFrom: day(0), dateTo: day(2), currency: 'KZT' });
  const zero = await c.call('POST', `/api/listings/${id}/responses`, { message: 'Возьму', price: 0 });
  assert.equal(zero.status, 400);
  assert.equal(zero.data.rule, 'gt');
  assert.match(zero.data.message, /больше 0/);
});

test('команда: приглашённый получает роль компании; уход единственного человека освобождает БИН; уволенный — без «ИП»', async () => {
  const owner = await carrierOf('Команда Парк');
  // уже зарегистрированный заказчик, один в своей компании с БИН
  const joiner = await customerOf('Бывшая Компания');
  await joiner.patch('/api/company', { bin: '9705 4010 0014' });
  const oldCompany = joiner.me.company.id;
  await owner.post('/api/team/invite', { phone: joiner.phone, role: 'manager' });
  await joiner.post('/api/team/accept', { accept: true });
  const u = q1('SELECT role, company_id FROM users WHERE phone = ?', joiner.phone);
  assert.equal(u.role, 'carrier', 'роль — как у компании, в которую пришёл (так же, как у нового по приглашению)');
  assert.equal(q1('SELECT bin FROM companies WHERE id = ?', oldCompany).bin, null, 'пустая компания не держит БИН');
  // этот БИН теперь можно указать в другой компании
  const other = await customerOf('Новая С Тем Же БИН');
  await other.patch('/api/company', { bin: '970540100014' });
  // уволенный получает пустую компанию без выдуманной формы ИП
  const m = q1('SELECT id FROM users WHERE phone = ?', joiner.phone);
  await owner.call('DELETE', `/api/team/members/${m.id}`);
  const after = q1('SELECT c.form FROM users u JOIN companies c ON c.id = u.company_id WHERE u.id = ?', m.id);
  assert.equal(after.form, '');
});

test('удаление аккаунта: отзывы о водителе не хранят номер и имя, Pro снимается', async () => {
  const c = await carrierOf('Удаление Отзывы');
  run(`INSERT INTO driver_reviews(trip_id, author_user, author_company, driver_phone, driver_name, rating) VALUES(999999, 1, 1, ?, 'Перевозчик Тестов', 5)`, c.phone);
  run(`UPDATE companies SET plan = 'pro', plan_until = '2099-01-01' WHERE id = ?`, c.me.company.id);
  const del = await c.call('DELETE', '/api/me');
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal(q1('SELECT COUNT(*) AS n FROM driver_reviews WHERE driver_phone = ?', c.phone).n, 0);
  assert.equal(q1('SELECT driver_name FROM driver_reviews WHERE trip_id = 999999').driver_name, '');
  assert.equal(q1('SELECT plan FROM companies WHERE id = ?', c.me.company.id).plan, 'free');
});

test('сайт: несуществующий файл — 404, у главной есть превью для мессенджеров', { skip: !fs.existsSync(path.resolve('web/dist/index.html')) && 'сайт не собран' }, async () => {
  const ico = await fetch(base + '/favicon.ico');
  assert.equal(ico.status, 404);
  const og = await fetch(base + '/og-image.png');
  assert.equal(og.status, 404);
  const home = await (await fetch(base + '/')).text();
  assert.match(home, /og:title" content="Ovi/);
  assert.equal((home.match(/<title>/g) || []).length, 1);
});

test('приглашение: экран знает, один ли человек в компании (что будет с объявлениями)', async () => {
  const owner = await carrierOf('Команда Один');
  const solo = await customerOf('Один В Компании');
  await owner.post('/api/team/invite', { phone: solo.phone, role: 'manager' });
  assert.equal((await solo.get('/api/team')).alone, true);
});

test('раздел «Отзывы»: чужой виден после ответного, свой — сразу с пометкой, поиск по компании', async () => {
  const { run } = await import('../server/db.js');
  const customer = await customerOf('Отзывы Груз');
  const carrier = await carrierOf('Отзывы Рейс');
  const other = await carrierOf('Отзывы Гость');
  const { tripId } = await tripBetween(customer, carrier);
  const add = (from, to, rating, text) => run('INSERT INTO reviews(trip_id, author_user, author_company, target_company, rating, text) VALUES(?, ?, ?, ?, ?, ?)',
    tripId, from.me.user.id, from.me.company.id, to.me.company.id, rating, text);
  const texts = async (c, qs) => (await c.get(`/api/reviews?${qs}`)).map((r) => r.text);

  add(customer, carrier, 5, 'Приехал вовремя');
  assert.ok(!(await texts(other, 'tab=all')).includes('Приехал вовремя'), 'до ответного отзыва чужим не виден');
  assert.deepEqual(await texts(carrier, 'tab=about'), [], 'и тому, о ком он, тоже — иначе можно ответить оценкой на оценку');
  const mine = await customer.get('/api/reviews?tab=mine');
  assert.deepEqual(mine.map((r) => [r.text, r.waiting, r.source]), [['Приехал вовремя', true, 'trip']]);

  add(carrier, customer, 4, 'Груз был готов');
  assert.deepEqual(await texts(carrier, 'tab=about'), ['Приехал вовремя']);
  assert.equal((await customer.get('/api/reviews?tab=mine'))[0].waiting, false);
  const name = encodeURIComponent(carrier.me.company.name);
  assert.deepEqual(await texts(other, `tab=all&q=${name}`), ['Приехал вовремя'], 'поиск — по компании, о которой отзыв');
  assert.deepEqual(await texts(other, `tab=all&q=${encodeURIComponent(customer.me.user.phone)}`), ['Груз был готов'], 'поиск по точному номеру');
  assert.deepEqual(await texts(other, 'tab=all&q=%D0%BD%D0%B5%D1%82%D1%82%D0%B0%D0%BA%D0%BE%D0%B9'), []);
});
