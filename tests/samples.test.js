// Образцы «Пример» (server/samples.js): видны в разделах с пометкой, после настоящих объявлений; откликнуться и заказать
// услугу нельзя; в счётчики главной они не идут; повторный запуск не дублирует, выключение снимает.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-'));
process.env.DEMO_MODE = '1';
const { createApp } = await import('../server/index.js');
const { ensureSamples, removeSamples } = await import('../server/samples.js');
const { q1 } = await import('../server/db.js');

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
  if (!v.registered) await c.post('/api/auth/register', { regToken: v.regToken, accept: true, ...reg });
  return c;
}
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const count = (sql) => q1(sql).n;

test('образцы «Пример»: видны с пометкой, откликнуться нельзя, в счётчики не идут', async () => {
  const carrier = await signIn('+77061170001', { name: 'Перевозчик', companyName: 'Жол Транс', companyForm: 'ТОО', role: 'carrier' });
  const customer = await signIn('+77061170002', { name: 'Заказчик', companyName: 'Астық', companyForm: 'ТОО', role: 'customer' });
  const before = (await carrier.get('/api/meta')).stats;

  ensureSamples();
  ensureSamples(); // повторный запуск ничего не дублирует
  const sampleCo = 'SELECT id FROM companies WHERE is_sample = 1';
  assert.equal(count(`SELECT COUNT(*) AS n FROM companies WHERE is_sample = 1`), 5);
  assert.equal(count(`SELECT COUNT(*) AS n FROM listings WHERE status = 'active' AND company_id IN (${sampleCo})`), 10);
  assert.equal(count(`SELECT COUNT(*) AS n FROM jobs WHERE status = 'active' AND company_id IN (${sampleCo})`), 4);
  assert.equal(count(`SELECT COUNT(*) AS n FROM services WHERE removed = 0 AND company_id IN (${sampleCo})`), 3);

  // настоящая заявка — первой, хоть она и старше образцов не по номеру
  const { id: real } = await customer.post('/api/listings', { kind: 'cargo', points: ['almaty', 'astana'], bodyType: 'tent', cargoType: 'consumer', weight: 10, dateFrom: day(0), dateTo: day(3), rate: 400000 });
  const found = await carrier.get('/api/listings?kind=cargo');
  assert.equal(found.items[0].id, real);
  const sample = found.items.find((l) => l.company.sample);
  assert.ok(sample && sample.description.startsWith('ПРИМЕР'), 'образец виден и помечен');
  assert.equal(sample.user.phone, null);

  const r = await carrier.call('POST', `/api/listings/${sample.id}/responses`, { message: 'Готов' });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'sample');

  // в «подходящие» к своему объявлению образцы не попадают
  const { id: truck } = await carrier.post('/api/listings', { kind: 'truck', points: ['almaty', 'astana'], bodyType: 'tent', weight: 20, dateFrom: day(0), dateTo: day(3) });
  const { matches } = await carrier.get(`/api/listings/${truck}`);
  assert.ok(matches.some((m) => m.id === real), 'настоящая заявка подходит');
  assert.ok(!matches.some((m) => m.company.sample), 'образец в подходящие не попадает');

  // счётчики главной — без образцов
  const after = (await carrier.get('/api/meta')).stats;
  assert.equal(after.cargo, before.cargo + 1);
  assert.equal(after.companies, before.companies);

  // вакансии и резюме: пометка и без телефона
  const resumes = await customer.get('/api/jobs?kind=resume');
  const sj = resumes.find((j) => j.sample);
  assert.ok(sj && sj.phone === null);

  // услуги: видны, «работали вместе» с образцом отметить нельзя
  const services = await customer.get('/api/services');
  const ss = services.find((s) => s.company.sample);
  assert.ok(ss);
  assert.equal((await customer.call('POST', `/api/services/${ss.id}/deal`)).status, 409);

  // выключили — сняты отовсюду
  removeSamples();
  assert.ok(!(await carrier.get('/api/listings?kind=cargo')).items.some((l) => l.company.sample));
  assert.ok(!(await customer.get('/api/jobs?kind=resume')).some((j) => j.sample));
  assert.ok(!(await customer.get('/api/services')).some((s) => s.company.sample));
  assert.ok(!(await customer.get('/api/companies')).some((c) => c.sample));
});
