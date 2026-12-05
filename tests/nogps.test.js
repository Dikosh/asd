// Рейс без GPS по согласию сторон: перевозчик предлагает при подтверждении рейса, заказчик соглашается — этапы без проверки по карте.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-nogps-'));
process.env.DEMO_MODE = '1';
const { createApp } = await import('../server/index.js');
const { run } = await import('../server/db.js');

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
const titles = async (c) => (await c.get('/api/notifications')).map((x) => x.title);
const assign = { brand: 'Volvo FH', plate: '123 ABC 02', driverName: 'Асхат Водитель', driverPhone: '+77070000001' };

async function tripFor() {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Груз Плюс', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn({ name: 'Перевозчик', companyName: 'Жол Жүк', companyForm: 'ИП', role: 'carrier' });
  const { id } = await customer.post('/api/listings', { kind: 'cargo', points: ['almaty', 'taldykorgan'], bodyType: 'tent', cargoType: 'cement', weight: 10, dateFrom: day(0), dateTo: day(2), rate: 200000, currency: 'KZT' });
  await carrier.post(`/api/listings/${id}/responses`, { message: 'Возьму', currency: 'KZT' });
  const r = (await customer.get('/api/responses')).incoming[0];
  const { tripId } = await customer.post(`/api/responses/${r.id}/accept`);
  return { customer, carrier, tripId };
}

test('рейс без GPS: только с согласия заказчика, этапы без проверки по карте, но не быстрее маршрута', async () => {
  const { customer, carrier, tripId } = await tripFor();
  // новые типы груза принимаются
  assert.equal((await customer.get(`/api/trips/${tripId}`)).cargoType, 'cement');

  await carrier.post(`/api/trips/${tripId}/assign`, { ...assign, noGps: true });
  assert.equal((await customer.get(`/api/trips/${tripId}`)).noGps, 'asked');
  assert.ok((await titles(customer)).includes('Перевозчик предлагает рейс без GPS: {route}'));
  // пока заказчик не согласился, без GPS не начать
  assert.equal((await carrier.call('POST', `/api/trips/${tripId}/stage`, { stage: 'to_loading' })).data.error, 'gps_required');
  // соглашается только заказчик
  assert.equal((await carrier.call('POST', `/api/trips/${tripId}/no-gps`, { agree: true })).status, 403);
  // отказ — снова нужен GPS
  await customer.post(`/api/trips/${tripId}/no-gps`, { agree: false });
  assert.equal((await carrier.get(`/api/trips/${tripId}`)).noGps, null);
  assert.ok((await titles(carrier)).includes('Заказчик просит рейс с GPS: {route}'));
  assert.equal((await customer.call('POST', `/api/trips/${tripId}/no-gps`, { agree: true })).status, 409);

  // второе предложение — согласие
  await carrier.post(`/api/trips/${tripId}/assign`, { ...assign, noGps: true });
  await customer.post(`/api/trips/${tripId}/no-gps`, { agree: true });
  assert.equal((await carrier.get(`/api/trips/${tripId}`)).noGps, 'agreed');
  assert.ok((await titles(carrier)).includes('Заказчик согласился на рейс без GPS: {route}'));
  for (const stage of ['to_loading', 'loading', 'in_transit', 'unloading']) await carrier.post(`/api/trips/${tripId}/stage`, { stage });
  // доставка «за минуту» не проходит и без GPS
  const fast = await carrier.call('POST', `/api/trips/${tripId}/stage`, { stage: 'delivered' });
  assert.equal(fast.status, 409);
  assert.equal(fast.data.error, 'too_fast');
  run(`UPDATE trip_events SET at = ? WHERE trip_id = ? AND stage = 'in_transit'`, new Date(Date.now() - 6 * 3600_000).toISOString(), tripId);
  await carrier.post(`/api/trips/${tripId}/stage`, { stage: 'delivered' });
  await customer.post(`/api/trips/${tripId}/complete`);
  assert.equal((await customer.get(`/api/trips/${tripId}`)).status, 'completed');

  // отзыв по рейсу без GPS идёт в рейтинг, как по обычному (решение владельца 05.12.2026)
  run(`UPDATE companies SET verified = 'verified' WHERE id = ?`, (await customer.get('/api/me')).company.id);
  await customer.post(`/api/trips/${tripId}/review`, { rating: 4, text: '' });
  await carrier.post(`/api/trips/${tripId}/review`, { rating: 5, text: '' });
  assert.equal((await carrier.get('/api/me')).company.rating, 4);
});

test('рейс без GPS: перевозчик может вернуть GPS до выезда; после выезда согласие не меняется', async () => {
  const { customer, carrier, tripId } = await tripFor();
  await carrier.post(`/api/trips/${tripId}/assign`, { ...assign, noGps: true });
  await customer.post(`/api/trips/${tripId}/no-gps`, { agree: true });
  await carrier.post(`/api/trips/${tripId}/assign`, { ...assign, noGps: false });
  assert.equal((await customer.get(`/api/trips/${tripId}`)).noGps, null);
  assert.ok((await titles(customer)).includes('Рейс снова с GPS: {route}'));
  // замена машины без поля noGps уговор не трогает
  await carrier.post(`/api/trips/${tripId}/assign`, { ...assign, noGps: true });
  await customer.post(`/api/trips/${tripId}/no-gps`, { agree: true });
  await carrier.post(`/api/trips/${tripId}/assign`, { ...assign, plate: '777 ZZZ 02' });
  assert.equal((await customer.get(`/api/trips/${tripId}`)).noGps, 'agreed');
});
