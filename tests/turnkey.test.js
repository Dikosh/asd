// «Под ключ»: перевозчик (логист, экспедитор) берёт и перевозку, и растаможку одной ценой — рейс и оформление у одной компании.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-turnkey-'));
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
  const phone = `+7707555${String(++n).padStart(4, '0')}`;
  const { devCode } = await c.post('/api/auth/request-code', { phone });
  const v = await c.post('/api/auth/verify', { phone, code: devCode });
  c.me = await c.post('/api/auth/register', { regToken: v.regToken, accept: true, ...reg });
  return c;
}
const day = (k) => new Date(Date.now() + k * 86400_000).toISOString().slice(0, 10);
let w = 9;
// вес разный — иначе сервер сочтёт второе объявление повтором первого
const cargo = (flags) => ({ kind: 'cargo', points: ['almaty', 'taldykorgan'], bodyType: 'tent', cargoType: 'cement', weight: ++w, dateFrom: day(0), dateTo: day(2), rate: 200000, currency: 'KZT', flags });

test('под ключ: один отклик — рейс и растаможка у одной компании, брокерам отказ', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Груз Плюс', companyForm: 'ТОО', role: 'customer' });
  const logist = await signIn({ name: 'Логист', companyName: 'Жол Логистик', companyForm: 'ТОО', role: 'logist' });
  const broker = await signIn({ name: 'Брокер', companyName: 'Кеден', companyForm: 'ТОО', role: 'broker' });

  // без отметки «Нужен таможенный брокер» растаможку под ключ не предложить
  const plain = await customer.post('/api/listings', cargo([]));
  const r0 = await logist.call('POST', `/api/listings/${plain.id}/responses`, { message: 'Возьму с растаможкой', currency: 'KZT', turnkey: true });
  assert.equal(r0.status, 400);
  assert.equal(r0.data.error, 'turnkey');

  const { id } = await customer.post('/api/listings', cargo(['customs']));
  // брокер не предлагает «под ключ»: он не везёт груз
  const rb0 = await broker.call('POST', `/api/listings/${id}/responses`, { message: 'Под ключ', currency: 'KZT', turnkey: true });
  assert.equal(rb0.status, 400);
  await broker.post(`/api/listings/${id}/responses`, { message: 'Оформлю', price: 50000, currency: 'KZT' });
  await logist.post(`/api/listings/${id}/responses`, { message: 'Довезём и растаможим', price: 300000, currency: 'KZT', turnkey: true });

  const inc = (await customer.get('/api/responses')).incoming.filter((r) => r.listingId === id);
  const tk = inc.find((r) => r.turnkey === 1);
  assert.ok(tk, 'отклик «под ключ» виден заказчику с отметкой');
  assert.ok((await customer.get('/api/notifications')).some((x) => x.title === 'Отклик с растаможкой: {route}' || /растаможк/.test(x.title)));

  const acc = await customer.post(`/api/responses/${tk.id}/accept`);
  assert.ok(acc.tripId && acc.brokerJobId);

  // у логиста — рейс и оформление по нему; цена растаможки входит в рейс
  const jobs = await logist.get('/api/broker-jobs');
  const job = jobs.find((j) => j.id === acc.brokerJobId);
  assert.equal(job.myRole, 'broker');
  assert.equal(job.turnkey, true);
  assert.equal(job.tripId, acc.tripId);
  assert.equal(job.price, null);
  const trip = await customer.get(`/api/trips/${acc.tripId}`);
  assert.equal(trip.turnkeyJob.id, acc.brokerJobId);

  // отклик брокера отклонён — растаможку уже взяли
  const brokerOut = (await broker.get('/api/responses')).outgoing.find((r) => r.listingId === id);
  assert.equal(brokerOut.status, 'declined');
  const rb = await broker.call('POST', `/api/listings/${id}/responses`, { message: 'Ещё раз', currency: 'KZT' });
  assert.equal(rb.data.error, 'broker_chosen');

  // логист отмечает таможню, заказчик подтверждает; отдельного отзыва о растаможке нет — он общий, по рейсу
  await logist.post(`/api/broker-jobs/${job.id}/done`);
  await customer.post(`/api/broker-jobs/${job.id}/confirm`);
  const rv = await customer.call('POST', `/api/broker-jobs/${job.id}/review`, { rating: 5, text: '' });
  assert.equal(rv.data.error, 'turnkey');
});

test('под ключ: если брокер уже выбран — отклик с растаможкой не принять; отмена рейса отменяет растаможку', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Астана Груз', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn({ name: 'Перевозчик', companyName: 'Жүк Тасу', companyForm: 'ИП', role: 'carrier' });
  const broker = await signIn({ name: 'Брокер', companyName: 'Кеден Сервис', companyForm: 'ТОО', role: 'broker' });

  const a = await customer.post('/api/listings', cargo(['customs']));
  await carrier.post(`/api/listings/${a.id}/responses`, { message: 'С растаможкой', currency: 'KZT', turnkey: true });
  await broker.post(`/api/listings/${a.id}/responses`, { message: 'Оформлю', currency: 'KZT' });
  const inc = (await customer.get('/api/responses')).incoming.filter((r) => r.listingId === a.id);
  await customer.post(`/api/responses/${inc.find((r) => r.companyKind === 'broker').id}/accept`);
  const r = await customer.call('POST', `/api/responses/${inc.find((r) => r.turnkey === 1).id}/accept`);
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'broker_chosen');

  // второй груз: принят «под ключ», рейс отменён до выезда — растаможка тоже отменена, а брокеры снова могут откликаться
  const b = await customer.post('/api/listings', cargo(['customs']));
  await carrier.post(`/api/listings/${b.id}/responses`, { message: 'С растаможкой', currency: 'KZT', turnkey: true });
  const tk = (await customer.get('/api/responses')).incoming.find((x) => x.listingId === b.id);
  const acc = await customer.post(`/api/responses/${tk.id}/accept`);
  await customer.post(`/api/trips/${acc.tripId}/cancel`);
  const job = (await carrier.get('/api/broker-jobs')).find((j) => j.id === acc.brokerJobId);
  assert.equal(job.status, 'cancelled');
});
