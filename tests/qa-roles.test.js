// Находки проверки «ролями» 05.12.2026: каждая проверка — дыра или тупик, найденный агентами в роли пользователей.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-qa-roles-'));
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
async function signIn(reg, phone = `+7707555${String(++n).padStart(4, '0')}`) {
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
async function teamDriver(owner) {
  const phone = `+7707555${String(++n).padStart(4, '0')}`;
  await owner.post('/api/team/invite', { phone, role: 'driver' });
  return signIn({ name: 'Водитель Команды', joinInvite: true }, phone);
}

test('защита: похожие буквы другого алфавита не обходят запрет «Ovi», «модератор», «admin»', async () => {
  for (const name of ['Оvі Модеpатор', 'Ovі Admіn', 'Оvі Сupport', 'Поддеpжка', 'Ѕupport Team', 'оfficial']) assert.equal(L.nameOk(name), false, name);
  // обычные имена и названия по-прежнему проходят, китайские скобки и точка тоже
  for (const name of ['Petrovich Trans', 'Novikov', 'Новиков', 'Кови Логистик', 'Нұрлан Әбдіғали', '天山物流（乌鲁木齐）', '阿里·木拉提', 'Mercedes Trans']) assert.ok(L.nameOk(name), name);
});

test('защита: водитель из команды не получает телефоны чужих компаний, ссылку водителя, условия оплаты и приглашения', async () => {
  const customer = await customerOf('Чужой Заказчик');
  const owner = await carrierOf('Свой Парк');
  const driver = await teamDriver(owner);
  const { tripId } = await tripBetween(customer, owner);
  await owner.post(`/api/trips/${tripId}/assign`, { brand: 'Volvo FH', plate: '123 ABC 02', driverUserId: driver.me.user.id });

  // карточка чужой компании открывается, но без телефонов сотрудников; своя — с телефонами
  const foreign = await driver.get(`/api/companies/${customer.me.company.id}`);
  assert.ok(foreign.contacts.length > 0 && foreign.contacts.every((c) => c.phone === null), JSON.stringify(foreign.contacts));
  assert.ok((await owner.get(`/api/companies/${customer.me.company.id}`)).contacts.some((c) => c.phone), 'владелец перевозчика — партнёр по рейсу, ему телефоны видны');
  assert.ok((await driver.get(`/api/companies/${owner.me.company.id}`)).contacts.some((c) => c.phone));

  const t = await driver.get(`/api/trips/${tripId}`);
  assert.equal(t.driverToken, undefined, 'ссылка водителя ведёт рейс без входа — водителю из команды она не отдаётся');
  assert.equal(t.price, null);
  assert.deepEqual(t.payTerms, []);
  assert.ok((await owner.get(`/api/trips/${tripId}`)).driverToken, 'владельцу ссылка нужна, чтобы отправить водителю без приложения');

  await owner.post('/api/balance/topup', { amount: 20000 });
  await owner.post('/api/plan/buy');
  await owner.post('/api/team/invite', { phone: '+77075559999', name: 'Новый Менеджер' });
  assert.deepEqual((await driver.get('/api/team')).invites, []);
  assert.equal((await owner.get('/api/team')).invites.length, 1);
  assert.equal((await driver.get('/api/me')).company.balance, 0);
});

test('защита: отменённый рейс по ссылке получателя не открывается', async () => {
  const customer = await customerOf('Отмена Груз');
  const carrier = await carrierOf('Отмена Транс');
  const { tripId } = await tripBetween(customer, carrier);
  const { trackToken } = await customer.get(`/api/trips/${tripId}`);
  assert.equal((await client().call('GET', `/api/track/${trackToken}`)).status, 200);
  await customer.post(`/api/trips/${tripId}/cancel`, { reason: 'Передумали везти' });
  assert.equal((await customer.get(`/api/trips/${tripId}`)).status, 'cancelled');
  assert.equal((await client().call('GET', `/api/track/${trackToken}`)).status, 404);
});

test('защита: гостю не отдаются счётчики площадки и пороги защиты от сбора базы', async () => {
  const guest = await client().get('/api/meta');
  assert.deepEqual(Object.keys(guest.stats), ['shippers']);
  assert.deepEqual(Object.keys(guest.limits).sort(), ['activeFree', 'activePro', 'boostsPro']);
  const c = await customerOf('Счётчики');
  assert.ok('cargo' in (await c.get('/api/meta')).stats);
});

test('защита: карточка услуги не берёт номер, скрытый в настройках', async () => {
  const broker = await signIn({ name: 'Брокер Скрытый', companyName: 'Таможня Плюс', companyForm: 'ТОО', role: 'broker' });
  await broker.patch('/api/me', { settings: { showPhone: false } });
  const card = { category: 'broker', title: 'Растаможка в Хоргосе', cities: ['almaty'], description: 'Оформим за день' };
  const r = await broker.call('POST', '/api/services', card);
  assert.equal(r.status, 400, JSON.stringify(r.data));
  assert.match(r.data.error.message || r.data.message || JSON.stringify(r.data), /телефон/i);
  await broker.post('/api/services', { ...card, phone: '+77015550000' });
  assert.equal((await broker.get('/api/services/mine')).items[0].phone, '+77015550000');
});

async function admin() {
  const c = await signIn({ name: 'Арман Сейтов', companyName: 'Админ Тест', companyForm: 'ТОО', role: 'customer' });
  run('UPDATE users SET is_admin = 1 WHERE id = ?', c.me.user.id);
  return c;
}

test('блокировка: заблокированная компания не правит и не поднимает объявления, не платит и не расширяет команду', async () => {
  const mod = await admin();
  const owner = await customerOf('Под Блоком');
  const { id } = await owner.post('/api/listings', { kind: 'cargo', points: ['almaty', 'shymkent'], bodyType: 'tent', cargoType: 'food', weight: 10, dateFrom: day(0), dateTo: day(2), rate: 300000, currency: 'KZT' });
  await owner.post('/api/balance/topup', { amount: 20000 });
  await mod.post(`/api/admin/companies/${owner.me.company.id}/ban`, { banned: true, reason: 'Проверка жалоб на предоплату' });
  const refused = [
    ['PUT', `/api/listings/${id}`, { points: ['almaty', 'shymkent'], bodyType: 'tent', cargoType: 'food', weight: 12, dateFrom: day(0), dateTo: day(2), rate: 300000, currency: 'KZT' }],
    ['POST', `/api/listings/${id}/boost`, {}],
    ['POST', '/api/plan/buy', {}],
    ['POST', '/api/balance/topup', { amount: 1000 }],
    ['POST', '/api/team/invite', { phone: '+77075558888', name: 'Новый Сотрудник' }],
    ['POST', '/api/vehicles', { brand: 'MAN TGX' }],
    ['POST', '/api/employees', { name: 'Асет Водитель' }],
  ];
  for (const [m, u, b] of refused) assert.equal((await owner.call(m, u, b)).data?.error, 'banned', `${m} ${u}`);
  // обращение в поддержку для обжалования по-прежнему доступно
  await owner.post('/api/feedback', { text: 'Прошу пересмотреть блокировку' });
});

test('модерация: решения принимаются один раз и с причиной, жалобы возвращаются после снятия блокировки', async () => {
  const mod = await admin();
  const a = await customerOf('Заявка На Проверку');
  const b = await carrierOf('Жалобщик Транс');
  const url = `/api/admin/companies/${a.me.company.id}`;
  // решение без заявки и отказ без причины не принимаются
  assert.equal((await mod.call('POST', url, { approve: true })).status, 409, 'компания заявку не отправляла');
  run(`UPDATE companies SET verified = 'pending' WHERE id = ?`, a.me.company.id);
  assert.equal((await mod.call('POST', url, { approve: false, note: '' })).data.error, 'reason');
  await mod.post(url, { approve: true });
  assert.equal((await mod.call('POST', url, { approve: false, note: 'Передумали' })).status, 409, 'проверенную компанию не отклонить задним числом');
  assert.equal((await mod.call('POST', url, { approve: true })).status, 409, 'повторное одобрение не шлёт второе уведомление');
  assert.equal((await a.get('/api/notifications')).filter((x) => x.title === 'Компания проверена').length, 1);

  // жалоба «другое» без описания не принимается
  assert.equal((await b.call('POST', '/api/complaints', { companyId: a.me.company.id, reason: 'other' })).status, 400);
  await b.post('/api/complaints', { companyId: a.me.company.id, reason: 'fraud', text: 'Просили предоплату' });
  const ban = `/api/admin/companies/${a.me.company.id}/ban`;
  await mod.post(ban, { banned: true, reason: 'Мошенничество с предоплатой' });
  assert.equal((await mod.call('POST', ban, { banned: true, reason: 'Другая причина' })).status, 409, 'повторная блокировка не подменяет причину');
  assert.equal((await a.get('/api/me')).company.banReason, 'Мошенничество с предоплатой');
  let o = await mod.get('/api/admin/overview');
  assert.ok(!o.complaints.some((x) => x.companyId === a.me.company.id), 'жалоба закрыта блокировкой');
  await mod.post(ban, { banned: false });
  o = await mod.get('/api/admin/overview');
  const back = o.complaints.find((x) => x.companyId === a.me.company.id);
  assert.ok(back, 'после снятия блокировки жалоба снова в очереди');
  assert.ok(o.log.some((x) => x.action === 'unban' && /без причины/.test(x.note)));

  // «Закрыть без мер» пишет решение, а не текст жалобы; повторно не закрывается
  await mod.post(`/api/admin/complaints/${back.id}`, { action: 'dismiss' });
  assert.equal((await mod.call('POST', `/api/admin/complaints/${back.id}`, { action: 'dismiss' })).status, 409);
  const entry = (await mod.get('/api/admin/overview')).log.find((x) => x.action === 'complaint_dismiss');
  assert.ok(!JSON.stringify(entry).includes('Просили предоплату'), JSON.stringify(entry));

  // ответ поддержки: не меньше двух знаков и только один раз
  await b.post('/api/feedback', { text: 'Не вижу свои рейсы' });
  const f = (await mod.get('/api/admin/overview')).feedback.find((x) => x.text === 'Не вижу свои рейсы');
  assert.equal((await mod.call('POST', `/api/admin/feedback/${f.id}`, { reply: 'о' })).status, 400);
  await mod.post(`/api/admin/feedback/${f.id}`, { reply: 'Проверили, всё на месте' });
  assert.equal((await mod.call('POST', `/api/admin/feedback/${f.id}`, { reply: 'Другой ответ' })).status, 409);
  assert.equal((await b.get('/api/feedback/mine'))[0].reply, 'Проверили, всё на месте');
});

test('модерация: в показателях площадки нет скрытых карточек заказчиков', async () => {
  const mod = await admin();
  await mod.post('/api/admin/shippers', { name: 'Скрытый Заказчик', url: 'https://example.kz/zayavki', visible: false });
  const m = await mod.get('/api/admin/metrics');
  assert.ok(!m.shippers.some((s) => s.name === 'Скрытый Заказчик'));
});

test('груз на несколько машин: принятие не создаёт меньше рейсов, чем обещано, остальные отклики отклоняются с причиной', async () => {
  const customer = await customerOf('Пять Машин');
  const [a, b, c] = [await carrierOf('Парк Один'), await carrierOf('Парк Два'), await carrierOf('Парк Три')];
  const cargo = { kind: 'cargo', points: ['almaty', 'astana'], bodyType: 'tent', cargoType: 'food', weight: 100, dateFrom: day(0), dateTo: day(3), rate: 400000, currency: 'KZT', trucks: 5 };
  const { id } = await customer.post('/api/listings', cargo);
  const rb = await b.post(`/api/listings/${id}/responses`, { message: 'Три машины', currency: 'KZT', trucks: 3 });
  const ra = await a.post(`/api/listings/${id}/responses`, { message: 'Три машины', currency: 'KZT', trucks: 3 });
  await customer.post(`/api/responses/${ra.id}/accept`);
  // у первого перевозчика три рейса — уведомление ведёт в список, а не в первый рейс
  const confirm = (await a.get('/api/notifications')).find((x) => x.title === 'Подтвердите рейс: {route}');
  assert.equal(confirm.link, '/cabinet/trips');
  // осталось 2 машины, а во втором отклике 3: молча создать 2 рейса нельзя
  const r = await customer.call('POST', `/api/responses/${rb.id}/accept`);
  assert.equal(r.status, 409);
  assert.deepEqual(r.data.vars, { n: 2, m: 3 });
  const rc = await c.post(`/api/listings/${id}/responses`, { message: 'Две машины', currency: 'KZT', trucks: 2 });
  await customer.post(`/api/responses/${rc.id}/accept`);
  // все машины найдены — второй отклик не висит «на рассмотрении», перевозчик знает почему
  assert.equal((await b.get('/api/responses')).outgoing.find((x) => x.id === rb.id).status, 'declined');
  assert.ok((await b.get('/api/notifications')).some((x) => x.body === 'Все машины по объявлению уже найдены'));

  // пока идут рейсы, можно изменить только число машин, и не меньше уже найденных
  const mine = await customer.get(`/api/listings/${id}`);
  assert.equal(mine.booked, 5);
  assert.equal((await customer.call('PUT', `/api/listings/${id}`, { ...cargo, rate: 500000 })).status, 409);
  assert.equal((await customer.call('PUT', `/api/listings/${id}`, { ...cargo, trucks: 4 })).status, 400);
  await customer.put(`/api/listings/${id}`, { ...cargo, trucks: 7 });
  assert.equal((await customer.get(`/api/listings/${id}`)).full, false, 'добавили машины — объявление снова принимает отклики');
  // закрыть остаток можно и во время рейсов
  await customer.post(`/api/listings/${id}/status`, { status: 'closed' });
  assert.equal((await customer.get(`/api/listings/${id}`)).status, 'closed');
});

test('объявления: дубль называет прежнее объявление, у перевозчика с парком разные машины — не дубль', async () => {
  const customer = await customerOf('Дубль Груз');
  const cargo = { kind: 'cargo', points: ['almaty', 'taraz'], bodyType: 'tent', cargoType: 'food', weight: 10, dateFrom: day(0), dateTo: day(3), rate: 200000, currency: 'KZT' };
  const { id } = await customer.post('/api/listings', cargo);
  const dup = await customer.call('POST', '/api/listings', { ...cargo, trucks: 2 });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.vars.n, id);
  const carrier = await carrierOf('Парк Одинаковых');
  const truck = { kind: 'truck', points: ['almaty', 'taraz'], bodyType: 'tent', weight: 20, dateFrom: day(0), dateTo: day(3), currency: 'KZT' };
  await carrier.post('/api/listings', { ...truck, brand: 'MAN TGX' });
  await carrier.post('/api/listings', { ...truck, brand: 'Volvo FH' });
  assert.equal((await carrier.call('POST', '/api/listings', { ...truck, brand: 'MAN TGX' })).status, 409);
  // маршрут из одного пункта — понятный текст про пункты, а не про символы
  const one = await customer.call('POST', '/api/listings', { ...cargo, points: ['almaty'] });
  assert.match(JSON.stringify(one.data), /пункт/);
});

test('рейс: кузов назначенной машины, госномер в парке, водителя на рейсе не удалить из команды', async () => {
  const customer = await customerOf('Цемент Груз');
  const owner = await carrierOf('Тент Парк');
  const driver = await teamDriver(owner);
  const { tripId } = await tripBetween(customer, owner, { bodyType: 'cement' });
  assert.equal((await owner.call('POST', '/api/vehicles', { brand: 'MAN', plate: '1' })).status, 400, 'короткий номер — сразу, а не при подтверждении рейса');
  const v = await owner.post('/api/vehicles', { brand: 'MAN TGX', plate: '555 abc 02', bodyType: 'tent' });
  assert.equal((await owner.call('POST', '/api/vehicles', { brand: 'MAN', plate: '555 ABC 02' })).status, 409, 'тот же номер в парке дважды');
  const noPhone = await owner.call('POST', `/api/trips/${tripId}/assign`, { vehicleId: v.id, driverName: 'Ержан Без Телефона' });
  assert.match(noPhone.data.message, /телефон водителя/);
  await owner.post(`/api/trips/${tripId}/assign`, { vehicleId: v.id, driverUserId: driver.me.user.id });
  assert.equal((await customer.get(`/api/trips/${tripId}`)).vehicle.bodyType, 'tent', 'в карточке — кузов машины, а не груза');
  const del = await owner.call('DELETE', `/api/team/members/${driver.me.user.id}`);
  assert.equal(del.status, 409);
  assert.equal(del.data.vars.n, tripId);
});

test('логист: заказчик не видит его объявление «ищу машину», отмена и завершение доходят до рейса с машиной', async () => {
  const customer = await customerOf('Груз Логиста');
  const logist = await signIn({ name: 'Логист Тестов', companyName: 'Логистик Плюс', companyForm: 'ТОО', role: 'logist' });
  const carrier = await carrierOf('Найденный Парк');
  const cargo = { kind: 'cargo', points: ['almaty', 'taldykorgan'], bodyType: 'tent', cargoType: 'food', weight: 10, dateFrom: day(0), dateTo: day(2), rate: 450000, currency: 'KZT', flags: ['customs'] };
  const mk = async (extra = {}) => {
    const { tripId } = await tripBetween(customer, logist, { ...cargo, ...extra });
    const { id: sid } = await logist.post('/api/listings', { ...cargo, ...extra, rate: 300000, parentTripId: tripId });
    return { tripId, sid };
  };
  const a = await mk();
  // заказчик не видит ставку логиста: ни в поиске, ни по ссылке, ни откликом
  assert.equal((await customer.call('GET', `/api/listings/${a.sid}`)).status, 404);
  assert.equal((await customer.call('POST', `/api/listings/${a.sid}/responses`, { message: 'Сам повезу' })).status, 404);
  const found = await customer.get('/api/listings?kind=cargo');
  assert.ok(!(found.items || found).some((l) => l.id === a.sid));
  assert.ok(!(await client().get('/api/public/listings')).some((l) => l.id === a.sid), 'и гостю — без входа');
  // растаможку по грузу второй раз не ищем
  assert.deepEqual((await logist.get(`/api/listings/${a.sid}`)).flags, []);
  assert.equal((await carrier.call('POST', `/api/listings/${a.sid}/responses`, { message: 'Под ключ', turnkey: true })).status, 400);

  const r = await carrier.post(`/api/listings/${a.sid}/responses`, { message: 'Свободен' });
  const { tripId: subId } = await logist.post(`/api/responses/${r.id}/accept`);
  await carrier.post(`/api/trips/${subId}/assign`, { brand: 'Volvo FH', plate: '777 AAA 02', driverName: 'Серик Водитель', driverPhone: '+77071112244' });
  // этапы рейса заказчика логист вручную не ставит — они приходят от машины
  await logist.call('POST', `/api/trips/${a.tripId}/gps`, { share: true });
  assert.equal((await logist.call('POST', `/api/trips/${a.tripId}/stage`, { stage: 'to_loading' })).data.error, 'linked');
  // заказчик отменил — рейс машины отменяется тоже, перевозчик знает почему
  await customer.post(`/api/trips/${a.tripId}/cancel`);
  assert.equal((await carrier.get(`/api/trips/${subId}`)).status, 'cancelled');
  assert.ok((await carrier.get('/api/notifications')).some((x) => x.body === 'Заказчик отменил перевозку, под которую вас нашли'));

  // завершение: заказчик подтвердил доставку — рейс машины завершён, поиск закрыт
  const b = await mk({ dateTo: day(3) });
  const r2 = await carrier.post(`/api/listings/${b.sid}/responses`, { message: 'Свободен' });
  const { tripId: sub2 } = await logist.post(`/api/responses/${r2.id}/accept`);
  await carrier.post(`/api/trips/${sub2}/assign`, { brand: 'Volvo FH', plate: '777 AAA 02', driverName: 'Серик Водитель', driverPhone: '+77071112244' });
  for (const id of [sub2, b.tripId]) run(`UPDATE trips SET stage = 'delivered' WHERE id = ?`, id);
  await customer.post(`/api/trips/${b.tripId}/complete`);
  assert.equal((await carrier.get(`/api/trips/${sub2}`)).status, 'completed');
  assert.equal((await logist.get(`/api/listings/${b.sid}`)).status, 'closed');
});

const broker = (name) => signIn({ name: 'Брокер Тестов', companyName: name, companyForm: 'ТОО', role: 'broker' });

test('брокер: не заказывает машину, после отмены оформления остальные брокеры узнают, повторное подтверждение понятно', async () => {
  const customer = await customerOf('Растаможка Груз');
  const carrier = await carrierOf('Свободная Машина');
  const [b1, b2] = [await broker('Брокер Один'), await broker('Брокер Два')];
  const { id: truckId } = await carrier.post('/api/listings', { kind: 'truck', points: ['almaty', 'khorgos'], bodyType: 'tent', weight: 20, dateFrom: day(0), dateTo: day(3), currency: 'KZT', brand: 'MAN' });
  assert.equal((await b1.call('POST', `/api/listings/${truckId}/responses`, { message: 'Нужна машина' })).data.error, 'broker');

  const { id } = await customer.post('/api/listings', { kind: 'cargo', points: ['khorgos', 'almaty'], bodyType: 'tent', cargoType: 'food', weight: 10, dateFrom: day(0), dateTo: day(3), rate: 300000, currency: 'KZT', flags: ['customs'] });
  const r1 = await b1.post(`/api/listings/${id}/responses`, { message: 'Оформим' });
  await b2.post(`/api/listings/${id}/responses`, { message: 'И мы оформим' });
  const { brokerJobId } = await customer.post(`/api/responses/${r1.id}/accept`);
  await b1.post(`/api/broker-jobs/${brokerJobId}/cancel`);
  assert.ok((await b2.get('/api/notifications')).some((x) => x.title === 'Брокер по грузу снова нужен: {route}'), 'второму брокеру сообщили, что выбор снова открыт');
  const r2 = await b2.post(`/api/listings/${id}/responses`, { message: 'Снова готовы' });
  const { brokerJobId: job2 } = await customer.post(`/api/responses/${r2.id}/accept`);
  await b2.post(`/api/broker-jobs/${job2}/done`);
  await customer.post(`/api/broker-jobs/${job2}/confirm`);
  assert.match((await customer.call('POST', `/api/broker-jobs/${job2}/confirm`)).data.message, /уже подтверждено/);
});

test('растаможка снята с груза — отклик «перевозка + растаможка» отклоняется; оплата другой карточки услуги — не повтор', async () => {
  const customer = await customerOf('Снятый Флаг');
  const carrier = await carrierOf('Под Ключ Транс');
  const cargo = { kind: 'cargo', points: ['khorgos', 'almaty'], bodyType: 'tent', cargoType: 'food', weight: 10, dateFrom: day(0), dateTo: day(3), rate: 300000, currency: 'KZT', flags: ['customs'] };
  const { id } = await customer.post('/api/listings', cargo);
  const r = await carrier.post(`/api/listings/${id}/responses`, { message: 'Довезём и растаможим', turnkey: true });
  await customer.put(`/api/listings/${id}`, { ...cargo, flags: [] });
  assert.equal((await carrier.get('/api/responses')).outgoing.find((x) => x.id === r.id).status, 'declined');
  assert.equal((await customer.call('POST', `/api/responses/${r.id}/accept`)).status, 409);

  const b = await broker('Две Карточки');
  await b.post('/api/balance/topup', { amount: 20000 });
  const card = { category: 'broker', title: 'Растаможка в Хоргосе', cities: ['almaty'], description: 'Оформим за день', phone: '+77015550001' };
  const c1 = await b.post('/api/services', card);
  const c2 = await b.post('/api/services', { ...card, title: 'Растаможка в Алматы' });
  await b.post(`/api/services/${c1.id}/pay`);
  assert.equal((await b.call('POST', `/api/services/${c1.id}/pay`)).status, 409, 'та же карточка дважды за полминуты — повтор');
  await b.post(`/api/services/${c2.id}/pay`);
});
