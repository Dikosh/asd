// Платный каталог услуг: перегонщики, машины сопровождения негабарита, таможенные брокеры.
// Исполнитель размещает карточку компании и оплачивает показ с баланса (L.SERVICE_PLAN: сумма за 30 дней);
// заказчики находят его по виду услуги и городу и звонят напрямую. Неоплаченная карточка в каталоге не видна.
import { z } from 'zod';
import { q, q1, run, insert, tx } from '../db.js';
import { cityById } from '../geo.js';
import * as L from '../lib.js';
import { notify } from '../notify.js';
import { track } from '../analytics.js';

const { bad, parse, auth, staff } = L;

const serviceSchema = z.object({
  category: z.enum(L.SERVICE_CATEGORIES),
  title: z.string().trim().min(3, 'Название: не короче 3 символов').max(100),
  cities: z.array(z.string().refine((id) => cityById.has(id), 'Неизвестный город')).max(20).default([]),
  allCountry: z.boolean().default(false),
  description: z.string().trim().max(1500).default(''),
  phone: z.string().trim().max(20).default(''),
}).refine((b) => b.allCountry || b.cities.length > 0, 'Укажите города, где вы работаете, или отметьте «Вся страна»');

function serviceOut(r, viewer) {
  const mine = r.company_id === viewer.company_id;
  const active = !!r.paid_until && r.paid_until > L.now();
  // отметка «Работали вместе» этой компании-заказчика и её отзыв по ней
  const deal = mine ? null : q1('SELECT id, status FROM service_deals WHERE service_id = ? AND customer_company = ?', r.id, viewer.company_id);
  return {
    id: r.id, category: r.category, title: r.title, cities: L.j(r.cities, []), allCountry: !!r.all_country, description: r.description,
    phone: r.phone, paidUntil: r.paid_until, active, mine, views: mine ? r.views : undefined, createdAt: r.created_at,
    company: L.companyOut(r, 'c_'),
    score: L.serviceRating(r.id, r.company_id),
    myDeal: deal ? { id: deal.id, status: deal.status, reviewed: !!q1('SELECT 1 FROM service_reviews WHERE deal_id = ? AND author_company = ?', deal.id, viewer.company_id) } : null,
  };
}
const staffOf = (companyId) => q(`SELECT id FROM users WHERE company_id = ? AND company_role != 'driver'`, companyId).map((u) => u.id);
const reviewSchema = z.object({ rating: z.number().int().min(1).max(5), text: z.string().trim().max(1000).default('') });
const SQL = `SELECT s.*, ${L.COMPANY_COLS('cs', 'c_')} FROM services s JOIN company_stats cs ON cs.id = s.company_id`;

export default function serviceRoutes(app) {
  app.get('/api/services', auth, (req, res) => {
    L.browseLimit(req);
    const cat = L.SERVICE_CATEGORIES.includes(req.query.category) ? req.query.category : null;
    const city = cityById.has(String(req.query.city || '')) ? String(req.query.city) : null;
    const blocked = new Set(q('SELECT blocked_id FROM blocks WHERE company_id = ?', req.user.company_id).map((r) => r.blocked_id));
    const rows = q(`${SQL} WHERE s.removed = 0 AND s.paid_until > ? AND cs.banned = 0 AND ${L.SAME_SIDE('cs.id', '?')} ${cat ? 'AND s.category = ?' : ''} ORDER BY cs.is_sample, s.id DESC`, L.now(), L.sideOf(req.user), ...(cat ? [cat] : []))
      .filter((r) => !blocked.has(r.company_id))
      .filter((r) => !city || r.all_country || L.j(r.cities, []).includes(city))
      .map((r) => serviceOut(r, req.user));
    // сначала проверенные компании и с лучшей репутацией
    const rank = (s) => (s.company.indicator === 'green' ? 0 : s.company.indicator === 'gray' ? 1 : 2);
    rows.sort((a, b) => Number(a.company.sample) - Number(b.company.sample) || rank(a) - rank(b) || (b.company.rating ?? 0) - (a.company.rating ?? 0));
    res.json(rows);
  });

  app.get('/api/services/mine', auth, (req, res) => {
    res.json({ price: L.SERVICE_PLAN.price, days: L.SERVICE_PLAN.days,
      items: q(`${SQL} WHERE s.company_id = ? AND s.removed = 0 ORDER BY s.id DESC`, req.user.company_id).map((r) => serviceOut(r, req.user)) });
  });

  // просмотр карточки (нажатие «Позвонить» / «WhatsApp») считаем для исполнителя — видно, что реклама работает
  app.post('/api/services/:id/view', auth, (req, res) => {
    // один человек — один просмотр в сутки: повторными нажатиями счётчик не накрутить
    const sid = Number(req.params.id);
    if (L.firstTime(`sv:${req.user.id}:${sid}`)) run('UPDATE services SET views = views + 1 WHERE id = ? AND company_id != ?', sid, req.user.company_id);
    res.json({ ok: true });
  });

  app.post('/api/services', auth, staff, (req, res) => {
    L.requireActiveCompany(req.user);
    const b = parse(serviceSchema, req.body);
    if (q1('SELECT COUNT(*) AS n FROM services WHERE company_id = ? AND removed = 0', req.user.company_id).n >= 5) throw bad('limit', 'Не больше 5 карточек услуг у одной компании', 429);
    // номер карточки видят все в каталоге; свой номер подставляем, только если человек не скрыл его в настройках
    const me = q1('SELECT phone, settings FROM users WHERE id = ?', req.user.id);
    const phone = b.phone ? L.normPhone(b.phone) : L.j(me.settings, {}).showPhone !== false ? me.phone : '';
    if (!phone) throw L.bad('validation', 'Укажите телефон для карточки — его увидят заказчики в каталоге', 400);
    const id = insert('INSERT INTO services(company_id, user_id, category, title, cities, all_country, description, phone) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
      req.user.company_id, req.user.id, b.category, b.title, JSON.stringify([...new Set(b.cities)]), b.allCountry ? 1 : 0, b.description, phone);
    res.json({ id });
  });

  const own = (req) => {
    const s = q1('SELECT * FROM services WHERE id = ? AND removed = 0', Number(req.params.id));
    if (!s) throw bad('not_found', 'Карточка не найдена', 404);
    if (s.company_id !== req.user.company_id) throw bad('forbidden', 'Это не ваша карточка', 403);
    return s;
  };
  app.put('/api/services/:id', auth, staff, (req, res) => {
    const s = own(req);
    const b = parse(serviceSchema, req.body);
    const phone = b.phone ? L.normPhone(b.phone) : s.phone;
    run('UPDATE services SET category = ?, title = ?, cities = ?, all_country = ?, description = ?, phone = ? WHERE id = ?',
      b.category, b.title, JSON.stringify([...new Set(b.cities)]), b.allCountry ? 1 : 0, b.description, phone, s.id);
    res.json({ ok: true });
  });
  app.delete('/api/services/:id', auth, (req, res) => {
    const s = q1('SELECT * FROM services WHERE id = ? AND removed = 0', Number(req.params.id));
    if (!s) throw bad('not_found', 'Карточка не найдена', 404);
    // удалить может владелец карточки или модератор (например, по жалобе); оплаченные дни не возвращаются
    if (s.company_id !== req.user.company_id && !req.user.is_admin) throw bad('forbidden', 'Это не ваша карточка', 403);
    if (s.company_id !== req.user.company_id) L.modLog(req.user, 'service_remove', s.company_id, `Карточка услуги №${s.id}`);
    run('UPDATE services SET removed = 1 WHERE id = ?', s.id);
    res.json({ ok: true });
  });

  // Оплата показа: списывается с баланса компании, срок прибавляется к оставшемуся
  app.post('/api/services/:id/pay', auth, L.owner, (req, res) => {
    const s = own(req);
    L.requireActiveCompany(req.user);
    const { price, days } = L.SERVICE_PLAN;
    const until = tx(() => {
      // две оплаты одной карточки за полминуты — это повторное нажатие; другую карточку оплатить можно
      L.requireNoRecentPayment(req.user.company_id, 'service', `Каталог услуг №${s.id} %`);
      const c = q1('SELECT balance FROM companies WHERE id = ?', req.user.company_id);
      if (c.balance < price) {
        const e = bad('balance', 'Недостаточно средств на балансе', 402);
        e.extra = { need: price - c.balance };
        throw e;
      }
      const from = s.paid_until && s.paid_until > L.now() ? Date.parse(s.paid_until) : Date.now();
      const until = new Date(from + days * 86400_000).toISOString();
      run('UPDATE companies SET balance = balance - ? WHERE id = ?', price, req.user.company_id);
      run('UPDATE services SET paid_until = ? WHERE id = ?', until, s.id);
      run(`INSERT INTO transactions(company_id, amount, kind, note) VALUES(?, ?, 'service', ?)`, req.user.company_id, -price, `Каталог услуг №${s.id} до ${until.slice(0, 10)}`);
      return until;
    });
    track(req, 'Service Card Paid', { service_kind: s.category, price_kzt: price });
    res.json({ paidUntil: until });
  });
  // ---------- «Работали вместе» и отзывы по услугам ----------
  // Заказчик отмечает, что работал с исполнителем; исполнитель подтверждает. Без подтверждения отзыва нет:
  // иначе конкурент мог бы оставить отзыв, ни разу не обратившись к исполнителю.
  app.post('/api/services/:id/deal', auth, staff, (req, res) => {
    const s = q1('SELECT * FROM services WHERE id = ? AND removed = 0', Number(req.params.id));
    if (!s || !L.seesCompany(req.user, s.company_id)) throw bad('not_found', 'Карточка не найдена', 404);
    if (s.company_id === req.user.company_id) throw bad('forbidden', 'Это ваша карточка', 403);
    L.noSample(s.company_id);
    L.requireActiveCompany(req.user);
    L.rateLimit('sdeal:' + req.user.company_id, 10, 86400_000, 'Слишком много отметок за сутки — попробуйте завтра');
    if (q1('SELECT 1 FROM service_deals WHERE service_id = ? AND customer_company = ?', s.id, req.user.company_id)) throw bad('duplicate', 'Вы уже отмечали работу с этим исполнителем', 409);
    const id = insert('INSERT INTO service_deals(service_id, provider_company, customer_company, customer_user) VALUES(?, ?, ?, ?)', s.id, s.company_id, req.user.company_id, req.user.id);
    const me = q1('SELECT name FROM companies WHERE id = ?', req.user.company_id);
    notify(staffOf(s.company_id), { kind: 'review', title: 'Компания «{name}» отметила, что работала с вами', vars: { name: me.name }, body: 'Подтвердите — и вы сможете оставить отзывы друг о друге', link: '/services?cat=deals' });
    res.json({ id });
  });
  // отметки моей компании: входящие (я исполнитель) и исходящие (я заказчик)
  app.get('/api/service-deals', auth, staff, (req, res) => {
    const reviewed = (id) => !!q1('SELECT 1 FROM service_reviews WHERE deal_id = ? AND author_company = ?', id, req.user.company_id);
    const list = (sql) => q(sql, req.user.company_id).map((d) => ({ ...d, reviewed: reviewed(d.id) }));
    res.json({
      incoming: list(`SELECT d.id, d.status, d.created_at AS createdAt, s.title, s.category, c.id AS companyId, c.name AS companyName FROM service_deals d
        JOIN services s ON s.id = d.service_id JOIN companies c ON c.id = d.customer_company WHERE d.provider_company = ? AND d.status != 'declined' ORDER BY d.id DESC LIMIT 100`),
      outgoing: list(`SELECT d.id, d.status, d.created_at AS createdAt, s.title, s.category, c.id AS companyId, c.name AS companyName FROM service_deals d
        JOIN services s ON s.id = d.service_id JOIN companies c ON c.id = d.provider_company WHERE d.customer_company = ? ORDER BY d.id DESC LIMIT 100`),
    });
  });
  const dealOf = (req) => {
    const d = q1('SELECT * FROM service_deals WHERE id = ?', Number(req.params.id));
    if (!d || (d.provider_company !== req.user.company_id && d.customer_company !== req.user.company_id)) throw bad('not_found', 'Отметка не найдена', 404);
    return d;
  };
  app.post('/api/service-deals/:id/decide', auth, staff, (req, res) => {
    const d = dealOf(req);
    const { ok } = parse(z.object({ ok: z.boolean() }), req.body);
    if (d.provider_company !== req.user.company_id) throw bad('forbidden', 'Подтверждает исполнитель', 403);
    if (d.status !== 'pending') throw bad('state', 'Отметка уже рассмотрена', 409);
    run('UPDATE service_deals SET status = ?, decided_at = ? WHERE id = ?', ok ? 'confirmed' : 'declined', L.now(), d.id);
    if (ok) notify(staffOf(d.customer_company), { kind: 'review', title: 'Исполнитель подтвердил совместную работу', body: 'Теперь можно оставить отзыв в разделе «Услуги»', link: '/services?cat=deals' });
    res.json({ ok: true });
  });
  app.post('/api/service-deals/:id/review', auth, staff, (req, res) => {
    const d = dealOf(req);
    const b = parse(reviewSchema, req.body);
    if (d.status !== 'confirmed') throw bad('state', 'Отзыв можно оставить после того, как исполнитель подтвердит совместную работу', 409);
    L.requireActiveCompany(req.user);
    if (q1('SELECT 1 FROM service_reviews WHERE deal_id = ? AND author_company = ?', d.id, req.user.company_id)) throw bad('duplicate', 'Отзыв уже оставлен', 409);
    const target = d.provider_company === req.user.company_id ? d.customer_company : d.provider_company;
    run('INSERT INTO service_reviews(deal_id, service_id, author_user, author_company, target_company, rating, text) VALUES(?, ?, ?, ?, ?, ?, ?)',
      d.id, d.service_id, req.user.id, req.user.company_id, target, b.rating, b.text);
    track(req, 'Review Left', { target: 'service', rating: b.rating, has_text: !!b.text });
    notify(staffOf(target), { kind: 'review', title: 'О вашей компании оставили отзыв', body: 'Он станет виден, когда вы оставите свой отзыв, или через 7 дней', link: '/services?cat=deals' });
    res.json({ ok: true });
  });
  // отзывы заказчиков об исполнителе по этой карточке
  app.get('/api/services/:id/reviews', auth, (req, res) => {
    const s = q1('SELECT id, company_id FROM services WHERE id = ?', Number(req.params.id));
    if (!s || !L.seesCompany(req.user, s.company_id)) throw bad('not_found', 'Карточка не найдена', 404);
    res.json(q(`SELECT v.rating, v.text, v.created_at AS createdAt, a.name AS author, a.id AS authorId, a.verified = 'verified' AS counted
      FROM visible_service_reviews v JOIN companies a ON a.id = v.author_company WHERE v.service_id = ? AND v.target_company = ? ORDER BY v.id DESC LIMIT 50`, s.id, s.company_id)
      .map((r) => ({ ...r, counted: !!r.counted })));
  });
}
