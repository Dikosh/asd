// Логист без своих машин: принял груз заказчика, потом ищет машину на площадке. Найденная машина, её GPS и этапы
// попадают в рейс заказчика; отмена рейса с водителем снимает машину, отмена рейса заказчика закрывает поиск.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-search-'));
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
  return { call, get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b) };
}
let n = 0;
async function signIn(reg) {
  const c = client();
  const phone = `+7707666${String(++n).padStart(4, '0')}`;
  const { devCode } = await c.post('/api/auth/request-code', { phone });
  const v = await c.post('/api/auth/verify', { phone, code: devCode });
  c.me = await c.post('/api/auth/register', { regToken: v.regToken, accept: true, ...reg });
  return c;
}
const day = (k) => new Date(Date.now() + k * 86400_000).toISOString().slice(0, 10);
const cargo = (over = {}) => ({ kind: 'cargo', points: ['almaty', 'astana'], bodyType: 'tent', cargoType: 'building', weight: 10, volume: 40, loading: ['rear'],
  dateFrom: day(0), dateTo: day(3), rate: 400000, currency: 'KZT', pay: 'cashless_vat', ...over });

test('логист берёт груз без машины, находит водителя на площадке — машина, GPS и этапы видны заказчику', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Груз ТОО', companyForm: 'ТОО', role: 'customer' });
  const logist = await signIn({ name: 'Логист', companyName: 'Логистика ТОО', companyForm: 'ТОО', role: 'logist' });
  const driver = await signIn({ name: 'Водитель Серик', role: 'driver' });

  // отклик без машины, заказчик принимает — рейс ждёт машину
  const { id: lid } = await customer.post('/api/listings', cargo());
  const resp = await logist.post(`/api/listings/${lid}/responses`, { message: 'Возьмём, машину найдём', price: 400000 });
  const { tripId } = await customer.post(`/api/responses/${resp.id}/accept`);
  let main = await logist.get(`/api/trips/${tripId}`);
  assert.equal(main.confirmed, false);
  assert.deepEqual(main.truckSearch, { listingId: null, tripId: null, tripActive: false, canStart: true });
  assert.equal((await customer.get(`/api/trips/${tripId}`)).searchingTruck, false);

  // объявление «ищу машину» под этот рейс; второе такое же — нельзя
  const { id: sid } = await logist.post('/api/listings', cargo({ rate: 330000, parentTripId: tripId, trucks: 3 }));
  const again = await logist.call('POST', '/api/listings', cargo({ rate: 300000, parentTripId: tripId }));
  assert.equal(again.status, 409);
  assert.equal((await logist.get(`/api/listings/${sid}`)).trucks, 1, 'под один рейс — одна машина');
  main = await logist.get(`/api/trips/${tripId}`);
  assert.equal(main.truckSearch.listingId, sid);
  assert.equal(main.truckSearch.canStart, false);
  assert.equal((await customer.get(`/api/trips/${tripId}`)).searchingTruck, true, 'заказчик видит, что машину ищут');
  // чужой рейс — нельзя
  assert.equal((await driver.call('POST', '/api/listings', cargo({ parentTripId: tripId }))).status, 404);

  // водитель откликается, логист принимает — рейс с водителем связан с рейсом заказчика
  const dr = await driver.post(`/api/listings/${sid}/responses`, { message: 'Свободен завтра' });
  const { tripId: subId } = await logist.post(`/api/responses/${dr.id}/accept`);
  assert.equal((await logist.get(`/api/trips/${subId}`)).forTripId, tripId);
  assert.equal((await driver.get(`/api/trips/${subId}`)).forTripId, undefined, 'водитель не видит рейс заказчика');
  assert.equal((await driver.call('GET', `/api/trips/${tripId}`)).status, 404);
  assert.equal((await logist.get(`/api/trips/${tripId}`)).truckSearch.tripId, subId);

  // машину в рейсе заказчика теперь указывает водитель
  const manual = await logist.call('POST', `/api/trips/${tripId}/assign`, { brand: 'Volvo', plate: '777AAA02', driverName: 'Другой Водитель' });
  assert.equal(manual.status, 409);
  await driver.post(`/api/trips/${subId}/assign`, { brand: 'MAN', plate: '123 abc 02', driverName: 'Серик Водитель', driverPhone: '+77071112233' });
  let seen = await customer.get(`/api/trips/${tripId}`);
  assert.equal(seen.confirmed, true);
  assert.equal(seen.vehicle.plate, '123 ABC 02');
  assert.equal(seen.driver.name, 'Серик Водитель');
  assert.equal(seen.driver.userId, null, 'водитель чужой компании в рейс заказчика не записывается');
  assert.equal(seen.searchingTruck, false);
  assert.ok((await customer.get('/api/notifications')).some((x) => x.link === `/trip/${tripId}` && x.title === 'Перевозчик подтвердил рейс: {route}'));

  // GPS и этапы водителя идут в рейс заказчика
  await driver.post(`/api/trips/${subId}/gps`, { share: true });
  await driver.post(`/api/trips/${subId}/position`, { lat: 43.25, lon: 76.9 });
  await driver.post(`/api/trips/${subId}/stage`, { stage: 'to_loading' });
  seen = await customer.get(`/api/trips/${tripId}`);
  assert.equal(seen.shareGps, true);
  assert.equal(seen.position.lat, 43.25);
  assert.equal(seen.stage, 'to_loading');
  await new Promise((r) => setTimeout(r, 1600)); // точки чаще раза в полторы секунды не записываются
  await driver.post(`/api/trips/${subId}/positions`, { points: [{ lat: 43.3, lon: 76.95, at: new Date().toISOString() }] });
  assert.equal((await customer.get(`/api/trips/${tripId}`)).position.lat, 43.3);

  // водитель отменил рейс — машина снята, объявление снова в поиске
  await driver.post(`/api/trips/${subId}/cancel`);
  seen = await customer.get(`/api/trips/${tripId}`);
  assert.equal(seen.confirmed, false);
  assert.equal(seen.vehicle.plate, '');
  assert.equal(seen.searchingTruck, true);
  assert.ok((await customer.get('/api/notifications')).some((x) => x.title === 'Машина снята с рейса: {route}'));
  main = await logist.get(`/api/trips/${tripId}`);
  assert.equal(main.truckSearch.listingId, sid);
  // своей машиной логист теперь может подтвердить рейс сам
  await logist.post(`/api/trips/${tripId}/assign`, { brand: 'Volvo', plate: '777AAA02', driverName: 'Другой Водитель', driverPhone: '+77075556677' });

  // рейс заказчика отменён — искать машину больше не нужно
  await customer.post(`/api/trips/${tripId}/cancel`);
  assert.equal((await logist.get(`/api/listings/${sid}`)).status, 'closed');
});

test('компания со своими машинами подтверждает рейс как раньше', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Груз 2', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn({ name: 'Перевозчик', companyName: 'Парк 2', companyForm: 'ТОО', role: 'carrier' });
  const { id: lid } = await customer.post('/api/listings', cargo({ points: ['almaty', 'shymkent'] }));
  const resp = await carrier.post(`/api/listings/${lid}/responses`, { message: 'Есть машина' });
  const { tripId } = await customer.post(`/api/responses/${resp.id}/accept`);
  await carrier.post(`/api/trips/${tripId}/assign`, { brand: 'DAF', plate: '555BBB02', driverName: 'Ерлан Водитель', driverPhone: '+77073334455' });
  const t = await customer.get(`/api/trips/${tripId}`);
  assert.equal(t.confirmed, true);
  assert.equal(t.searchingTruck, false);
});
