// Возможности, перенесённые с привычных бирж (fa-fa и др.): проверка компании по номеру телефона, каталог по городу
// («Логисты по городам») и справочник «Полезные телефоны».
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-fafa-'));
process.env.DEMO_MODE = '1';
delete process.env.OSRM_URL;
delete process.env.FCM_SERVICE_ACCOUNT;
const { createApp } = await import('../server/index.js');
const { seed } = await import('../server/seed.js');

let server;
let base;
before(async () => {
  seed();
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
  return { call, get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b), patch: (u, b) => ok('PATCH', u, b), del: (u) => ok('DELETE', u) };
}
async function demo(role) {
  const c = client();
  c.me = await c.post('/api/auth/demo', { role });
  return c;
}

test('проверка компании по номеру телефона: точное совпадение, скрытый номер не находится', async () => {
  const customer = await demo('customer');
  const carrier = await demo('carrier');
  const phone = carrier.me.user.phone;
  const local = phone.replace(/^\+7/, '8'); // привычная запись 8 701 …
  const found = await customer.get(`/api/companies?q=${encodeURIComponent(local)}`);
  assert.ok(found.some((c) => c.id === carrier.me.company.id), 'компания найдена по номеру');
  assert.ok(found.every((c) => !('phone' in c)), 'номер в ответе не возвращается');
  // часть номера — не поиск по телефону
  const part = await customer.get(`/api/companies?q=${encodeURIComponent(phone.slice(-5))}`);
  assert.ok(!part.some((c) => c.id === carrier.me.company.id));
  await carrier.patch('/api/me', { settings: { showPhone: false } });
  const hidden = await customer.get(`/api/companies?q=${encodeURIComponent(local)}`);
  assert.ok(!hidden.some((c) => c.id === carrier.me.company.id), 'скрытый номер не выдаёт компанию');
  await carrier.patch('/api/me', { settings: { showPhone: true } });
});

test('каталог по городу и роли — «Логисты по городам»', async () => {
  const customer = await demo('customer');
  const all = await customer.get('/api/companies?kind=logist');
  const city = all.find((c) => c.cityId)?.cityId;
  assert.ok(city, 'в демо есть логист с городом');
  const inCity = await customer.get(`/api/companies?kind=logist&city=${city}`);
  assert.ok(inCity.length > 0 && inCity.every((c) => c.cityId === city && c.kind === 'logist'));
  // неизвестный город — фильтр не применяется
  assert.equal((await customer.get('/api/companies?kind=logist&city=nowhere')).length, all.length);
});

test('полезные телефоны: добавляет только администратор, видят все по городу', async () => {
  const admin = await demo('admin');
  const carrier = await demo('carrier');
  const body = { cityId: 'almaty', category: 'warmbox', name: 'Тёплый бокс «Тест»', phone: '8 701 555 44 33', address: 'Северное кольцо, 1', note: 'круглосуточно' };
  assert.equal((await carrier.call('POST', '/api/admin/helplist', body)).status, 403);
  assert.equal((await admin.call('POST', '/api/admin/helplist', { ...body, category: 'casino' })).status, 400);
  const { id } = await admin.post('/api/admin/helplist', body);
  const list = await carrier.get('/api/helplist');
  assert.ok(list.cities.some((c) => c.cityId === 'almaty' && c.n >= 1));
  assert.deepEqual(list.items, [], 'без города — только список городов');
  const items = (await carrier.get('/api/helplist?city=almaty')).items;
  const it = items.find((x) => x.id === id);
  assert.equal(it.phone, '+77015554433', 'номер приведён к одному виду');
  assert.equal((await carrier.call('DELETE', `/api/admin/helplist/${id}`)).status, 403);
  await admin.del(`/api/admin/helplist/${id}`);
  assert.ok(!(await carrier.get('/api/helplist?city=almaty')).items.some((x) => x.id === id));
});

test('вид сайта (классический / современный) сохраняется в аккаунте и не стирает другие настройки', async () => {
  const c = await demo('carrier');
  await c.patch('/api/me', { settings: { showPhone: false } });
  let me = await c.patch('/api/me', { settings: { ui: 'modern' } });
  assert.equal(me.user.settings.ui, 'modern');
  assert.equal(me.user.settings.showPhone, false);
  me = await c.patch('/api/me', { settings: { lang: 'kz' } });
  assert.equal(me.user.settings.ui, 'modern', 'смена языка не сбрасывает вид');
  assert.equal((await c.call('PATCH', '/api/me', { settings: { ui: 'dark' } })).status, 400);
  await c.patch('/api/me', { settings: { showPhone: true, ui: 'classic' } });
});
