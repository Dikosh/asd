// Таможенный брокер по грузу: уведомление брокерам, отклик брокера, выбор, «Таможня пройдена», подтверждение, отзывы.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jolda-test-broker-'));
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
  return { call, get: (u) => ok('GET', u), post: (u, b = {}) => ok('POST', u, b) };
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
const cargo = (over = {}) => ({ kind: 'cargo', points: ['almaty', 'tashkent'], bodyType: 'tent', cargoType: 'consumer', weight: 10, volume: 40, loading: ['rear'],
  dateFrom: day(0), dateTo: day(3), rate: 500000, currency: 'KZT', pay: 'cashless_vat', ...over });
const titles = async (c) => (await c.get('/api/notifications')).map((x) => x.title);

test('брокер: уведомление о грузе, выбор, таможня пройдена, подтверждение, отзывы', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Импорт Трейд', companyForm: 'ТОО', role: 'customer' });
  const broker = await signIn({ name: 'Брокер', companyName: 'Кеден Сервис', companyForm: 'ТОО', role: 'broker' });
  const broker2 = await signIn({ name: 'Брокер 2', companyName: 'Декларант', companyForm: 'ИП', role: 'broker' });
  const carrier = await signIn({ name: 'Перевозчик', companyName: 'Жол Транс', companyForm: 'ИП', role: 'carrier' });

  // груз без отметки брокерам не рассылается, с отметкой — рассылается
  await customer.post('/api/listings', cargo({ points: ['almaty', 'astana'] }));
  assert.ok(!(await titles(broker)).includes('Нужен таможенный брокер: {route}'));
  const { id } = await customer.post('/api/listings', cargo({ flags: ['customs'] }));
  assert.ok((await titles(broker)).includes('Нужен таможенный брокер: {route}'));

  // внутренний маршрут: отметка «Нужен таможенный брокер» молча снимается, брокерам не рассылается
  const before = (await titles(broker)).length;
  const { id: inner } = await customer.post('/api/listings', cargo({ flags: ['customs', 'cmr'], points: ['almaty', 'karaganda'] }));
  assert.deepEqual((await customer.get(`/api/listings/${inner}`)).flags, ['cmr']);
  assert.equal((await titles(broker)).length, before);

  // отклик брокера заказчик видит как отклик брокера, со ссылкой на «Отклики»
  await broker.post(`/api/listings/${id}/responses`, { message: 'Оформлю экспорт за день', price: 80000, currency: 'KZT' });
  await broker2.post(`/api/listings/${id}/responses`, { message: 'Сделаю декларацию', currency: 'KZT' });
  await carrier.post(`/api/listings/${id}/responses`, { message: 'Возьму груз', currency: 'KZT' });
  const notes = (await customer.get('/api/notifications')).filter((x) => x.title === 'Отклик таможенного брокера: {route}');
  assert.deepEqual(notes.map((x) => x.vars.name).sort(), ['Декларант', 'Кеден Сервис']);
  assert.ok(notes.every((x) => x.link === '/cabinet/responses'));

  const incoming = (await customer.get('/api/responses')).incoming;
  const fromBroker = incoming.find((r) => r.companyName === 'Кеден Сервис');
  assert.equal(fromBroker.companyKind, 'broker');

  // выбор брокера — не рейс, а таможенное оформление; второму брокеру — отказ, перевозчик может работать дальше
  const chosen = await customer.post(`/api/responses/${fromBroker.id}/accept`);
  assert.ok(chosen.brokerJobId);
  assert.equal(chosen.tripId, null);
  assert.ok((await titles(broker)).includes('Вас выбрали брокером: {route}'));
  assert.ok((await titles(broker2)).includes('Заказчик выбрал другого брокера: {route}'));
  const after = (await customer.get('/api/responses')).incoming;
  assert.equal(after.find((r) => r.companyName === 'Декларант').status, 'declined');
  assert.equal(after.find((r) => r.companyName === 'Жол Транс').status, 'sent');
  assert.equal((await customer.get(`/api/listings/${id}`)).status, 'active');
  // второго брокера на тот же груз уже не выбрать
  const late = await signIn({ name: 'Брокер 3', companyName: 'Таможня Плюс', companyForm: 'ТОО', role: 'broker' });
  assert.equal((await late.call('POST', `/api/listings/${id}/responses`, { message: 'Я тоже', currency: 'KZT' })).status, 409);

  // у брокера оформление ждёт действия — оно в счётчике рейсов
  assert.equal((await broker.get('/api/me')).counters.trips, 1);
  const [job] = await broker.get('/api/broker-jobs');
  assert.equal(job.status, 'active');
  assert.equal(job.myRole, 'broker');
  assert.equal(job.other.name, 'Импорт Трейд');

  // подтвердить раньше отметки брокера нельзя; заказчик не может отметить за брокера
  assert.equal((await customer.call('POST', `/api/broker-jobs/${job.id}/confirm`)).status, 409);
  assert.equal((await customer.call('POST', `/api/broker-jobs/${job.id}/done`)).status, 403);
  // отзыв до подтверждения не оставить
  assert.equal((await broker.call('POST', `/api/broker-jobs/${job.id}/review`, { rating: 5 })).status, 409);

  await broker.post(`/api/broker-jobs/${job.id}/done`);
  assert.ok((await titles(customer)).includes('Таможня пройдена: {route}'));
  assert.equal((await customer.get('/api/me')).counters.trips, 1);
  const [waiting] = await customer.get('/api/broker-jobs');
  assert.equal(waiting.status, 'done');
  assert.ok(waiting.autoCompleteAt);

  await customer.post(`/api/broker-jobs/${job.id}/confirm`);
  assert.ok((await titles(broker)).includes('Оформление подтверждено: {route}'));
  assert.equal((await customer.get('/api/me')).counters.trips, 0);

  // отзывы: виден, когда оставили оба
  await customer.post(`/api/broker-jobs/${job.id}/review`, { rating: 5, text: 'Быстро оформили' });
  assert.equal((await customer.call('POST', `/api/broker-jobs/${job.id}/review`, { rating: 4 })).status, 409);
  const brokerCo = broker.me.company?.id ?? (await broker.get('/api/me')).company.id;
  assert.equal((await carrier.get(`/api/companies/${brokerCo}`)).serviceReviews.length, 0);
  await broker.post(`/api/broker-jobs/${job.id}/review`, { rating: 5, text: 'Чёткий заказчик' });
  const reviews = (await carrier.get(`/api/companies/${brokerCo}`)).serviceReviews;
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].category, 'broker');
  assert.equal(reviews[0].text, 'Быстро оформили');
  assert.equal((await broker.get('/api/broker-jobs'))[0].reviewed, true);
});

test('брокер: отмена оформления открывает выбор заново, без ответа заказчика подтверждается само', async () => {
  const customer = await signIn({ name: 'Заказчик', companyName: 'Экспорт', companyForm: 'ТОО', role: 'customer' });
  const broker = await signIn({ name: 'Брокер', companyName: 'Брокер Один', companyForm: 'ТОО', role: 'broker' });
  const other = await signIn({ name: 'Брокер', companyName: 'Брокер Два', companyForm: 'ТОО', role: 'broker' });
  const outsider = await signIn({ name: 'Чужой', companyName: 'Посторонние', companyForm: 'ТОО', role: 'customer' });
  const { id } = await customer.post('/api/listings', cargo({ flags: ['customs'], points: ['almaty', 'urumqi'] }));
  await broker.post(`/api/listings/${id}/responses`, { message: 'Оформлю', currency: 'KZT' });
  const r1 = (await customer.get('/api/responses')).incoming[0];
  const { brokerJobId } = await customer.post(`/api/responses/${r1.id}/accept`);
  // посторонний оформление не видит и не трогает
  assert.equal((await outsider.call('POST', `/api/broker-jobs/${brokerJobId}/cancel`)).status, 404);
  assert.equal((await outsider.get('/api/broker-jobs')).length, 0);
  await broker.post(`/api/broker-jobs/${brokerJobId}/cancel`);
  assert.ok((await titles(customer)).includes('Таможенное оформление отменено: {route}'));
  // после отмены можно выбрать другого брокера
  await other.post(`/api/listings/${id}/responses`, { message: 'Я оформлю', currency: 'KZT' });
  const r2 = (await customer.get('/api/responses')).incoming.find((r) => r.companyName === 'Брокер Два');
  const second = await customer.post(`/api/responses/${r2.id}/accept`);
  await other.post(`/api/broker-jobs/${second.brokerJobId}/done`);
  // заказчик молчит 3 дня — оформление подтверждается само
  run(`UPDATE broker_jobs SET done_at = ? WHERE id = ?`, new Date(Date.now() - 73 * 3600_000).toISOString(), second.brokerJobId);
  const [job] = await customer.get('/api/broker-jobs');
  assert.equal(job.status, 'completed');
});
