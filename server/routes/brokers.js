// Таможенный брокер по грузу. Брокер откликается на груз (обычный отклик), заказчик видит отклики брокеров отдельно
// и выбирает одного — появляется «таможенное оформление» (broker_jobs). Брокер отмечает «Таможня пройдена»,
// заказчик подтверждает (без ответа — само через 3 дня), затем стороны оставляют отзывы. Рейса с брокером нет:
// груз везёт перевозчик, а брокер оформляет документы.
import { z } from 'zod';
import { q, q1, run, insert, tx } from '../db.js';
import * as L from '../lib.js';
import { notify } from '../notify.js';
import { track } from '../analytics.js';

const { bad, parse, auth, staff } = L;

export const BROKER_CONFIRM_MS = 72 * 3600_000;
const staffOf = (companyId) => q(`SELECT id FROM users WHERE company_id = ? AND company_role != 'driver'`, companyId).map((u) => u.id);
const routeOf = (listingId) => ({ route: L.j(q1('SELECT points FROM listings WHERE id = ?', listingId)?.points, []) });
const reviewSchema = z.object({ rating: z.number().int().min(1).max(5), text: z.string().trim().max(1000).default('') });

export const isBroker = (companyId) => q1('SELECT kind FROM companies WHERE id = ?', companyId)?.kind === 'broker';

/** Новый груз, где нужен брокер: сообщить брокерам. Не больше одного уведомления в час от одной компании. */
export function alertBrokers(listingId, author, visible) {
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const users = q(
    `SELECT u.id, u.company_id FROM users u JOIN companies c ON c.id = u.company_id
     WHERE c.kind = 'broker' AND u.company_role != 'driver' AND u.is_review = 0 AND u.phone NOT LIKE 'deleted-%' AND c.banned = 0 AND c.is_sample = 0 AND u.company_id != ?
     LIMIT 500`,
    author.company_id,
  );
  const pts = L.j(q1('SELECT points FROM listings WHERE id = ?', listingId)?.points, []);
  for (const u of users) {
    if (q1('SELECT 1 FROM blocks WHERE company_id = ? AND blocked_id = ?', author.company_id, u.company_id)) continue;
    if (q1(`SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'match' AND created_at > ? AND json_extract(vars, '$.by') = ?`, u.id, hourAgo, author.company_id)) continue;
    if (!visible(u, listingId)) continue;
    notify(u.id, { kind: 'match', title: 'Нужен таможенный брокер: {route}', body: 'Новый груз — откликнитесь, если оформите документы', vars: { route: pts, by: author.company_id }, link: `/listing/${listingId}` });
  }
}

/** Заказчик выбрал брокера из откликов (вызывается внутри транзакции принятия отклика). Возвращает id оформления. */
export function chooseBroker(row, customer, broker) {
  if (row.kind !== 'cargo') throw bad('broker', 'Брокер не перевозит груз — договоритесь об услугах в чате', 409);
  if (row.l_status !== 'active') throw bad('state', 'Объявление уже закрыто', 409);
  if (q1(`SELECT 1 FROM broker_jobs WHERE listing_id = ? AND status != 'cancelled'`, row.listing_id)) throw bad('broker_chosen', 'Брокер по этому грузу уже выбран', 409);
  run(`UPDATE responses SET status = 'accepted' WHERE id = ?`, row.id);
  return insert(
    `INSERT INTO broker_jobs(listing_id, response_id, customer_company, customer_user, broker_company, broker_user, price, currency) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    row.listing_id, row.id, customer.company, customer.user, broker.company, broker.user, row.price ?? null, row.currency || 'KZT',
  );
}

/** Заказчик принял отклик «под ключ»: растаможку делает перевозчик рейса (внутри транзакции принятия). Возвращает id оформления. */
export function chooseTurnkey(row, customer, carrier, tripId) {
  if (q1(`SELECT 1 FROM broker_jobs WHERE listing_id = ? AND status != 'cancelled'`, row.listing_id))
    throw bad('broker_chosen', 'Растаможка по этому грузу уже выбрана — отклик с растаможкой принять нельзя. Отмените это оформление или договоритесь в чате', 409);
  return insert(
    `INSERT INTO broker_jobs(listing_id, response_id, customer_company, customer_user, broker_company, broker_user, price, currency, trip_id) VALUES(?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    row.listing_id, row.id, customer.company, customer.user, carrier.company, carrier.user, row.currency || 'KZT', tripId,
  );
}

/** Оформление «под ключ» для рейса: одно на отклик, общее для всех его рейсов (груз на несколько машин). */
export const turnkeyJobOf = (t) =>
  t.response_id ? q1(`SELECT id, status FROM broker_jobs WHERE response_id = ? AND trip_id IS NOT NULL AND status != 'cancelled'`, t.response_id) ?? null : null;
const otherLiveTrip = (t) => q1(`SELECT 1 FROM trips WHERE response_id = ? AND status = 'active' AND id != ?`, t.response_id, t.id);
const jobPush = (j) => j.trip_id && L.push([...staffOf(j.customer_company), ...staffOf(j.broker_company)], 'trip', { tripId: j.trip_id });

/** Рейс «под ключ» отменён или сорван. Если по этому отклику не осталось идущих рейсов, неотмеченная растаможка отменяется.
 *  Отмеченную «Таможня пройдена» не трогаем: её подтвердит заказчик, или она подтвердится сама. */
export function dropTurnkey(t) {
  if (!t.response_id || otherLiveTrip(t)) return;
  run(`UPDATE broker_jobs SET status = 'cancelled' WHERE response_id = ? AND trip_id IS NOT NULL AND status = 'active'`, t.response_id);
}

/** Рейс «под ключ» завершён: растаможка — часть перевозки, она закрывается вместе с последним рейсом отклика. */
export function finishTurnkey(t) {
  if (!t.response_id || otherLiveTrip(t)) return;
  run(`UPDATE broker_jobs SET status = 'completed', completed_at = ? WHERE response_id = ? AND trip_id IS NOT NULL AND status IN ('active', 'done')`, L.now(), t.response_id);
}

/** После выбора: брокеру — «Вас выбрали», остальным брокерам по этому грузу — отказ. */
export function afterChoose(jobId) {
  const j = q1('SELECT * FROM broker_jobs WHERE id = ?', jobId);
  // «под ключ» перевозчик уже получил «Отклик принят — рейс создан»: растаможка была в его отклике
  if (!j.trip_id) notify(staffOf(j.broker_company), { kind: 'trip', title: 'Вас выбрали брокером: {route}', vars: routeOf(j.listing_id), body: 'Оформите документы и отметьте «Таможня пройдена»', link: '/cabinet/trips' });
  const others = q(
    `SELECT r.id, r.company_id FROM responses r JOIN companies c ON c.id = r.company_id WHERE r.listing_id = ? AND r.status = 'sent' AND c.kind = 'broker'`,
    j.listing_id,
  );
  for (const o of others) {
    run(`UPDATE responses SET status = 'declined' WHERE id = ?`, o.id);
    notify(staffOf(o.company_id), { kind: 'response', title: j.trip_id ? 'Растаможку по грузу возьмёт перевозчик: {route}' : 'Заказчик выбрал другого брокера: {route}', vars: routeOf(j.listing_id), link: `/listing/${j.listing_id}` });
  }
  // другие отклики «перевозка + растаможка» принять уже нельзя: растаможку делает выбранная компания.
  // Их отклоняем с понятной причиной — перевозчик может откликнуться ещё раз, без растаможки
  for (const o of q(`SELECT id, company_id FROM responses WHERE listing_id = ? AND status = 'sent' AND turnkey = 1`, j.listing_id)) {
    run(`UPDATE responses SET status = 'declined' WHERE id = ?`, o.id);
    notify(staffOf(o.company_id), { kind: 'response', title: 'Растаможку по грузу уже взяла другая компания: {route}', vars: routeOf(j.listing_id), body: 'Можно откликнуться ещё раз — только на перевозку', link: `/listing/${j.listing_id}` });
  }
}

/** Отметка «Таможня пройдена» без ответа заказчика 3 дня — оформление считается подтверждённым. */
export function autoCompleteBrokerJobs() {
  const before = new Date(Date.now() - BROKER_CONFIRM_MS).toISOString();
  for (const j of q(`SELECT id, listing_id, broker_company, customer_company, trip_id FROM broker_jobs WHERE status = 'done' AND done_at < ?`, before)) {
    run(`UPDATE broker_jobs SET status = 'completed', completed_at = ? WHERE id = ? AND status = 'done'`, L.now(), j.id);
    // «под ключ» отзыв оставляют о рейсе, а не об оформлении
    notify(staffOf(j.broker_company), { kind: 'trip', title: 'Оформление подтверждено: {route}', vars: routeOf(j.listing_id), body: j.trip_id ? '' : 'Оставьте отзыв о заказчике', link: '/cabinet/trips' });
    jobPush(j);
  }
}

/** Сколько оформлений ждут действия этой компании: брокер — ещё не отметил, заказчик — не подтвердил. */
export const brokerJobsWaiting = (companyId) =>
  q1(`SELECT (SELECT COUNT(*) FROM broker_jobs WHERE broker_company = :c AND status = 'active')
     + (SELECT COUNT(*) FROM broker_jobs WHERE customer_company = :c AND status = 'done') AS n`, { c: companyId }).n;

export default function brokerRoutes(app) {
  const jobOf = (req) => {
    const j = q1('SELECT * FROM broker_jobs WHERE id = ?', Number(req.params.id));
    if (!j || (j.broker_company !== req.user.company_id && j.customer_company !== req.user.company_id)) throw bad('not_found', 'Оформление не найдено', 404);
    return j;
  };

  app.get('/api/broker-jobs', auth, staff, (req, res) => {
    autoCompleteBrokerJobs();
    const c = req.user.company_id;
    const rows = q(
      `SELECT j.*, l.points, l.cargo_type AS cargoType, l.weight, l.status AS listingStatus,
         cc.name AS customerName, bc.name AS brokerName,
         (SELECT id FROM chats ch WHERE ch.listing_id = j.listing_id AND ch.peer_company = j.broker_company) AS chatId
       FROM broker_jobs j JOIN listings l ON l.id = j.listing_id JOIN companies cc ON cc.id = j.customer_company JOIN companies bc ON bc.id = j.broker_company
       WHERE (j.customer_company = :c OR j.broker_company = :c) ORDER BY j.id DESC LIMIT 100`,
      { c },
    );
    res.json(rows.map((j) => {
      const mine = j.broker_company === c ? 'broker' : 'customer';
      return {
        id: j.id, listingId: j.listing_id, points: L.j(j.points, []), cargoType: j.cargoType, weight: j.weight,
        status: j.status, myRole: mine, price: j.price, currency: j.currency,
        createdAt: j.created_at, doneAt: j.done_at, completedAt: j.completed_at,
        autoCompleteAt: j.status === 'done' && j.done_at ? new Date(Date.parse(j.done_at) + BROKER_CONFIRM_MS).toISOString() : null,
        other: mine === 'broker' ? { companyId: j.customer_company, name: j.customerName } : { companyId: j.broker_company, name: j.brokerName },
        chatId: j.chatId,
        // «под ключ»: растаможку делает перевозчик рейса, цена входит в рейс, отзыв оставляют по рейсу
        tripId: j.trip_id ?? null, turnkey: !!j.trip_id,
        reviewed: !!q1('SELECT 1 FROM broker_reviews WHERE job_id = ? AND author_company = ?', j.id, c),
      };
    }));
  });

  app.post('/api/broker-jobs/:id/done', auth, staff, (req, res) => {
    const j = jobOf(req);
    if (j.broker_company !== req.user.company_id) throw bad('forbidden', 'Отмечает брокер', 403);
    if (j.status !== 'active') throw bad('state', 'Оформление уже отмечено или закрыто', 409);
    run(`UPDATE broker_jobs SET status = 'done', done_at = ? WHERE id = ?`, L.now(), j.id);
    notify(staffOf(j.customer_company), { kind: 'trip', title: 'Таможня пройдена: {route}', vars: routeOf(j.listing_id), body: j.trip_id ? 'Перевозчик отметил оформление — проверьте и подтвердите' : 'Брокер отметил оформление — проверьте и подтвердите', link: '/cabinet/trips' });
    jobPush(j);
    res.json({ ok: true });
  });

  app.post('/api/broker-jobs/:id/confirm', auth, staff, (req, res) => {
    const j = jobOf(req);
    if (j.customer_company !== req.user.company_id) throw bad('forbidden', 'Подтверждает заказчик', 403);
    if (j.status === 'cancelled') throw bad('state', 'Оформление отменено', 409);
    if (j.status === 'completed') throw bad('state', 'Оформление уже подтверждено', 409);
    if (j.status !== 'done') throw bad('state', j.trip_id ? 'Перевозчик ещё не отметил, что таможня пройдена' : 'Брокер ещё не отметил, что таможня пройдена', 409);
    run(`UPDATE broker_jobs SET status = 'completed', completed_at = ? WHERE id = ?`, L.now(), j.id);
    notify(staffOf(j.broker_company), { kind: 'trip', title: 'Оформление подтверждено: {route}', vars: routeOf(j.listing_id), body: j.trip_id ? '' : 'Оставьте отзыв о заказчике', link: '/cabinet/trips' });
    jobPush(j);
    res.json({ ok: true });
  });

  app.post('/api/broker-jobs/:id/cancel', auth, staff, (req, res) => {
    const j = jobOf(req);
    if (!['active', 'done'].includes(j.status)) throw bad('state', 'Оформление уже закрыто', 409);
    tx(() => {
      run(`UPDATE broker_jobs SET status = 'cancelled' WHERE id = ?`, j.id);
      // отклик брокера закрыт: заказчик может выбрать другого брокера. «Под ключ» отклик — это ещё и рейс: он остаётся принятым
      if (!j.trip_id) run(`UPDATE responses SET status = 'declined' WHERE id = ?`, j.response_id);
    });
    const other = j.broker_company === req.user.company_id ? j.customer_company : j.broker_company;
    notify(staffOf(other), { kind: 'trip', title: 'Таможенное оформление отменено: {route}', vars: routeOf(j.listing_id), link: '/cabinet/trips' });
    // брокеры, которым отказали при выборе, узнают, что брокер по грузу снова нужен: иначе выбрать заказчику некого
    const l = q1('SELECT status, flags FROM listings WHERE id = ?', j.listing_id);
    if (l?.status === 'active' && L.j(l.flags, []).includes('customs')) {
      const again = q(`SELECT DISTINCT r.company_id FROM responses r JOIN companies c ON c.id = r.company_id
                       WHERE r.listing_id = ? AND r.status = 'declined' AND c.kind = 'broker' AND r.company_id != ?`, j.listing_id, j.broker_company);
      for (const b of again) notify(staffOf(b.company_id), { kind: 'response', title: 'Брокер по грузу снова нужен: {route}', vars: routeOf(j.listing_id), body: 'Выбранный брокер отменил оформление — можно откликнуться снова', link: `/listing/${j.listing_id}` });
    }
    jobPush(j);
    res.json({ ok: true });
  });

  app.post('/api/broker-jobs/:id/review', auth, staff, (req, res) => {
    const j = jobOf(req);
    const b = parse(reviewSchema, req.body);
    if (j.trip_id) throw bad('turnkey', 'Растаможка была частью рейса — оцените перевозчика в отзыве о рейсе', 409);
    if (j.status !== 'completed') throw bad('state', 'Отзыв можно оставить после того, как заказчик подтвердит оформление', 409);
    L.requireActiveCompany(req.user);
    if (q1('SELECT 1 FROM broker_reviews WHERE job_id = ? AND author_company = ?', j.id, req.user.company_id)) throw bad('duplicate', 'Отзыв уже оставлен', 409);
    const target = j.broker_company === req.user.company_id ? j.customer_company : j.broker_company;
    run('INSERT INTO broker_reviews(job_id, author_user, author_company, target_company, rating, text) VALUES(?, ?, ?, ?, ?, ?)',
      j.id, req.user.id, req.user.company_id, target, b.rating, b.text);
    track(req, 'Review Left', { target: 'broker', rating: b.rating, has_text: !!b.text });
    notify(staffOf(target), { kind: 'review', title: 'О вашей компании оставили отзыв', body: 'Он станет виден, когда вы оставите свой отзыв, или через 7 дней', link: '/cabinet/trips' });
    res.json({ ok: true });
  });
}
