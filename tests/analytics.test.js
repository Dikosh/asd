// Аналитика (server/analytics.js): какие события уходят, от чьего имени и без личных данных. Amplitude заменён
// локальной заглушкой (AMPLITUDE_SERVER_URL), Meta — тоже: проверяем вход через WhatsApp с чужого номера и регистрацию.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const events = [];
const amp = http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const body = JSON.parse(raw || '{}');
  events.push(...(body.events || []));
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 200, events_ingested: body.events?.length || 0 }));
});
const meta = http.createServer(async (req, res) => {
  for await (const _ of req) { /* тело не нужно */ }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ messages: [{ id: 'x' }] }));
});
amp.listen(0);
meta.listen(0);
await Promise.all([amp, meta].map((s) => new Promise((r) => s.once('listening', r))));

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-amp-'));
for (const k of ['DEMO_MODE', 'SMS_WEBHOOK_URL', 'TELEGRAM_BOT_TOKEN', 'OSRM_URL', 'FCM_SERVICE_ACCOUNT', 'AMPLITUDE_ENV']) delete process.env[k];
Object.assign(process.env, {
  AMPLITUDE_API_KEY: 'test-key', AMPLITUDE_SERVER_URL: `http://127.0.0.1:${amp.address().port}/2/httpapi`,
  WHATSAPP_NUMBER: '+7 700 000 00 01', WHATSAPP_PHONE_ID: '555', WHATSAPP_TOKEN: 'tok', WHATSAPP_APP_SECRET: 'shh', WHATSAPP_VERIFY_TOKEN: 'vt',
});
const { createApp } = await import('../server/index.js');
const { wa } = await import('../server/whatsapp.js');

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  wa.api = `http://127.0.0.1:${meta.address().port}`;
});
after(() => {
  server.close();
  amp.close();
  meta.close();
});

const DEVICE = 'b1c2d3e4-0000-4000-8000-00000000abcdR';
function visitor(headers = {}) {
  const jar = new Map();
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
async function say(from, body) {
  const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '555' }, messages: [{ id: 'wamid', type: 'text', from, text: { body } }] } }] }] });
  const sig = 'sha256=' + crypto.createHmac('sha256', 'shh').update(raw).digest('hex');
  await fetch(base + '/api/whatsapp/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body: raw });
  await new Promise((r) => setTimeout(r, 60));
}
/** Подождать, пока SDK дошлёт пачку событий в заглушку. */
async function waitFor(name, n = 1) {
  for (let i = 0; i < 100; i++) {
    if (events.filter((e) => e.event_type === name).length >= n) return events.filter((e) => e.event_type === name);
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`событие ${name} не пришло; пришли: ${events.map((e) => e.event_type).join(', ')}`);
}
const hello = (r) => new URL(r.data.whatsappUrl).searchParams.get('text');

test('вход через WhatsApp с чужого номера: отказ записан от имени устройства, начавшего вход', async () => {
  const me = visitor({ 'X-Amp-Device': DEVICE, 'X-Ovi-Client': 'android' });
  const r = await me('POST', '/api/auth/request-code', { phone: '+77012223344', via: 'whatsapp' });
  assert.equal(r.status, 200);
  const [asked] = await waitFor('Login Code Requested');
  assert.equal(asked.device_id, DEVICE);
  assert.equal(asked.platform, 'android');
  assert.equal(asked.user_id, undefined);
  assert.deepEqual(asked.event_properties, { method: 'whatsapp', known_device: false });

  await say('77019998877', hello(r)); // написал с другого номера
  const [failed] = await waitFor('Login Failed');
  assert.equal(failed.device_id, DEVICE);
  assert.deepEqual(failed.event_properties, { method: 'whatsapp', reason: 'wa_mismatch' });
});

test('регистрация: событие от аккаунта и того же устройства; в событиях нет телефонов и имён', async () => {
  const me = visitor({ 'X-Amp-Device': DEVICE, 'X-Ovi-Client': 'ios' });
  const r = await me('POST', '/api/auth/request-code', { phone: '+77015556677', via: 'whatsapp' });
  await say('77015556677', hello(r));
  await say('77015556677', r.data.pick);
  const v = await me('POST', '/api/auth/whatsapp', { phone: '+77015556677' });
  const reg = await me('POST', '/api/auth/register', { regToken: v.data.regToken, name: 'Айгерим Тестова', companyName: 'Тест Логистик', companyForm: 'ТОО', role: 'carrier', accept: true });
  assert.equal(reg.status, 200);
  const [signed] = await waitFor('Signed Up');
  assert.equal(signed.user_id, `ovi-${reg.data.user.id}`);
  assert.equal(signed.device_id, DEVICE);
  assert.equal(signed.platform, 'ios');
  assert.deepEqual(signed.event_properties, { method: 'whatsapp', role: 'carrier', via_invite: false });

  // неверный заголовок устройства и платформы не принимается, вошедший человек остаётся собой
  const odd = visitor({ 'X-Amp-Device': '<script>', 'X-Ovi-Client': 'desktop' });
  await odd('POST', '/api/auth/verify', { phone: '+77010000000', code: '123456' });
  const all = JSON.stringify(events);
  for (const secret of ['77012223344', '77019998877', '77015556677', 'Айгерим', 'Тест Логистик', '<script>', 'desktop'])
    assert.ok(!all.includes(secret), `в аналитику попало: ${secret}`);
});

test('без заголовка устройства и без входа событие не пишется: номер не придумывается', async () => {
  const before = events.length;
  await visitor()('POST', '/api/auth/verify', { phone: '+77010000001', code: '123456' });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(events.length, before);
});

test('сайт получает ключ в /api/meta, а защита страницы пускает браузер только на адрес Amplitude', async () => {
  const res = await fetch(base + '/api/meta');
  const meta = await res.json();
  assert.equal(meta.amplitude, 'test-key');
  assert.equal(meta.amplitudeEnv, '');
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /connect-src 'self' https:\/\/api2\.amplitude\.com;/);
});
