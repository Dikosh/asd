// Рейс глазами перевозчика: груз на несколько машин, подтверждение машины и водителя, водитель из команды, адреса.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-'));
process.env.DEMO_MODE = '1';
const { createApp } = await import('../server/index.js');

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
  return { call, get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b), put: (u, b) => ok('PUT', u, b) };
}
async function signIn(phone, reg) {
  const c = client();
  const { devCode } = await c.post('/api/auth/request-code', { phone });
  const v = await c.post('/api/auth/verify', { phone, code: devCode });
  const me = v.registered ? v : await c.post('/api/auth/register', { regToken: v.regToken, accept: true, ...reg });
  return Object.assign(c, { me });
}
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

test('груз на три машины: отклики, рейсы, закрытие объявления', async () => {
  const customer = await signIn('+77061110001', { name: 'Заказчик', companyName: 'Зерно Север', companyForm: 'ТОО', role: 'customer' });
  const carrierA = await signIn('+77061110002', { name: 'Перевозчик А', companyName: 'Тасымал А', companyForm: 'ТОО', role: 'carrier' });
  const carrierB = await signIn('+77061110003', { name: 'Перевозчик Б', companyName: 'Тасымал Б', companyForm: 'ИП', role: 'carrier' });

  const { id } = await customer.post('/api/listings', {
    kind: 'cargo', points: ['kostanay', 'astana'], bodyType: 'grain', cargoType: 'agro', weight: 22, dateFrom: day(0), dateTo: day(5), rate: 300000,
    trucks: 3, loadAddress: 'Элеватор, ул. Промышленная 12', unloadAddress: 'Мелькомбинат', loadTime: '7:00–15:00',
  });
  let l = await carrierA.get(`/api/listings/${id}`);
  assert.deepEqual([l.trucks, l.booked, l.full, l.loadAddress, l.loadTime], [3, 0, false, 'Элеватор, ул. Промышленная 12', '7:00–15:00']);

  // перевозчик А предлагает две машины, Б — одну; больше, чем осталось, предложить нельзя
  assert.equal((await carrierA.call('POST', `/api/listings/${id}/responses`, { message: 'Дам пять', trucks: 5 })).status, 409);
  const vA = await carrierA.post('/api/vehicles', { brand: 'Howo', plate: '111 AAA 10', bodyType: 'grain' });
  assert.equal((await carrierB.call('POST', `/api/listings/${id}/responses`, { message: 'чужая машина', vehicleId: vA.id })).status, 404, 'машину из чужого парка указать нельзя');
  const rA = await carrierA.post(`/api/listings/${id}/responses`, { message: 'Две машины', trucks: 2, price: 290000 });
  const rB = await carrierB.post(`/api/listings/${id}/responses`, { message: 'Одна', price: 310000 });
  const own = await customer.get(`/api/listings/${id}`);
  assert.equal(own.responses.find((r) => r.id === rA.id).trucks, 2);

  // принятие отклика А создаёт два рейса; объявление остаётся в поиске — нужна ещё одна машина
  await customer.post(`/api/responses/${rA.id}/accept`);
  l = await customer.get(`/api/listings/${id}`);
  assert.deepEqual([l.booked, l.full, l.trips.length], [2, false, 2]);
  assert.ok((await carrierB.get('/api/listings?kind=cargo&from=kostanay')).items.some((x) => x.id === id), 'объявление ещё ищет машину');
  assert.equal((await carrierA.get(`/api/listings/${id}`)).trips.length, 2, 'перевозчик видит свои рейсы');
  assert.equal((await carrierB.get(`/api/listings/${id}`)).trips.length, 0, 'чужие рейсы не видны');

  // принятие Б — все машины найдены, объявление скрыто из поиска, новые отклики не принимаются
  await customer.post(`/api/responses/${rB.id}/accept`);
  l = await customer.get(`/api/listings/${id}`);
  assert.deepEqual([l.booked, l.full], [3, true]);
  assert.equal((await carrierB.get('/api/listings?kind=cargo&from=kostanay')).items.some((x) => x.id === id), false);
  const late = await signIn('+77061110004', { name: 'Опоздал', companyName: 'Поздно', companyForm: 'ИП', role: 'carrier' });
  assert.equal((await late.call('POST', `/api/listings/${id}/responses`, { message: 'я тоже' })).status, 409);

  // отмена одного рейса освобождает место
  const tripB = l.trips.find((x) => x.carrierName === 'Тасымал Б');
  await carrierB.post(`/api/trips/${tripB.id}/cancel`);
  assert.equal((await customer.get(`/api/listings/${id}`)).full, false);

  // сорванный рейс не закрывает объявление, пока идут остальные
  const [t1, t2] = (await customer.get(`/api/listings/${id}`)).trips.filter((x) => x.status === 'active');
  await customer.post(`/api/trips/${t1.id}/fail`, { reason: 'Машина не приехала на погрузку' });
  assert.equal((await customer.get(`/api/listings/${id}`)).status, 'active');
  // адреса фиксируются в условиях рейса
  const trip2 = await carrierA.get(`/api/trips/${t2.id}`);
  assert.deepEqual([trip2.loadAddress, trip2.unloadAddress, trip2.loadTime], ['Элеватор, ул. Промышленная 12', 'Мелькомбинат', '7:00–15:00']);
});

test('водитель из команды видит только назначенные рейсы', async () => {
  const customer = await signIn('+77061120001', { name: 'Заказчик', companyName: 'Груз Юг', companyForm: 'ТОО', role: 'customer' });
  const owner = await signIn('+77061120002', { name: 'Владелец', companyName: 'Парк Юг', companyForm: 'ТОО', role: 'carrier' });
  await owner.post('/api/team/invite', { phone: '+77061120003', role: 'driver' });
  const driver = await signIn('+77061120003', { name: 'Водитель Асхат', joinInvite: true });

  const trips = [];
  for (const to of ['almaty', 'taraz']) {
    const { id } = await customer.post('/api/listings', { kind: 'cargo', points: ['shymkent', to], weight: 10, dateFrom: day(0), dateTo: day(3) });
    const r = await owner.post(`/api/listings/${id}/responses`, { message: 'Беру' });
    trips.push((await customer.post(`/api/responses/${r.id}/accept`)).tripId);
  }
  assert.equal((await driver.get('/api/trips')).length, 0, 'пока не назначен — рейсов не видит');
  assert.equal((await driver.call('POST', `/api/trips/${trips[0]}/assign`, { brand: 'X', plate: '1234', driverName: 'Я', driverPhone: '+77010000000' })).status, 403, 'водитель сам себя не назначает');

  await owner.post(`/api/trips/${trips[0]}/assign`, { brand: 'Scania', plate: '777 ZZZ 13', driverUserId: driver.me.user.id });
  const mine = await driver.get('/api/trips');
  assert.deepEqual(mine.map((x) => x.id), [trips[0]]);
  assert.equal(mine[0].driver.name, 'Водитель Асхат', 'имя и телефон берутся из профиля водителя');
  assert.equal(mine[0].price, null, 'водитель не видит цену');
  assert.equal((await driver.call('GET', `/api/trips/${trips[1]}`)).status, 404, 'чужой рейс компании недоступен');
  assert.equal((await driver.get('/api/me')).counters.trips, 1);
  // водитель ведёт свой рейс сам
  await driver.post(`/api/trips/${trips[0]}/gps`, { share: true });
  await driver.post(`/api/trips/${trips[0]}/stage`, { stage: 'to_loading' });
  assert.equal((await driver.call('POST', `/api/trips/${trips[1]}/gps`, { share: true })).status, 404);
  // в заявке на перевозку — назначенный водитель, а не владелец аккаунта перевозчика
  const doc = await customer.get(`/api/trips/${trips[0]}`);
  assert.equal(doc.driver.name, 'Водитель Асхат');
  assert.notEqual(doc.driver.phone, doc.carrier.phone);
});

test('файлы в чате и рейсе: фото, ТТН, доступ только участникам', async () => {
  const customer = await signIn('+77061130001', { name: 'Заказчик', companyName: 'Док Груз', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn('+77061130002', { name: 'Перевозчик', companyName: 'Док Транс', companyForm: 'ТОО', role: 'carrier' });
  const stranger = await signIn('+77061130003', { name: 'Чужой', companyName: 'Чужие', companyForm: 'ИП', role: 'carrier' });
  const pdf = Buffer.from('%PDF-1.4 test ttn').toString('base64');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');

  const { id } = await customer.post('/api/listings', { kind: 'cargo', points: ['almaty', 'taraz'], weight: 5, dateFrom: day(0), dateTo: day(3) });
  const r = await carrier.post(`/api/listings/${id}/responses`, { message: 'Беру' });
  // файл в чате — сообщение со ссылкой на файл
  const sent = await carrier.post(`/api/chats/${r.chatId}/files`, { filename: 'техпаспорт.pdf', mime: 'application/pdf', data: pdf });
  const msgs = await customer.get(`/api/chats/${r.chatId}/messages`);
  const withFile = msgs.find((m) => m.file);
  assert.deepEqual([withFile.file.id, withFile.file.filename], [sent.fileId, 'техпаспорт.pdf']);
  assert.equal((await customer.call('GET', `/api/files/${sent.fileId}`)).status, 200);
  assert.equal((await stranger.call('GET', `/api/files/${sent.fileId}`)).status, 404, 'чужой файл чата недоступен');
  // содержимое должно совпадать с типом
  assert.equal((await carrier.call('POST', `/api/chats/${r.chatId}/files`, { filename: 'x.pdf', mime: 'application/pdf', data: Buffer.from('MZ fake exe file').toString('base64') })).status, 400);
  assert.equal((await carrier.call('POST', `/api/chats/${r.chatId}/files`, { filename: 'x.exe', mime: 'application/x-msdownload', data: pdf })).status, 400);

  // файлы рейса: обе стороны и водитель по ссылке
  const { tripId } = await customer.post(`/api/responses/${r.id}/accept`);
  await customer.post(`/api/trips/${tripId}/files`, { kind: 'ttn', filename: 'ТТН.pdf', mime: 'application/pdf', data: pdf });
  const trip = await carrier.get(`/api/trips/${tripId}`);
  const driverToken = trip.driverToken;
  const viaLink = client();
  await viaLink.post(`/api/drive/${driverToken}/files`, { kind: 'photo', filename: 'груз.png', mime: 'image/png', data: png });
  const files = (await customer.get(`/api/trips/${tripId}`)).files;
  assert.deepEqual(files.map((f) => f.kind), ['ttn', 'photo']);
  assert.equal(files[1].byDriverLink, true, 'видно, что файл прислал водитель по ссылке');
  assert.equal((await viaLink.call('GET', `/api/drive/${driverToken}/files/${files[0].id}`)).status, 200, 'водитель по ссылке видит документы рейса');
  assert.equal((await stranger.call('GET', `/api/files/${files[0].id}`)).status, 404);
  assert.equal((await client().call('GET', `/api/track/${trip.trackToken}`)).data.files, undefined, 'получателю по ссылке документы не показываются');
  assert.ok((await customer.get('/api/notifications')).some((n) => n.title === 'Новый документ в рейсе: {route}'));
});

test('ТТН и путевой лист: правки бланка у каждой стороны свои, путевой лист — только перевозчику, водителю закрыто', async () => {
  const customer = await signIn('+77061140001', { name: 'Заказчик', companyName: 'Бланк Груз', companyForm: 'ТОО', role: 'customer' });
  const owner = await signIn('+77061140002', { name: 'Перевозчик', companyName: 'Бланк Парк', companyForm: 'ТОО', role: 'carrier' });
  const stranger = await signIn('+77061140004', { name: 'Посторонний', companyName: 'Чужая', companyForm: 'ИП', role: 'carrier' });
  await owner.post('/api/team/invite', { phone: '+77061140003', role: 'driver' });
  const driver = await signIn('+77061140003', { name: 'Водитель Ерлан', joinInvite: true });
  const { id } = await customer.post('/api/listings', { kind: 'cargo', points: ['karaganda', 'astana'], weight: 18, dateFrom: day(0), dateTo: day(2) });
  const r = await owner.post(`/api/listings/${id}/responses`, { message: 'Беру' });
  const { tripId } = await customer.post(`/api/responses/${r.id}/accept`);
  await owner.post(`/api/trips/${tripId}/assign`, { brand: 'MAN', plate: '555 BBB 09', driverUserId: driver.me.user.id });

  // пока никто не правил — пустые правки, бланк собирается из рейса
  assert.deepEqual((await customer.get(`/api/trips/${tripId}/docs/ttn`)).data, {});
  await customer.put(`/api/trips/${tripId}/docs/ttn`, { data: { consigneeName: 'ТОО «Мелькомбинат»', cargoPlaces: '33' } });
  await owner.put(`/api/trips/${tripId}/docs/ttn`, { data: { carrierAddress: 'Караганда, ул. Ленина 1' } });
  assert.deepEqual((await customer.get(`/api/trips/${tripId}/docs/ttn`)).data, { consigneeName: 'ТОО «Мелькомбинат»', cargoPlaces: '33' }, 'у заказчика — его правки');
  assert.deepEqual((await owner.get(`/api/trips/${tripId}/docs/ttn`)).data, { carrierAddress: 'Караганда, ул. Ленина 1' }, 'у перевозчика — свои');

  // путевой лист — документ перевозчика
  await owner.put(`/api/trips/${tripId}/docs/waybill`, { data: { odoStart: '412 300', fuelKind: 'ДТ' } });
  assert.equal((await owner.get(`/api/trips/${tripId}/docs/waybill`)).data.fuelKind, 'ДТ');
  assert.equal((await customer.call('GET', `/api/trips/${tripId}/docs/waybill`)).status, 403);
  assert.equal((await customer.call('PUT', `/api/trips/${tripId}/docs/waybill`, { data: { odoStart: '1' } })).status, 403);

  // посторонним, водителю и несуществующему документу — нет
  assert.equal((await stranger.call('GET', `/api/trips/${tripId}/docs/ttn`)).status, 404);
  assert.equal((await driver.call('GET', `/api/trips/${tripId}/docs/ttn`)).status, 403, 'водитель бланки не правит');
  assert.equal((await driver.call('PUT', `/api/trips/${tripId}/docs/ttn`, { data: {} })).status, 403);
  assert.equal((await owner.call('GET', `/api/trips/${tripId}/docs/cmr`)).status, 404);

  // проверка полей: имя поля — латиница, значение — до 500 знаков, полей — не больше 80
  assert.equal((await owner.call('PUT', `/api/trips/${tripId}/docs/ttn`, { data: { 'bad key': 'x' } })).status, 400);
  assert.equal((await owner.call('PUT', `/api/trips/${tripId}/docs/ttn`, { data: { note: 'x'.repeat(501) } })).status, 400);
  assert.equal((await owner.call('PUT', `/api/trips/${tripId}/docs/ttn`, { data: Object.fromEntries(Array.from({ length: 81 }, (_, i) => [`f${i}`, 'x'])) })).status, 400);
  // «Заполнить из рейса» — пустые правки
  await owner.put(`/api/trips/${tripId}/docs/ttn`, { data: {} });
  assert.deepEqual((await owner.get(`/api/trips/${tripId}/docs/ttn`)).data, {});
});
