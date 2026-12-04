// Опрос участников рынка (/survey): ответ без входа, проверка присланного, итоги только модератору, страницы открываются.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-survey-'));
process.env.DEMO_MODE = '1';
const { createApp } = await import('../server/index.js');
const { q } = await import('../server/db.js');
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

const send = (body, cookie = '') => fetch(base + '/api/survey', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) });
async function demo(role) {
  const r = await fetch(base + '/api/auth/demo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }) });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}

test('вопросы опроса: коды уникальны, у каждого текста есть казахский', () => {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(new URL('../server/survey/questions.js', import.meta.url), 'utf8'), ctx);
  const { ROLES, SECTIONS, UI } = JSON.parse(JSON.stringify(ctx.window.OVI_SURVEY)); // массивы из другого контекста — к обычным
  const roles = ROLES.map((r) => r[0]);
  assert.deepEqual(roles.slice().sort(), ['broker', 'carrier', 'customer', 'driver', 'forwarder', 'logist'], 'роли опроса совпадают с сервером');
  const ids = new Set();
  for (const s of SECTIONS) {
    for (const r of s.roles || []) assert.ok(roles.includes(r), `${s.id}: роль ${r}`);
    assert.ok(s.t[0] && s.t[1], `${s.id}: заголовок на двух языках`);
    for (const qq of s.q) {
      assert.ok(!ids.has(qq.id), `вопрос ${qq.id} повторяется`);
      ids.add(qq.id);
      assert.match(qq.id, /^[a-z0-9_]{1,40}$/);
      assert.ok(qq.t[0] && qq.t[1], `${qq.id}: текст на двух языках`);
      assert.ok(['multi', 'single', 'text'].includes(qq.type), `${qq.id}: тип`);
      if (qq.type === 'text') continue;
      const opts = new Set();
      for (const o of qq.o) {
        assert.match(o[0], /^[a-z0-9_]{1,40}$/, `${qq.id}: код варианта ${o[0]}`);
        assert.ok(!opts.has(o[0]), `${qq.id}: вариант ${o[0]} повторяется`);
        opts.add(o[0]);
        assert.ok(o[1], `${qq.id}.${o[0]}: текст`);
      }
    }
  }
  for (const [k, v] of Object.entries(UI)) assert.ok(v[0] && v[1], `надпись ${k} на двух языках`);
});

test('ответ на опрос: без входа, лишнее отсекается, неверное — отказ', async () => {
  const ok = await send({ role: 'carrier', lang: 'kk', source: 'wa-group', seconds: 300,
    answers: { ca_pain: { p: ['empty', 'empty', 'nopay'], t: '  Кері жүк жоқ  ' }, ca_body: { p: [], t: '' } }, contact: { name: 'Ерлан', phone: '+7 701 000 00 00' } });
  assert.equal(ok.status, 200);
  const [row] = q('SELECT * FROM survey_answers');
  assert.equal(row.role, 'carrier');
  assert.equal(row.source, 'wa-group');
  assert.deepEqual(JSON.parse(row.answers), { ca_pain: { p: ['empty', 'nopay'], t: 'Кері жүк жоқ' } }, 'повторы и пустые ответы не хранятся');
  assert.equal(JSON.parse(row.contact).phone, '+7 701 000 00 00');

  assert.equal((await send({ role: 'boss', lang: 'ru', answers: {} })).status, 400, 'роль только из списка');
  assert.equal((await send({ role: 'driver', lang: 'ru', answers: { 'a b': { p: [] } } })).status, 400, 'код вопроса только латиницей');
  assert.equal((await send({ role: 'driver', lang: 'ru', answers: { x: { p: ['<b>'] } } })).status, 400, 'код варианта только латиницей');
  assert.equal((await send({ role: 'driver', lang: 'ru', answers: { x: { p: [], t: 'а'.repeat(1501) } } })).status, 400, 'длинный текст');

  // робот заполнил скрытое поле — ответ «принят», но в базу не попал
  assert.equal((await send({ role: 'driver', lang: 'ru', answers: {}, website: 'http://spam' })).status, 200);
  assert.equal(q('SELECT id FROM survey_answers').length, 1);
});

test('итоги опроса видит только модератор', async () => {
  assert.equal((await fetch(base + '/api/admin/survey')).status, 401);
  assert.equal((await fetch(base + '/api/admin/survey', { headers: { Cookie: await demo('carrier') } })).status, 403);
  const r = await fetch(base + '/api/admin/survey', { headers: { Cookie: await demo('admin') } });
  assert.equal(r.status, 200);
  const rows = await r.json();
  assert.equal(rows[0].role, 'carrier');
  assert.deepEqual(rows[0].answers.ca_pain.p, ['empty', 'nopay']);
});

test('страницы опроса открываются без входа и не индексируются', async () => {
  for (const url of ['/survey', '/survey/', '/survey/results']) {
    const r = await fetch(base + url);
    assert.equal(r.status, 200, url);
    assert.match(r.headers.get('content-type'), /html/);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex');
  }
  for (const file of ['questions.js', 'form.js', 'results.js', 'survey.css', 'results.css']) assert.equal((await fetch(base + '/survey/' + file)).status, 200, file);
  assert.ok((await (await fetch(base + '/robots.txt')).text()).includes('Disallow: /survey'));
});
