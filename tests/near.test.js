// Грузы рядом для водителя на своей машине: уведомление без сохранённого поиска, по городу, GPS и машине; отключение в настройках.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-near-'));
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
  return { call, get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b), patch: (u, b) => ok('PATCH', u, b) };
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
const customer = () => signIn({ name: 'Заказчик', companyName: `Заказчик ${n + 1}`, companyForm: 'ТОО', role: 'customer' });
const soloDriver = async (cityId) => {
  const d = await signIn({ name: `Водитель ${n + 1}`, role: 'driver' });
  if (cityId) await d.call('PATCH', '/api/company', { cityId });
  return d;
};
const day = (k) => new Date(Date.now() + k * 86400_000).toISOString().slice(0, 10);
const cargo = (over = {}) => ({ kind: 'cargo', points: ['kaskelen', 'astana'], bodyType: 'tent', cargoType: 'building', weight: 10, volume: 40, loading: ['rear'],
  dateFrom: day(0), dateTo: day(3), rate: 300000, currency: 'KZT', pay: 'cashless_vat', ...over });
const near = async (c, id) => (await c.get('/api/notifications')).filter((x) => x.link === `/listing/${id}` && x.vars.near === 1);

test('груз рядом: водителю на своей машине без подписки, дальний и чужой роли — нет', async () => {
  const almaty = await soloDriver('almaty');
  const noCity = await soloDriver(null);
  const carrier = await signIn({ name: 'Перевозчик', companyName: 'Парк', companyForm: 'ТОО', role: 'carrier' });
  await carrier.patch('/api/company', { cityId: 'almaty' });

  const { id } = await (await customer()).post('/api/listings', cargo());
  const [note] = await near(almaty, id);
  assert.ok(note, 'водитель в Алматы получил груз из Каскелена');
  assert.equal(note.body, 'Погрузка рядом с вами');
  assert.equal((await near(noCity, id)).length, 0, 'без города и рейсов — не знаем, где он');
  assert.equal((await carrier.get('/api/notifications')).filter((x) => x.vars?.near).length, 0, 'перевозчику-компании — по подпискам, как раньше');

  const far = await (await customer()).post('/api/listings', cargo({ points: ['shymkent', 'astana'] }));
  assert.equal((await near(almaty, far.id)).length, 0, 'погрузка дальше 150 км');

  const truck = await (await customer()).post('/api/listings', { ...cargo(), kind: 'truck' });
  assert.equal((await near(almaty, truck.id)).length, 0, 'о свободных машинах водителю не пишем');
});

test('груз рядом: под машину водителя, по последней точке GPS, отключение в настройках', async () => {
  const d = await soloDriver('almaty');
  await d.post('/api/vehicles', { brand: 'MAN', plate: '123ABC02', bodyType: 'ref', weight: 20 });
  const tent = await (await customer()).post('/api/listings', cargo());
  assert.equal((await near(d, tent.id)).length, 0, 'тент не подходит под рефрижератор');
  const heavy = await (await customer()).post('/api/listings', cargo({ bodyType: 'ref', weight: 25 }));
  assert.equal((await near(d, heavy.id)).length, 0, 'тяжелее, чем машина везёт');
  const ref = await (await customer()).post('/api/listings', cargo({ bodyType: 'ref', weight: 18 }));
  assert.equal((await near(d, ref.id))[0]?.body, 'Погрузка рядом с вами, подходит под вашу машину');

  // город в профиле — Шымкент, но последняя точка GPS — под Алматы: груз из Каскелена приходит
  const g = await soloDriver('shymkent');
  run(`INSERT INTO trips(listing_id, customer_user, customer_company, carrier_user, carrier_company, track_token, status) VALUES(?, ?, ?, ?, ?, ?, 'completed')`,
    ref.id, d.me.user.id, d.me.company.id, g.me.user.id, g.me.company.id, 'near-test-token');
  run(`INSERT INTO positions(trip_id, lat, lon) VALUES((SELECT id FROM trips WHERE track_token = 'near-test-token'), 43.24, 76.89)`);
  const byGps = await (await customer()).post('/api/listings', cargo());
  assert.equal((await near(g, byGps.id)).length, 1, 'по свежей точке GPS');

  await g.patch('/api/me', { settings: { nearCargo: false } });
  assert.equal((await g.get('/api/me')).user.settings.nearCargo, false);
  const off = await (await customer()).post('/api/listings', cargo());
  assert.equal((await near(g, off.id)).length, 0, 'выключено в настройках');
});
