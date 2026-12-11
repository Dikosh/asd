// Ссылки водителя и получателя открываются в приложении: файлы для iOS (apple-app-site-association) и Android
// (assetlinks.json), а также ссылки на приложение в магазинах для подсказки на странице водителя.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-applinks-'));
process.env.DEMO_MODE = '1';
const { createApp } = await import('../server/index.js');

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('apple-app-site-association: приложение iOS и только ссылки /d/ и /t/', async () => {
  for (const p of ['/.well-known/apple-app-site-association', '/apple-app-site-association']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /application\/json/);
    const j = await r.json();
    const d = j.applinks.details[0];
    assert.deepEqual(d.appIDs, ['BZ8254969M.kz.ovi.mobile']);
    assert.deepEqual(d.components.map((c) => c['/']), ['/d/*', '/t/*']);
  }
});

test('assetlinks.json: пакет Android и отпечаток ключа', async () => {
  const r = await fetch(`${base}/.well-known/assetlinks.json`);
  assert.equal(r.status, 200);
  const [x] = await r.json();
  assert.deepEqual(x.relation, ['delegate_permission/common.handle_all_urls']);
  assert.equal(x.target.package_name, 'kz.ovi.app');
  assert.ok(x.target.sha256_cert_fingerprints.length >= 1);
  // сборка из Google Play подписана ключом Play — без него ссылки /d/ и /t/ не открывают приложение
  assert.ok(x.target.sha256_cert_fingerprints.includes('0E:A4:D8:63:2A:7B:4D:AA:36:FC:2C:54:76:98:ED:9E:10:4D:CA:58:F6:BD:2C:52:FC:A2:BC:FF:AC:6C:75:4B'));
  for (const f of x.target.sha256_cert_fingerprints) assert.match(f, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});

test('meta.apps: ссылка App Store есть, Google Play пока пустая', async () => {
  const m = await (await fetch(`${base}/api/meta`)).json();
  assert.match(m.apps.ios, /^https:\/\/apps\.apple\.com\//);
  assert.equal(m.apps.android, '');
});
