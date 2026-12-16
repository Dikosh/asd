// ИИ-помощник: «заполнить из текста или фото» и «поиск фразой». Claude заменён локальной заглушкой Messages API:
// проверяем согласие, вырезание телефонов до отправки, подбор городов по справочнику, отсев чужих значений, сбои.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-ai-'));
process.env.DEMO_MODE = '1';
process.env.ANTHROPIC_API_KEY = 'test-key';
const { createApp } = await import('../server/index.js');
const AI = await import('../server/ai.js');
const L = await import('../server/lib.js');
const { run } = await import('../server/db.js');

// заглушка Claude: отдаёт заранее заданный ответ и запоминает запросы
const calls = [];
let reply = () => ({ status: 200, body: message({}) });
function message(json, stop = 'end_turn') {
  return { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: JSON.stringify(json) }],
    stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } };
}
const claude = http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  calls.push({ url: req.url, key: req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /, ''), body: JSON.parse(raw || '{}') });
  const r = reply();
  res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(r.body));
});

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  claude.listen(0);
  await Promise.all([server, claude].map((s) => new Promise((r) => s.once('listening', r))));
  base = `http://127.0.0.1:${server.address().port}`;
  AI.ai.baseURL = `http://127.0.0.1:${claude.address().port}`;
  AI.resetAiClient();
});
after(() => {
  server.close();
  claude.close();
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
async function signIn(role) {
  const c = client();
  const phone = `+7707555${String(++n).padStart(4, '0')}`;
  const { devCode } = await c.post('/api/auth/request-code', { phone });
  const v = await c.post('/api/auth/verify', { phone, code: devCode });
  c.me = await c.post('/api/auth/register', { regToken: v.regToken, accept: true, name: 'Тест', companyName: `Компания ${n}`, companyForm: 'ТОО', role });
  return c;
}
const day = (k) => new Date(Date.now() + 5 * 3600_000 + k * 86400_000).toISOString().slice(0, 10);
const empty = { isListing: true, from: null, to: null, via: [], dateFrom: null, dateTo: null, bodyType: null, cargoType: null, weight: null, volume: null, trucks: null,
  rate: null, currency: null, payTerms: [], loading: [], adrClass: null, loadAddress: null, unloadAddress: null, loadTime: null, brand: null, note: null, uncertain: [] };

test('подсказки модели совпадают со списками площадки', () => {
  assert.deepEqual(Object.keys(AI.BODY_RU).sort(), [...L.BODY].sort());
  assert.deepEqual(Object.keys(AI.CARGO_RU).sort(), [...L.CARGO].sort());
});

test('схемы ответа укладываются в предел Claude: не больше 16 полей «или пусто»', () => {
  const unions = (x) => (Array.isArray(x) ? x.reduce((n, y) => n + unions(y), 0)
    : x && typeof x === 'object' ? (x.anyOf || Array.isArray(x.type) ? 1 : 0) + Object.values(x).reduce((n, y) => n + unions(y), 0) : 0);
  assert.ok(unions(AI.LISTING_SCHEMA) <= 16, `разбор заявки: ${unions(AI.LISTING_SCHEMA)}`);
  assert.ok(unions(AI.SEARCH_SCHEMA) <= 16, `поиск: ${unions(AI.SEARCH_SCHEMA)}`);
});

test('из текста — поля формы: согласие, без телефонов, города по справочнику', async () => {
  const c = await signIn('customer');
  assert.equal((await c.get('/api/meta')).ai, true);
  const text = 'Чимкент - Алма-Ата завтра, 20т, тент, продукты, 500к нал, звонить +7 701 123 45 67 Асхат';

  // без согласия к модели ничего не уходит
  const before = calls.length;
  const r0 = await c.call('POST', '/api/ai/listing', { kind: 'cargo', text });
  assert.equal(r0.status, 428);
  assert.equal(r0.data.error, 'ai_consent');
  assert.equal(calls.length, before);

  reply = () => ({ status: 200, body: message({ ...empty, from: { name: 'Шымкент', region: null }, to: { name: 'Алматы', region: null },
    dateFrom: day(1), dateTo: day(1), weight: 20, bodyType: 'tent', cargoType: 'food', rate: 500000, currency: 'KZT', payTerms: ['cash', 'bitcoin'],
    note: 'Асхат +77011234567', uncertain: ['rate', 'volume'] }) });
  const r = await c.post('/api/ai/listing', { kind: 'cargo', text, consent: true });
  const sent = calls.at(-1).body;
  assert.equal(calls.at(-1).key, 'test-key');
  assert.equal(sent.model, 'claude-haiku-5-5');
  assert.equal(sent.output_config.format.type, 'json_schema');
  const said = JSON.stringify(sent.messages);
  assert.ok(!said.includes('701 123 45 67') && said.includes('[телефон]'), 'телефон вырезан до отправки');
  assert.deepEqual(r.fields.points, ['shymkent', 'almaty']);
  assert.equal(r.fields.dateFrom, day(1));
  assert.deepEqual(r.fields.payTerms, ['cash'], 'чужое значение оплаты отброшено');
  assert.ok(!r.fields.note.includes('7011234567'), 'телефон вырезан и из ответа');
  assert.deepEqual(r.uncertain, ['rate'], 'неуверенным остаётся только заполненное поле');

  // согласие запомнилось; поля подходят для обычного размещения
  assert.ok((await c.get('/api/me')).user.settings.aiConsent);
  await c.post('/api/ai/listing', { kind: 'cargo', text: 'ещё раз' });
  const f = r.fields;
  const created = await c.post('/api/listings', { kind: 'cargo', points: f.points, bodyType: f.bodyType, cargoType: f.cargoType, weight: f.weight,
    dateFrom: f.dateFrom, dateTo: f.dateTo, rate: f.rate, currency: f.currency, payTerms: f.payTerms, description: f.note });
  assert.ok(created.id);

  // согласие можно отозвать в настройках — и помощник снова спросит
  await c.patch('/api/me', { settings: { aiConsent: false } });
  assert.equal((await c.call('POST', '/api/ai/listing', { kind: 'cargo', text })).status, 428);
  // а поставить его через настройки в обход помощника нельзя
  assert.equal((await c.call('PATCH', '/api/me', { settings: { aiConsent: true } })).status, 400);
});

test('незнакомый город — человеку на выбор, даты в прошлом и неверные числа не заполняются', async () => {
  const c = await signIn('carrier');
  reply = () => ({ status: 200, body: message({ ...empty, from: { name: 'Кукуево', region: null }, to: { name: 'Аксу', region: 'Павлодарская область' },
    dateFrom: '2020-01-01', weight: 9000, trucks: 3, brand: 'Volvo FH', cargoType: 'food' }) });
  const r = await c.post('/api/ai/listing', { kind: 'truck', text: 'Кукуево - Аксу, вольво', consent: true });
  assert.deepEqual(r.unresolved, [{ field: 'from', name: 'Кукуево' }]);
  assert.equal(AI.placeName(r.fields.to), 'Аксу');
  assert.equal(r.fields.dateFrom, null);
  assert.equal(r.fields.weight, null);
  assert.equal(r.fields.trucks, null, 'у машины — всегда одна');
  assert.equal(r.fields.cargoType, null, 'у машины нет типа груза');
  assert.equal(r.fields.brand, 'Volvo FH');

  // посторонний текст
  reply = () => ({ status: 200, body: message({ ...empty, isListing: false }) });
  const none = await c.call('POST', '/api/ai/listing', { kind: 'cargo', text: 'как дела?' });
  assert.equal(none.status, 422);
  assert.equal(none.data.error, 'ai_nothing');
});

test('город на слух или в падеже — находится среди городов, посёлок с ошибкой — человеку на выбор', async () => {
  const { findPlace } = await import('../server/geo.js');
  const name = (n) => findPlace(n)?.ru ?? null;
  for (const [said, city] of [['алма аты', 'Алматы'], ['астану', 'Астана'], ['Шымкенте', 'Шымкент'], ['Алматыдан', 'Алматы'],
    ['Астанаға', 'Астана'], ['караганде', 'Караганда'], ['Костаная', 'Костанай'], ['петропавлавск', 'Петропавловск'], ['Ташкенте', 'Ташкент']]) {
    assert.equal(name(said), city, said);
  }
  assert.equal(name('Кукуево'), null);
  assert.equal(name('тент'), null, 'короткое слово не превращается в город');
  // модель вернула город в падеже — форма всё равно заполнена
  const c = await signIn('carrier');
  reply = () => ({ status: 200, body: message({ ...empty, from: { name: 'Алматыдан', region: '' }, to: { name: 'астану', region: '' } }) });
  const r = await c.post('/api/ai/listing', { kind: 'cargo', text: 'Алматыдан астану жүк', consent: true });
  assert.deepEqual([AI.placeName(r.fields.from), AI.placeName(r.fields.to)], ['Алматы', 'Астана']);
  assert.deepEqual(r.unresolved, []);
  assert.match(AI.COMMON, /голосового ввода/);
});

test('фото заявки уходит картинкой; неверный файл — отказ', async () => {
  const c = await signIn('customer');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  reply = () => ({ status: 200, body: message({ ...empty, from: { name: 'Астана', region: null }, to: { name: 'Караганда', region: null } }) });
  const r = await c.post('/api/ai/listing', { kind: 'cargo', image: `data:image/png;base64,${png}`, consent: true });
  assert.deepEqual(r.fields.points, ['astana', 'karaganda']);
  const content = calls.at(-1).body.messages[0].content;
  assert.equal(content[0].type, 'image');
  assert.equal(content[0].source.media_type, 'image/png');
  assert.equal((await c.call('POST', '/api/ai/listing', { kind: 'cargo', image: 'data:text/html;base64,PGI+' })).status, 400);
  assert.equal((await c.call('POST', '/api/ai/listing', { kind: 'cargo', text: '  ' })).status, 400);
});

test('поиск фразой → фильтр, который понимает обычный поиск', async () => {
  const c = await signIn('carrier');
  reply = () => ({ status: 200, body: message({ kind: 'cargo', from: { name: 'Костанай', region: null }, to: { name: 'Алматы', region: null }, via: null,
    dateFrom: day(1), dateTo: null, bodyType: 'tent', cargoType: null, weightMin: null, weightMax: 20, withRate: true, verified: false }) });
  const r = await c.post('/api/ai/search', { text: 'я фура тент 20т, найди груз из Костаная в Алматы на завтра со ставкой', consent: true });
  assert.equal(r.kind, 'cargo');
  assert.deepEqual(r.filter, { from: 'kostanay', to: 'almaty', dateFrom: day(1), dateTo: day(1), body: 'tent', wMax: '20', withRate: '1' });
  const list = await c.get(`/api/listings?kind=${r.kind}&${new URLSearchParams(r.filter)}`);
  assert.ok(Array.isArray(list.items));
});

test('сбой, отказ или выключенный помощник — понятная ошибка, форма остаётся ручной', async () => {
  const c = await signIn('customer');
  reply = () => ({ status: 200, body: message({}, 'refusal') });
  const refused = await c.call('POST', '/api/ai/listing', { kind: 'cargo', text: 'Алматы Астана', consent: true });
  assert.equal(refused.status, 422);
  reply = () => ({ status: 500, body: { type: 'error', error: { type: 'api_error', message: 'boom' } } });
  const failed = await c.call('POST', '/api/ai/search', { text: 'груз Алматы' });
  assert.equal(failed.status, 503);
  assert.equal(failed.data.error, 'ai_failed');

  const key = AI.ai.key;
  AI.ai.key = '';
  try {
    assert.equal((await c.get('/api/meta')).ai, false);
    const off = await c.call('POST', '/api/ai/search', { text: 'груз Алматы' });
    assert.equal(off.status, 503);
    assert.equal(off.data.error, 'ai_off');
  } finally {
    AI.ai.key = key;
  }
  // без входа — нельзя
  assert.equal((await client().call('POST', '/api/ai/search', { text: 'груз' })).status, 401);
});

test('голос: запись → текст через SpeechKit, с тем же согласием; без ключа кнопки нет', async () => {
  const c = await signIn('carrier');
  assert.equal((await c.get('/api/meta')).voice, false, 'без ключа SpeechKit голос выключен');
  const got = [];
  let polls = 0;
  const yandex = http.createServer(async (req, res) => {
    let raw = '';
    for await (const ch of req) raw += ch;
    got.push({ url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null });
    if (req.url.startsWith('/stt/v3/recognizeFileAsync')) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 'op1', done: false }));
    if (++polls === 1) return res.writeHead(404).end(); // ещё не готово
    const line = (o) => JSON.stringify({ result: { channelTag: '0', ...o } });
    res.writeHead(200).end([
      line({ final: { alternatives: [{ text: 'ертең қостанайдан алматыға тент жиырма тонна' }], finalIndex: '0' } }),
      line({ finalRefinement: { finalIndex: '0', normalizedText: { alternatives: [{ text: 'ертең Қостанайдан Алматыға тент 20 тонна' }] } } }),
      line({ final: { alternatives: [{ text: 'азық түлік' }], finalIndex: '1' } }),
    ].join('\n'));
  });
  yandex.listen(0);
  await new Promise((r) => yandex.once('listening', r));
  const was = { ...AI.stt };
  AI.stt.key = 'yc-key';
  AI.stt.url = `http://127.0.0.1:${yandex.address().port}`;
  try {
    assert.equal((await c.get('/api/meta')).voice, true);
    assert.ok((await c.get('/api/meta')).aiConsentFrom);
    const wav = Buffer.alloc(3200);
    wav.write('RIFF', 0, 'ascii');
    wav.write('WAVE', 8, 'ascii');
    const audio = wav.toString('base64');
    // без согласия в Yandex ничего не уходит
    assert.equal((await c.call('POST', '/api/ai/voice', { audio, lang: 'kk' })).status, 428);
    assert.equal(got.length, 0);
    // не запись — отказ
    assert.equal((await c.call('POST', '/api/ai/voice', { audio: Buffer.from('hello').toString('base64'), consent: true })).status, 400);
    const r = await c.post('/api/ai/voice', { audio, lang: 'kk', consent: true });
    assert.equal(r.text, 'ертең Қостанайдан Алматыға тент 20 тонна азық түлік', 'обработанный кусок вместо сырого, куски по порядку');
    assert.equal(got[0].auth, 'Api-Key yc-key');
    assert.deepEqual(got[0].body.recognitionModel.languageRestriction.languageCode, ['kk-KZ', 'ru-RU']);
    assert.equal(got[0].body.content, audio);

    // согласие, данное до появления голоса (старый текст), спрашивается снова
    run('UPDATE users SET settings = ? WHERE id = ?', JSON.stringify({ aiConsent: '2026-12-01T00:00:00.000Z' }), c.me.user.id);
    assert.equal((await c.call('POST', '/api/ai/voice', { audio })).status, 428);
    assert.equal((await c.call('POST', '/api/ai/search', { text: 'груз' })).status, 428);
  } finally {
    Object.assign(AI.stt, was);
    yandex.close();
  }
});

test('из текста убираются телефоны, почта, ИИН и госномера, а маршрут и цифры груза остаются', () => {
  const s = AI.scrub('Алматы-Астана 20т 500 тыс 20 т, +7 (701) 123-45-67, 87011234567, ИИН 900101300123, a.b@mail.kz, 123 ABC 02, А123ВС 777');
  for (const bad of ['701', '87011234567', '900101300123', 'mail.kz', 'ABC', 'А123ВС']) assert.ok(!s.includes(bad), bad);
  assert.ok(s.startsWith('Алматы-Астана 20т 500 тыс 20 т'));
});
