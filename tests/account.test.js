// Удаление аккаунта: человек уходит, его данные стираются, а история рейсов и переписка у партнёров остаются.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-acc-'));
process.env.DEMO_MODE = '1';
delete process.env.OSRM_URL;
delete process.env.FCM_SERVICE_ACCOUNT;
const { createApp } = await import('../server/index.js');
const { seed } = await import('../server/seed.js');
const { q, q1 } = await import('../server/db.js');
const { isValidBin } = await import('../server/geo.js');
/** Первый БИН с верным контрольным разрядом, начиная с этого числа. */
const validBin = (from) => { for (let n = from; ; n++) if (isValidBin(String(n))) return String(n); };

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
  return { call, get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b), del: (u) => ok('DELETE', u) };
}
async function signIn(phone, extra) {
  const c = client();
  const { devCode } = await c.post('/api/auth/request-code', { phone });
  const v = await c.post('/api/auth/verify', { phone, code: devCode });
  if (v.registered) return Object.assign(c, { me: v });
  c.me = await c.post('/api/auth/register', { regToken: v.regToken, accept: true, ...extra });
  return c;
}
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const cargo = (points = ['shymkent', 'almaty']) => ({ kind: 'cargo', points, weight: 10, dateFrom: day(0), dateTo: day(3) });

test('удаление аккаунта: рейс держит, после удаления — данные стёрты, история у партнёра осталась, номер свободен', async () => {
  const customer = await signIn('+77061400001', { name: 'Асан Удаляев', email: 'asan@example.com', companyName: 'Уход Груз', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn('+77061400002', { name: 'Перевозчик', companyName: 'Остаюсь Транс', companyForm: 'ТОО', role: 'carrier' });
  const { id: listingId } = await customer.post('/api/listings', cargo());
  const r = await carrier.post(`/api/listings/${listingId}/responses`, { message: 'Беру' });
  const { tripId } = await customer.post(`/api/responses/${r.id}/accept`);
  const { id: other } = await customer.post('/api/listings', cargo(['astana', 'karaganda']));

  const busy = await customer.call('DELETE', '/api/me');
  assert.equal(busy.status, 409, 'пока идёт рейс, аккаунт не удаляется');
  assert.match(JSON.stringify(busy.data), new RegExp(`№${tripId}`));

  await customer.post(`/api/trips/${tripId}/cancel`);
  const uid = customer.me.user.id;
  await customer.del('/api/me');
  assert.equal(await customer.get('/api/me'), null, 'вход закрыт');

  const u = q1('SELECT * FROM users WHERE id = ?', uid);
  assert.equal(u.name, 'Аккаунт удалён');
  assert.equal(u.email, '');
  assert.notEqual(u.phone, '+77061400001');
  for (const t of ['sessions', 'notifications', 'searches', 'push_devices']) assert.equal(q(`SELECT 1 FROM ${t} WHERE user_id = ?`, uid).length, 0, t);
  assert.equal(q('SELECT 1 FROM login_codes WHERE phone = ?', '+77061400001').length, 0);
  assert.equal(q1('SELECT status FROM listings WHERE id = ?', other).status, 'archived', 'объявления ушли в архив');

  // у перевозчика рейс остался, но без телефона и имени человека
  const trip = await carrier.get(`/api/trips/${tripId}`);
  assert.equal(trip.status, 'cancelled');
  assert.ok(!JSON.stringify(trip).includes('+77061400001'), 'номера удалённого человека нет');
  assert.ok(!JSON.stringify(trip).includes('Асан'), 'имени удалённого человека нет');

  // с того же номера можно зарегистрироваться заново — это новый аккаунт
  const again = await signIn('+77061400001', { name: 'Асан Новый', companyName: 'Новая Компания', companyForm: 'ТОО', role: 'customer' });
  assert.notEqual(again.me.user.id, uid);
});

test('удаление аккаунта: владелец с командой — сначала команда; сотрудник уходит, объявления остаются у компании', async () => {
  const owner = await signIn('+77061400011', { name: 'Владелец Команды', companyName: 'Команда Уход', companyForm: 'ТОО', role: 'customer' });
  await owner.post('/api/team/invite', { phone: '+77061400012', role: 'manager' });
  const mate = await signIn('+77061400012', { name: 'Сотрудник Уходящий', joinInvite: true });
  assert.equal(mate.me.company.id, owner.me.company.id);
  const { id: listingId } = await mate.post('/api/listings', cargo());

  assert.equal((await owner.call('DELETE', '/api/me')).status, 409, 'владельца с сотрудниками не удалить');
  await mate.del('/api/me');
  assert.equal(q1('SELECT user_id, status FROM listings WHERE id = ?', listingId).user_id, owner.me.user.id, 'объявление перешло владельцу');
  assert.equal(q1('SELECT status FROM listings WHERE id = ?', listingId).status, 'active');
  const team = await owner.get('/api/team');
  assert.equal(team.members.length, 1, 'в команде остался только владелец');

  // демо-аккаунты общие для всех посетителей стенда — их удалить нельзя
  const d = client();
  await d.post('/api/auth/demo', { role: 'carrier' });
  assert.equal((await d.call('DELETE', '/api/me')).status, 403);
});

test('удаление аккаунта не снимает блокировку: тот же номер регистрируется уже заблокированным, БИН другой компании не достаётся', async () => {
  const admin = client();
  await admin.post('/api/auth/demo', { role: 'admin' });
  const adminId = (await admin.get('/api/me')).user.id;
  const marks = () => q('SELECT * FROM departed');

  // обычный человек уходит — о нём не остаётся ничего
  const clean = await signIn('+77061400020', { name: 'Честный Человек', companyName: 'Чистый Груз', companyForm: 'ТОО', role: 'customer' });
  await clean.del('/api/me');
  assert.equal(marks().length, 0, 'у аккаунта без блокировки и жалоб отметок нет');

  const bin = validBin(900140000000);
  const cheat = await signIn('+77061400021', { name: 'Хитрый Человек', companyName: 'Уловка Транс', companyForm: 'ТОО', role: 'carrier' });
  assert.equal((await cheat.call('PATCH', '/api/company', { bin })).status, 200);
  await admin.post(`/api/admin/companies/${cheat.me.company.id}/ban`, { banned: true, reason: 'Брал предоплату и пропадал' });
  await cheat.del('/api/me');
  assert.equal(marks().length, 2, 'номер и БИН');
  assert.ok(!JSON.stringify(marks()).includes('77061400021') && !JSON.stringify(marks()).includes(bin), 'в отметках — отпечатки, не сами номер и БИН');

  // тот же номер, новое название — блокировка на месте, модераторы знают
  const again = await signIn('+77061400021', { name: 'Новый Человек', companyName: 'Чистый Лист', companyForm: 'ТОО', role: 'carrier' });
  assert.equal(again.me.company.banned, true);
  assert.equal(again.me.company.banReason, 'Брал предоплату и пропадал');
  assert.equal((await again.call('POST', '/api/listings', { kind: 'truck', points: ['almaty', 'astana'], bodyType: 'tent', weight: 20, dateFrom: day(0), dateTo: day(3) })).data.error, 'banned');
  const note = q1(`SELECT vars, link FROM notifications WHERE user_id = ? AND title = 'Заблокированная компания зарегистрировалась заново'`, adminId);
  assert.equal(JSON.parse(note.vars).name, 'Чистый Лист');
  assert.equal(note.link, `/company/${again.me.company.id}`);

  // БИН заблокированной компании под другим номером не занять
  const friend = await signIn('+77061400022', { name: 'Друг Хитрого', companyName: 'Запасная', companyForm: 'ТОО', role: 'carrier' });
  const taken = await friend.call('PATCH', '/api/company', { bin });
  assert.equal(taken.status, 409);
  assert.equal(taken.data.error, 'bin_banned');

  // модератор снял блокировку — отметки сняты, БИН свободен
  await admin.post(`/api/admin/companies/${again.me.company.id}/ban`, { banned: false, reason: '' });
  assert.equal(marks().length, 0);
  assert.equal((await friend.call('PATCH', '/api/company', { bin })).status, 200);
});

test('удаление аккаунта: плохая история без блокировки — модераторы узнают о возвращении', async () => {
  const admin = client();
  await admin.post('/api/auth/demo', { role: 'admin' });
  const adminId = (await admin.get('/api/me')).user.id;
  const customer = await signIn('+77061400031', { name: 'Заказчик Жалобщик', companyName: 'Жалоба Груз', companyForm: 'ТОО', role: 'customer' });
  const carrier = await signIn('+77061400032', { name: 'Плохой Перевозчик', companyName: 'Срыв Транс', companyForm: 'ТОО', role: 'carrier' });
  await customer.post('/api/complaints', { companyId: carrier.me.company.id, reason: 'fraud', text: 'Взял предоплату' });
  await carrier.del('/api/me');
  const back = await signIn('+77061400032', { name: 'Другой Человек', companyName: 'Свежий Старт', companyForm: 'ТОО', role: 'carrier' });
  assert.equal(back.me.company.banned, false, 'без блокировки работать можно');
  const note = q1(`SELECT vars FROM notifications WHERE user_id = ? AND title = 'Компания с плохой историей зарегистрировалась заново'`, adminId);
  assert.equal(JSON.parse(note.vars).name, 'Свежий Старт');
  assert.equal(q('SELECT 1 FROM departed').length, 0, 'отметка сработала один раз');
});

test('удаление аккаунта: номер и имя не остаются в вакансиях, услугах, каталоге и карточке компании', async () => {
  const owner = await signIn('+77061400041', { name: 'Хозяин Фирмы', companyName: 'Фирма Остаётся', companyForm: 'ТОО', role: 'carrier' });
  await owner.post('/api/team/invite', { phone: '+77061400042', role: 'manager' });
  const mate = await signIn('+77061400042', { name: 'Уходящий Менеджер', joinInvite: true });
  const { id: vacancy } = await mate.post('/api/jobs', { kind: 'vacancy', title: 'Водитель на рефрижератор', cityId: 'almaty' });
  const { id: resume } = await mate.post('/api/jobs', { kind: 'resume', title: 'Ищу работу логистом', cityId: 'almaty' });
  await mate.del('/api/me');
  assert.deepEqual({ ...q1('SELECT user_id, phone, status FROM jobs WHERE id = ?', vacancy) }, { user_id: owner.me.user.id, phone: '+77061400041', status: 'active' }, 'вакансия осталась у компании с номером владельца');
  assert.deepEqual({ ...q1('SELECT phone, status FROM jobs WHERE id = ?', resume) }, { phone: '', status: 'closed' }, 'резюме — личное, оно закрыто');
  assert.equal(q(`SELECT 1 FROM jobs WHERE phone = '+77061400042' UNION ALL SELECT 1 FROM services WHERE phone = '+77061400042'`).length, 0);

  // водитель без компании: запись названа его именем — оно тоже стирается
  const driver = await signIn('+77061400043', { name: 'Ерлан Водителев', role: 'driver' });
  const companyId = driver.me.company.id;
  assert.equal(driver.me.company.name, 'Ерлан Водителев');
  await driver.del('/api/me');
  assert.equal(q1('SELECT name FROM companies WHERE id = ?', companyId).name, 'Аккаунт удалён');

  // опустевшая компания из каталога уходит, в её карточке удалённого человека среди контактов нет
  const gone = await signIn('+77061400044', { name: 'Был Здесь', companyName: 'Пустая Контора', companyForm: 'ТОО', role: 'customer' });
  const goneId = gone.me.company.id;
  assert.ok(JSON.stringify(await owner.get('/api/companies?q=Пустая')).includes('Пустая Контора'));
  await gone.del('/api/me');
  assert.ok(!JSON.stringify(await owner.get(`/api/companies?q=${encodeURIComponent('Пустая')}`)).includes('Пустая Контора'));
  assert.deepEqual((await owner.get(`/api/companies/${goneId}`)).contacts, []);
});

test('удаление аккаунта: обходные пути вокруг блокировки закрыты — приглашение в чужую команду и блокировка задним числом', async () => {
  const admin = client();
  await admin.post('/api/auth/demo', { role: 'admin' });
  const helper = await signIn('+77061400051', { name: 'Сообщник Первый', companyName: 'Прикрытие', companyForm: 'ТОО', role: 'carrier' });

  // владелец заблокированной компании не уходит в чужую команду
  const banned = await signIn('+77061400052', { name: 'Под Блокировкой', companyName: 'Закрытая', companyForm: 'ТОО', role: 'carrier' });
  await admin.post(`/api/admin/companies/${banned.me.company.id}/ban`, { banned: true, reason: 'Подделка документов' });
  await helper.post('/api/team/invite', { phone: '+77061400052', role: 'manager' });
  const hop = await banned.call('POST', '/api/team/accept', { accept: true });
  assert.equal(hop.status, 403, JSON.stringify(hop.data));
  assert.equal(hop.data.error, 'banned');
  await banned.post('/api/team/accept', { accept: false });

  // удалил аккаунт — по приглашению с тем же номером тоже не войти
  await banned.del('/api/me');
  await helper.post('/api/team/invite', { phone: '+77061400052', role: 'manager' });
  const c = client();
  const { devCode } = await c.post('/api/auth/request-code', { phone: '+77061400052' });
  const v = await c.post('/api/auth/verify', { phone: '+77061400052', code: devCode });
  const join = await c.call('POST', '/api/auth/register', { regToken: v.regToken, accept: true, name: 'Снова Я', joinInvite: true });
  assert.equal(join.status, 403, JSON.stringify(join.data));
  assert.equal(join.data.error, 'banned');

  // жалоба → аккаунт удалён → модератор блокирует опустевшую компанию: вернувшийся с тем же номером заблокирован
  const victim = await signIn('+77061400053', { name: 'Пострадавший', companyName: 'Потерпевшие', companyForm: 'ТОО', role: 'customer' });
  const runaway = await signIn('+77061400054', { name: 'Беглец', companyName: 'Беглая Контора', companyForm: 'ТОО', role: 'carrier' });
  const oldId = runaway.me.company.id;
  await victim.post('/api/complaints', { companyId: oldId, reason: 'fraud', text: 'Пропал с предоплатой' });
  await runaway.del('/api/me');
  await admin.post(`/api/admin/companies/${oldId}/ban`, { banned: true, reason: 'Пропал с предоплатой' });
  const back = await signIn('+77061400054', { name: 'Беглец Снова', companyName: 'Новая Беглая', companyForm: 'ТОО', role: 'carrier' });
  assert.equal(back.me.company.banned, true, 'блокировка, выданная после удаления, тоже переходит');
});

test('удаление аккаунта сотрудника не выставляет наружу скрытый номер владельца и чистит номер в прежних компаниях', async () => {
  const owner = await signIn('+77061400061', { name: 'Скрытный Владелец', companyName: 'Тихая Фирма', companyForm: 'ТОО', role: 'carrier' });
  await owner.call('PATCH', '/api/me', { settings: { showPhone: false } });
  assert.equal(JSON.parse(q1('SELECT settings FROM users WHERE id = ?', owner.me.user.id).settings).showPhone, false, 'владелец скрыл номер');
  await owner.post('/api/team/invite', { phone: '+77061400062', role: 'manager' });
  const mate = await signIn('+77061400062', { name: 'Менеджер Услуг', joinInvite: true });
  const { id: card } = await mate.post('/api/services', { category: 'relocation', title: 'Перегон техники', cities: ['almaty'], allCountry: false, description: 'Перегоняем технику по области' });
  assert.equal(q1('SELECT phone FROM services WHERE id = ?', card).phone, '+77061400062');
  await mate.del('/api/me');
  assert.deepEqual({ ...q1('SELECT user_id, phone FROM services WHERE id = ?', card) }, { user_id: owner.me.user.id, phone: '' }, 'карточка у владельца, но без его скрытого номера');
  assert.equal(q(`SELECT 1 FROM services WHERE phone LIKE '%7061400062' UNION ALL SELECT 1 FROM jobs WHERE phone LIKE '%7061400062'`).length, 0);
});
