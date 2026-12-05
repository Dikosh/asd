// «Под ключ»: перевозчик (логист, экспедитор) берёт и перевозку, и растаможку одной ценой — рейс и оформление у одной компании.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-turnkey-'));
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
  const phone = `+7707555${String(++n).padStart(4, '0')}`;
  const { devCode } = await c.post('/api/auth/request-code', { phone });
  const v = await c.post('/api/auth/verify', { phone, code: devCode });
  c.me = await c.post('/api/auth/register', { regToken: v.regToken, accept: true, ...reg });
  return c;
}
const day = (k) => new Date(Date.now() + k * 86400_000).toISOString().slice(0, 10);
let w = 9;
// вес разный — иначе сервер сочтёт второе объявление повтором первого
// таможенный брокер нужен только международному грузу — маршрут через границу
const cargo = (flags) => ({ kind: 'cargo', points: ['almaty', 'bishkek'], bodyType: 'tent', cargoType: 'cement', weight: ++w, dateFrom: day(0), dateTo: day(2), rate: 200000, currency: 'KZT', flags });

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
  const tk = inc.find((r) => r.turnkey === true);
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
  // растаможку взял брокер — отклик «перевозка + растаможка» отклонён с понятной причиной, принять его уже нельзя
  const tkId = inc.find((r) => r.turnkey === true).id;
  assert.equal((await carrier.get('/api/responses')).outgoing.find((x) => x.id === tkId).status, 'declined');
  assert.ok((await carrier.get('/api/notifications')).some((x) => x.title === 'Растаможку по грузу уже взяла другая компания: {route}'));
  assert.equal((await customer.call('POST', `/api/responses/${tkId}/accept`)).status, 409);
  // и новый отклик с растаможкой не принимается, а только на перевозку — да
  const again = await carrier.call('POST', `/api/listings/${a.id}/responses`, { message: 'Снова', currency: 'KZT', turnkey: true });
  assert.equal(again.data.error, 'broker_chosen');
  await carrier.post(`/api/listings/${a.id}/responses`, { message: 'Только перевозка', currency: 'KZT' });

  // второй груз: принят «под ключ», рейс отменён до выезда — растаможка тоже отменена, а брокеры снова могут откликаться
  const b = await customer.post('/api/listings', cargo(['customs']));
  await carrier.post(`/api/listings/${b.id}/responses`, { message: 'С растаможкой', currency: 'KZT', turnkey: true });
  const tk = (await customer.get('/api/responses')).incoming.find((x) => x.listingId === b.id);
  const acc = await customer.post(`/api/responses/${tk.id}/accept`);
  await customer.post(`/api/trips/${acc.tripId}/cancel`);
  const job = (await carrier.get('/api/broker-jobs')).find((j) => j.id === acc.brokerJobId);
  assert.equal(job.status, 'cancelled');
});

test('под ключ на 2 машины: растаможка общая для обоих рейсов, закрывается с последним рейсом', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Екі Көлік', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn({ name: 'Перевозчик', companyName: 'Екі Жүк', companyForm: 'ИП', role: 'carrier' });
  const l = await customer.post('/api/listings', { ...cargo(['customs']), trucks: 2 });
  await carrier.post(`/api/listings/${l.id}/responses`, { message: 'Две машины с растаможкой', currency: 'KZT', trucks: 2, turnkey: true });
  const tk = (await customer.get('/api/responses')).incoming.find((x) => x.listingId === l.id);
  const acc = await customer.post(`/api/responses/${tk.id}/accept`);
  const trips = (await carrier.get('/api/trips')).filter((x) => x.listingId === l.id).map((x) => x.id).sort((x, y) => x - y);
  assert.equal(trips.length, 2);
  for (const id of trips) assert.equal((await customer.get(`/api/trips/${id}`)).turnkeyJob.id, acc.brokerJobId);
  const job = async () => (await carrier.get('/api/broker-jobs')).find((j) => j.id === acc.brokerJobId);

  // первый рейс отменён — второй идёт, растаможка остаётся
  await customer.post(`/api/trips/${trips[0]}/cancel`);
  assert.equal((await job()).status, 'active');
  assert.equal((await customer.get(`/api/trips/${trips[1]}`)).turnkeyJob.status, 'active');

  // второй рейс доведён до конца (без GPS по согласию) — растаможка закрывается вместе с ним
  const t = trips[1];
  await carrier.post(`/api/trips/${t}/assign`, { brand: 'Volvo FH', plate: '123 ABC 02', driverName: 'Асхат Водитель', driverPhone: '+77070000001', noGps: true });
  await customer.post(`/api/trips/${t}/no-gps`, { agree: true });
  for (const stage of ['to_loading', 'loading', 'in_transit', 'unloading']) await carrier.post(`/api/trips/${t}/stage`, { stage });
  run(`UPDATE trip_events SET at = ? WHERE trip_id = ? AND stage = 'in_transit'`, new Date(Date.now() - 6 * 3600_000).toISOString(), t);
  await carrier.post(`/api/trips/${t}/stage`, { stage: 'delivered' });
  await customer.post(`/api/trips/${t}/complete`);
  assert.equal((await job()).status, 'completed');
});

test('под ключ: сорванный рейс не отменяет уже отмеченную растаможку', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Кеден Жүк', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn({ name: 'Перевозчик', companyName: 'Кеден Тасу', companyForm: 'ИП', role: 'carrier' });
  const l = await customer.post('/api/listings', cargo(['customs']));
  await carrier.post(`/api/listings/${l.id}/responses`, { message: 'С растаможкой', currency: 'KZT', turnkey: true });
  const tk = (await customer.get('/api/responses')).incoming.find((x) => x.listingId === l.id);
  const acc = await customer.post(`/api/responses/${tk.id}/accept`);
  await carrier.post(`/api/broker-jobs/${acc.brokerJobId}/done`);
  await customer.post(`/api/trips/${acc.tripId}/fail`, { reason: 'Машина не приехала на погрузку' });
  const job = (await carrier.get('/api/broker-jobs')).find((j) => j.id === acc.brokerJobId);
  assert.equal(job.status, 'done');
  // обычный рейс — предложить его без GPS можно (сервер подсказывает это экрану)
  assert.equal((await customer.get(`/api/trips/${acc.tripId}`)).canNoGps, true);
});
