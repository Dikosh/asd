// Находки проверки «ролями» 05.12.2026, часть про GPS, «без GPS» и перегон (отдельный файл: свой счёт входов с одного адреса).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-qa-gps-'));
process.env.DEMO_MODE = '1';
delete process.env.OSRM_URL;
delete process.env.FCM_SERVICE_ACCOUNT;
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

async function gpsTrip() {
  const customer = await customerOf('GPS Груз');
  const carrier = await carrierOf('GPS Транс');
  const { tripId } = await tripBetween(customer, carrier);
  await carrier.post(`/api/trips/${tripId}/assign`, { brand: 'Volvo FH', plate: '321 GPS 02', driverName: 'Серик Водитель', driverPhone: '+77071119900' });
  await carrier.post(`/api/trips/${tripId}/gps`, { share: true });
  return { customer, carrier, tripId };
}
const ago = (s) => new Date(Date.now() - s * 1000).toISOString();

test('GPS: пачка без связи после живой точки не теряется', async () => {
  const { customer, carrier, tripId } = await gpsTrip();
  // живая точка пришла раньше пачки, накопленной без связи
  await carrier.post(`/api/trips/${tripId}/position`, { lat: 43.30, lon: 76.95 });
  const batch = [ago(300), ago(240), ago(180)].map((at, i) => ({ lat: 43.25 + i * 0.01, lon: 76.90 + i * 0.01, at }));
  const r = await carrier.post(`/api/trips/${tripId}/positions`, { points: batch });
  assert.equal(r.saved, 3, 'участок пути из пачки сохранён');
  const t = await customer.get(`/api/trips/${tripId}`);
  assert.equal(t.position.lat, 43.30, 'текущая позиция — по времени точки, а не по порядку прихода');
  assert.equal(t.track[0][0] ?? t.track[0].lat, 43.25, 'путь идёт по времени');
  // повтор той же пачки — не дубли
  assert.equal((await carrier.post(`/api/trips/${tripId}/positions`, { points: batch })).saved, 0);
  // понятный текст про число точек, а не «Маршрут: не длиннее 300 симв.»
  const many = Array.from({ length: 301 }, (_, i) => ({ lat: 43, lon: 76, at: ago(1000 - i) }));
  assert.match((await carrier.call('POST', `/api/trips/${tripId}/positions`, { points: many })).data.message, /точек GPS/);
});

test('без GPS: согласие можно отозвать до выезда; перегон с «без GPS» не меняет машину молча', async () => {
  const customer = await customerOf('Согласие Груз');
  const carrier = await carrierOf('Согласие Транс');
  const { tripId } = await tripBetween(customer, carrier);
  await carrier.post(`/api/trips/${tripId}/assign`, { brand: 'Volvo FH', plate: '111 NOG 02', driverName: 'Ерлан Водитель', driverPhone: '+77071119901', noGps: true });
  await customer.post(`/api/trips/${tripId}/no-gps`, { agree: true });
  assert.equal((await customer.get(`/api/trips/${tripId}`)).noGps, 'agreed');
  await customer.post(`/api/trips/${tripId}/no-gps`, { agree: false });
  assert.equal((await customer.get(`/api/trips/${tripId}`)).noGps ?? null, null);
  assert.ok((await carrier.get('/api/notifications')).some((x) => x.body === 'Заказчик отозвал согласие на рейс без GPS'));

  const owner = await customerOf('Перегон Груз');
  const reloc = await signIn({ name: 'Перегонщик Тестов', role: 'driver' });
  await reloc.put('/api/relocator', { relocator: true, licenses: ['C'], cityId: 'almaty' });
  const { id } = await owner.post('/api/listings', { kind: 'relocation', vehicleKind: 'truck', points: ['almaty', 'astana'], brand: 'КамАЗ 65115', licenses: ['C', 'CE'], dateFrom: day(0), dateTo: day(3), rate: 90000, currency: 'KZT' });
  const resp = await reloc.post(`/api/listings/${id}/responses`, { message: 'Перегоню', currency: 'KZT' });
  const { tripId: rt } = await owner.post(`/api/responses/${resp.id}/accept`);
  const before = (await owner.get(`/api/trips/${rt}`)).vehicle.plate;
  const r = await reloc.call('POST', `/api/trips/${rt}/assign`, { brand: 'КамАЗ 65115', plate: '999 NEW 02', driverName: 'Перегонщик Тестов', driverPhone: reloc.phone, noGps: true });
  assert.equal(r.status, 409);
  assert.equal((await owner.get(`/api/trips/${rt}`)).vehicle.plate, before, 'отказ — до замены номера');
});

test('перегон: откликается только перегонщик с подходящими правами, машин — не больше перегонщиков', async () => {
  const owner = await customerOf('Перегон Права');
  const { id } = await owner.post('/api/listings', { kind: 'relocation', vehicleKind: 'truck', points: ['almaty', 'astana'], brand: 'MAN TGS', licenses: ['C', 'CE'], dateFrom: day(0), dateTo: day(3), rate: 90000, currency: 'KZT', trucks: 3 });
  const nobody = await carrierOf('Без Профиля');
  assert.equal((await nobody.call('POST', `/api/listings/${id}/responses`, { message: 'Возьму' })).data.error, 'relocator');
  const onlyB = await signIn({ name: 'Права Бэ', role: 'driver' });
  await onlyB.put('/api/relocator', { relocator: true, licenses: ['B'], cityId: 'almaty' });
  assert.equal((await onlyB.call('POST', `/api/listings/${id}/responses`, { message: 'Возьму' })).data.error, 'licenses');
  const ce = await signIn({ name: 'Права Сэ', role: 'driver' });
  await ce.put('/api/relocator', { relocator: true, licenses: ['CE'], cityId: 'almaty' });
  assert.equal((await ce.call('POST', `/api/listings/${id}/responses`, { message: 'Все три', trucks: 3 })).data.error, 'trucks');
  await ce.post(`/api/listings/${id}/responses`, { message: 'Одну перегоню' });
  // каталог: неизвестная категория — никого, а не всех
  assert.deepEqual(await owner.get('/api/relocators?lic=ZZ'), []);
});
