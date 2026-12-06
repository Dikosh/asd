// Правки по отзыву логиста 06.12.2026: запись о заявке на проверку, контакты на погрузке и выгрузке в рейсе,
// проверка компании подписью ЭЦП (NCANode заменён локальным сервером-заглушкой).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-fb1206-'));
process.env.DEMO_MODE = '1';
delete process.env.NCANODE_URL;
const { createApp } = await import('../server/index.js');
const { isValidBin } = await import('../server/geo.js');
const { ecp } = await import('../server/ecp.js');

// заглушка NCANode: ответ задаёт тест, запросы запоминаются
let reply = null;
const asked = [];
const nca = http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  asked.push({ url: req.url, body: JSON.parse(raw) });
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
});

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  nca.listen(0);
  await Promise.all([server, nca].map((s) => new Promise((r) => s.once('listening', r))));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  nca.close();
});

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
const day = (k) => new Date(Date.now() + k * 86400_000).toISOString().slice(0, 10);
/** Корректный БИН/ИИН с контрольным разрядом (свой на каждую компанию — БИН занять дважды нельзя). */
let binSeed = 100000;
function freshBin(prefix = '9705') {
  for (;;) {
    const b = `${prefix}${String(++binSeed).padStart(6, '0')}`;
    for (let d = 0; d < 100; d++) {
      const x = b + String(d).padStart(2, '0');
      if (isValidBin(x)) return x;
    }
  }
}

test('заявка на проверку: дата заявки и запись в уведомлениях у самой компании', async () => {
  const c = await signIn({ name: 'Бисембаев Ержан', companyName: 'Секьюрити Транс', companyForm: 'ИП', role: 'logist' });
  await c.patch('/api/company', { bin: freshBin() });
  await c.post('/api/documents', { kind: 'registration', filename: 'спр.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4 test').toString('base64') });
  await c.post('/api/company/verify-request');
  const me = await c.get('/api/me');
  assert.equal(me.company.verified, 'pending');
  assert.ok(me.company.verifyAt, 'дата заявки есть');
  const notes = (await c.get('/api/notifications')).filter((x) => x.title === 'Заявка на проверку принята');
  assert.equal(notes.length, 1);
  // повторное нажатие той же заявки — без второй записи и с прежней датой
  await c.post('/api/company/verify-request');
  assert.equal((await c.get('/api/notifications')).filter((x) => x.title === 'Заявка на проверку принята').length, 1);
  assert.equal((await c.get('/api/me')).company.verifyAt, me.company.verifyAt);
});

test('контакты на погрузке и выгрузке: только автору и сторонам рейса, не в карточке объявления', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Груз Плюс', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn({ name: 'Перевозчик', companyName: 'Жол Жүк', companyForm: 'ИП', role: 'carrier' });
  const listing = { kind: 'cargo', points: ['almaty', 'taldykorgan'], bodyType: 'tent', cargoType: 'cement', weight: 10, dateFrom: day(0), dateTo: day(2), rate: 200000, currency: 'KZT' };
  // неверный телефон и имя с разметкой не принимаются
  assert.equal((await customer.call('POST', '/api/listings', { ...listing, loadPhone: 'звоните' })).status, 400);
  assert.equal((await customer.call('POST', '/api/listings', { ...listing, loadContact: '<b>Ovi</b>' })).status, 400);
  const { id } = await customer.post('/api/listings', { ...listing, loadContact: 'Серик', loadPhone: '+7 701 111 22 33', unloadContact: 'Айгуль', unloadPhone: '+77012223344' });
  // автор видит свои контакты (для правки), чужая компания в карточке — нет
  const mine = await customer.get(`/api/listings/${id}`);
  assert.equal(mine.loadPhone, '+7 701 111 22 33');
  const seen = await carrier.get(`/api/listings/${id}`);
  assert.equal(seen.loadPhone, undefined);
  assert.equal(seen.unloadContact, undefined);
  // в рейсе контакты видят обе стороны и водитель по ссылке
  await carrier.post(`/api/listings/${id}/responses`, { message: 'Возьму', currency: 'KZT' });
  const r = (await customer.get('/api/responses')).incoming[0];
  const { tripId } = await customer.post(`/api/responses/${r.id}/accept`);
  const tr = await carrier.get(`/api/trips/${tripId}`);
  assert.deepEqual(tr.contacts, { load: { name: 'Серик', phone: '+7 701 111 22 33' }, unload: { name: 'Айгуль', phone: '+77012223344' } });
  // человек на складе сменился — заказчик меняет контакт и во время рейса
  const put = await customer.call('PUT', `/api/listings/${id}`, { ...listing, loadContact: 'Марат', loadPhone: '+77015556677', unloadContact: 'Айгуль', unloadPhone: '+77012223344' });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal((await carrier.get(`/api/trips/${tripId}`)).contacts.load.name, 'Марат');
  const { driverToken } = await carrier.get(`/api/trips/${tripId}`);
  const drive = await client().get(`/api/drive/${driverToken}`);
  assert.equal(drive.contacts.unload.phone, '+77012223344');
});

test('ЭЦП: без NCANODE_URL выключено, с ним — подпись руководителя проверяет компанию сразу', async () => {
  const c = await signIn({ name: 'Оразов Нурлан', companyName: 'Ораз Логистик', companyForm: 'ТОО', role: 'logist' });
  const bin = freshBin();
  await c.patch('/api/company', { bin });
  // выключено
  ecp.url = '';
  assert.equal((await c.get('/api/meta')).ecp, false);
  assert.equal((await c.call('POST', '/api/company/ecp/start')).status, 503);
  ecp.url = `http://127.0.0.1:${nca.address().port}`;
  assert.equal((await c.get('/api/meta')).ecp, true);

  const cert = (over = {}) => ({
    valid: true, notBefore: '2026-01-01', notAfter: '2027-01-01', keyUsage: 'SIGN', keyUser: ['ORGANIZATION', 'CEO'],
    subject: { iin: '880101300123', bin, commonName: 'ОРАЗОВ НУРЛАН', surName: 'ОРАЗОВ', organization: 'ТОО «Ораз Логистик»' },
    revocations: [{ revoked: false, by: 'OCSP' }], ...over,
  });
  const ans = (over, valid = true) => ({ valid, status: 200, signers: [{ status: valid ? 'VALID' : 'INVALID', certificates: [cert(over)] }] });
  const cms = 'M'.repeat(200);

  // без строки для подписи — отказ
  assert.equal((await c.call('POST', '/api/company/ecp/verify', { cms })).status, 410);
  // чужой БИН
  let { data } = await c.post('/api/company/ecp/start');
  reply = ans({ subject: { ...cert().subject, bin: freshBin() } });
  assert.equal((await c.call('POST', '/api/company/ecp/verify', { cms })).data.error, 'ecp_bin_mismatch');
  // строка одноразовая: после неудачи нужна новая
  assert.equal((await c.call('POST', '/api/company/ecp/verify', { cms })).status, 410);
  // сотрудник без права подписи
  ({ data } = await c.post('/api/company/ecp/start'));
  reply = ans({ keyUser: ['ORGANIZATION', 'EMPLOYEE'] });
  assert.equal((await c.call('POST', '/api/company/ecp/verify', { cms })).data.error, 'ecp_no_right');
  // отозванный сертификат
  ({ data } = await c.post('/api/company/ecp/start'));
  reply = { valid: false, signers: [{ status: 'INVALID', subIndication: 'CERT_REVOKED', certificates: [cert({ valid: false, revocations: [{ revoked: true, by: 'OCSP' }] })] }] };
  assert.equal((await c.call('POST', '/api/company/ecp/verify', { cms })).data.error, 'ecp_revoked');
  // ключ для входа, а не для подписи
  ({ data } = await c.post('/api/company/ecp/start'));
  reply = ans({ keyUsage: 'AUTH' });
  assert.equal((await c.call('POST', '/api/company/ecp/verify', { cms })).data.error, 'ecp_auth_key');

  // первый руководитель с тем же БИН — компания проверена сразу
  ({ data } = await c.post('/api/company/ecp/start'));
  reply = ans({});
  await c.post('/api/company/ecp/verify', { cms });
  const last = asked[asked.length - 1];
  assert.equal(last.url, '/cms/verify');
  assert.equal(last.body.data, data, 'подписана выданная строка');
  assert.deepEqual(last.body.revocationCheck, ['OCSP']);
  assert.ok(Buffer.from(data, 'base64').toString('utf8').includes(bin), 'в строке для подписи видно БИН компании');
  const me = await c.get('/api/me');
  assert.equal(me.company.verified, 'verified');
  assert.equal(me.company.verifyMethod, 'ecp');
  assert.equal(me.company.verifySigner, 'ОРАЗОВ НУРЛАН');
  assert.ok((await c.get('/api/notifications')).some((x) => x.title === 'Компания проверена'));
  // уже проверена — повторно нельзя
  assert.equal((await c.call('POST', '/api/company/ecp/start')).status, 409);
});

test('ЭЦП: ИП подписывает личным ключом, ИИН равен БИН; сотрудник компании подписать не может', async () => {
  ecp.url = `http://127.0.0.1:${nca.address().port}`;
  const ip = await signIn({ name: 'Ахметов Серик', companyName: 'Ахметов', companyForm: 'ИП', role: 'carrier' });
  const iin = freshBin('8801');
  await ip.patch('/api/company', { bin: iin });
  await ip.post('/api/company/ecp/start');
  reply = { valid: true, signers: [{ status: 'VALID', certificates: [{ valid: true, keyUsage: 'SIGN', keyUser: ['INDIVIDUAL'], subject: { iin, commonName: 'АХМЕТОВ СЕРИК', surName: 'АХМЕТОВ' }, revocations: [] }] }] };
  await ip.post('/api/company/ecp/verify', { cms: 'M'.repeat(200) });
  assert.equal((await ip.get('/api/me')).company.verified, 'verified');
  // NCANode не отвечает — понятная ошибка, а не сбой
  const other = await signIn({ name: 'Иванов Пётр', companyName: 'Иванов', companyForm: 'ИП', role: 'carrier' });
  await other.patch('/api/company', { bin: freshBin('8802') });
  await other.post('/api/company/ecp/start');
  ecp.url = 'http://127.0.0.1:1';
  assert.equal((await other.call('POST', '/api/company/ecp/verify', { cms: 'M'.repeat(200) })).data.error, 'ecp_down');
});
