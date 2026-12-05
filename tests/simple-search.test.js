// Простой поиск: промежуточный пункт, свой радиус у разгрузки, «только актуальные заявки».
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-simple-search-'));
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
  return { get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b) };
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
const cargo = (points, over = {}) => ({ kind: 'cargo', points, bodyType: 'tent', cargoType: 'building', weight: 10, volume: 40, loading: ['rear'],
  dateFrom: day(0), dateTo: day(3), rate: 300000, currency: 'KZT', pay: 'cashless_vat', ...over });

test('простой поиск: промежуточный пункт, радиус разгрузки, актуальные заявки', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Груз', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn({ name: 'Перевозчик', companyName: 'Парк', companyForm: 'ТОО', role: 'carrier' });
  const post = async (points, over) => (await customer.post('/api/listings', cargo(points, over))).id;
  const almatyAstana = await post(['almaty', 'astana']);
  const karagandaAstana = await post(['karaganda', 'astana']);
  const almatyKaraganda = await post(['almaty', 'karaganda']);
  const shymkentAstana = await post(['shymkent', 'astana']);
  const almatyTemirtau = await post(['almaty', 'temirtau']);
  const ids = async (q) => (await carrier.get(`/api/listings?kind=cargo&${q}`)).items.map((l) => l.id);

  // «из Алматы через Караганду в Астану»: подходит любой отрезок пути, но не груз из Шымкента
  const via = await ids('from=almaty&via=karaganda&to=astana');
  for (const id of [almatyAstana, karagandaAstana, almatyKaraganda]) assert.ok(via.includes(id), `отрезок пути ${id}`);
  assert.ok(!via.includes(shymkentAstana), 'погрузка не на пути');
  // только промежуточный пункт — грузы, которые там грузятся или выгружаются
  const onlyVia = await ids('via=karaganda&radius=0&rTo=0');
  assert.ok(onlyVia.includes(karagandaAstana) && onlyVia.includes(almatyKaraganda) && !onlyVia.includes(almatyAstana));

  // свой радиус у разгрузки: Темиртау — в ~30 км от Караганды
  assert.ok(!(await ids('from=almaty&to=karaganda&rTo=0')).includes(almatyTemirtau), 'только сам город');
  assert.ok((await ids('from=almaty&to=karaganda&radius=0&rTo=100')).includes(almatyTemirtau), '+100 км от разгрузки');

  // актуальные — размещены за трое суток
  run(`UPDATE listings SET created_at = ? WHERE id = ?`, new Date(Date.now() - 5 * 86400_000).toISOString(), almatyAstana);
  const actual = await ids('from=almaty&actual=1');
  assert.ok(!actual.includes(almatyAstana) && actual.includes(almatyKaraganda));
  assert.ok((await ids('from=almaty')).includes(almatyAstana), 'без галочки старые заявки на месте');

  // те же условия сохраняются в поиске
  await carrier.post('/api/searches', { kind: 'cargo', name: 'Через Караганду', params: { from: 'almaty', via: 'karaganda', rTo: '100', actual: '1' } });
});
