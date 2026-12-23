// Правки сквозной проверки 23.12.2026: водитель узнаёт об отмене и снятии с рейса, брокер не размещает машины,
// «от владельцев» не действует на грузы, отклики отдают компанию целиком, груз в Telegram — словами.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-'));
process.env.DEMO_MODE = '1';
const { createApp } = await import('../server/index.js');
const { feedMessage } = await import('../server/tgfeed.js');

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
async function signIn(phone, reg) {
  const c = client();
  const { devCode } = await c.post('/api/auth/request-code', { phone });
  const v = await c.post('/api/auth/verify', { phone, code: devCode });
  const me = v.registered ? v : await c.post('/api/auth/register', { regToken: v.regToken, accept: true, ...reg });
  return Object.assign(c, { me });
}
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const cargo = (over = {}) => ({ kind: 'cargo', points: ['kostanay', 'astana'], bodyType: 'tent', cargoType: 'agro', weight: 20, dateFrom: day(0), dateTo: day(5), rate: 300000, ...over });
const titles = async (c) => (await c.get('/api/notifications')).map((n) => n.title);

let shipper; let owner; let driver;
async function newTrip() {
  const { id } = await shipper.post('/api/listings', cargo({ weight: 10 + Math.round(Math.random() * 1000) / 100 }));
  const r = await owner.post(`/api/listings/${id}/responses`, { message: 'Готовы', price: 290000 });
  return { listing: id, response: r.id, trip: (await shipper.post(`/api/responses/${r.id}/accept`)).tripId };
}

test('водитель из команды узнаёт об отмене, срыве и снятии с рейса', async () => {
  shipper = await signIn('+77061230001', { name: 'Логист', companyName: 'Астық', companyForm: 'ТОО', role: 'logist' });
  owner = await signIn('+77061230002', { name: 'Владелец', companyName: 'Тасымал', companyForm: 'ТОО', role: 'carrier' });
  await owner.post('/api/team/invite', { phone: '+77061230003', role: 'driver' });
  driver = await signIn('+77061230003', { name: 'Водитель', joinInvite: true });

  const car = { brand: 'Volvo', plate: '123 ABC 02' };
  const a = await newTrip();
  await owner.post(`/api/trips/${a.trip}/assign`, { ...car, driverUserId: driver.me.user.id });
  assert.ok((await titles(driver)).includes('Вас назначили на рейс: {route}'));
  await owner.post(`/api/trips/${a.trip}/assign`, { ...car, driverName: 'Другой', driverPhone: '+77061239999' });
  assert.ok((await titles(driver)).includes('Вас сняли с рейса: {route}'), 'сняли — ехать не нужно');

  await owner.post(`/api/trips/${a.trip}/assign`, { ...car, driverUserId: driver.me.user.id });
  await shipper.post(`/api/trips/${a.trip}/cancel`);
  assert.ok((await titles(driver)).includes('Рейс отменён: {route}'), 'отменил заказчик');

  const b = await newTrip();
  await owner.post(`/api/trips/${b.trip}/assign`, { ...car, driverUserId: driver.me.user.id });
  await owner.post(`/api/trips/${b.trip}/fail`, { reason: 'Машина сломалась' });
  assert.ok((await titles(driver)).includes('Рейс закрыт как сорванный: {route}'), 'закрыл свой же владелец');
});

test('водителю из команды открыты «Полезные телефоны»', async () => {
  assert.equal((await driver.call('GET', '/api/helplist')).status, 200);
});

test('таможенный брокер размещает груз, но не транспорт', async () => {
  const broker = await signIn('+77061230004', { name: 'Брокер', companyName: 'Кеден', companyForm: 'ТОО', role: 'broker' });
  const r = await broker.call('POST', '/api/listings', { kind: 'truck', points: ['almaty', 'astana'], brand: 'MAN', bodyType: 'tent', weight: 20, dateFrom: day(0), dateTo: day(3) });
  assert.equal(r.status, 409);
  await broker.post('/api/listings', cargo({ points: ['almaty', 'astana'] }));
});

test('«от владельцев» не прячет грузы логистов', async () => {
  const { id } = await shipper.post('/api/listings', cargo({ points: ['oral', 'aktobe'] }));
  assert.ok((await owner.get('/api/listings?kind=cargo&from=oral&direct=1')).items.some((x) => x.id === id));
});

test('в откликах — компания и ставка объявления: по ним показывается подтверждение', async () => {
  const { id } = await shipper.post('/api/listings', cargo({ points: ['aktau', 'atyrau'], rate: 250000 }));
  await owner.post(`/api/listings/${id}/responses`, { message: 'Поедем' });
  const r = (await shipper.get('/api/responses')).incoming.find((x) => x.listingId === id);
  assert.deepEqual([r.company.name, r.listingRate, r.listingCurrency], ['Тасымал', 250000, 'KZT']);
});

test('в Telegram груз назван словами на языке человека, без отметки «проверена»', () => {
  const l = { id: 1, kind: 'cargo', points: ['almaty', 'astana'], dateFrom: day(0), dateTo: day(0), cargoType: 'agro', company: { form: 'ТОО', name: 'Астық', verified: 'verified' } };
  assert.match(feedMessage(l, 'ru', 'q'), /Зерно и сельхозпродукция/);
  assert.doesNotMatch(feedMessage(l, 'en', 'q'), /agro|verified/);
});
