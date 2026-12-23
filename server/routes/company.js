// Кабинет компании: каталог и проверка, документы, машины, сотрудники, баланс, чёрный список, работа, модерация.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { q, q1, run, insert, tx, UPLOAD_DIR } from '../db.js';
import { cityById, isValidBin } from '../geo.js';
import { contactAllowed, jobContactAllowed } from '../contacts.js';
import * as L from '../lib.js';
import { SAMPLES_ON } from '../samples.js';
import { notify } from '../notify.js';
import { checkSigner, ecpOn, newNonce, takeNonce, verifyCms } from '../ecp.js';
import { track } from '../analytics.js';

const { bad, parse, auth, owner, staff } = L;
const MIME = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const id = (req) => Number(req.params.id);
const optNum = (max) => z.number().min(0).max(max).nullable().optional();

/** Была ли между компаниями состоявшаяся сделка — основание для записи в чёрный список (см. L.DEAL_DONE_SQL). */
const dealBetween = (a, b) =>
  q1(`SELECT id FROM trips WHERE ${L.DEAL_DONE_SQL} AND ((customer_company = :a AND carrier_company = :b) OR (customer_company = :b AND carrier_company = :a)) LIMIT 1`, { a, b });

/** Запрос похож на номер телефона — нормализованный номер, иначе null. */
const phoneQuery = (raw) => {
  if (!/^[\d\s()+-]{10,}$/.test(raw)) return null;
  try { return L.normPhone(raw); } catch { return null; /* не номер — ищем как текст */ }
};

const JOBS_ACTIVE = 5; // объявлений о работе у компании одновременно
const JOBS_DAY = 3; // и новых в сутки

export default function companyRoutes(app) {
  // ---------- каталог компаний ----------
  app.get('/api/companies', auth, (req, res) => {
    L.browseLimit(req);
    const raw = String(req.query.q || '').trim();
    const term = `%${raw}%`;
    const kind = L.ROLES.includes(req.query.kind) ? req.query.kind : null;
    const city = cityById.has(String(req.query.city || '')) ? String(req.query.city) : null;
    // проверка по номеру телефона, как на привычных биржах: только точное совпадение и только у тех, кто не скрыл номер
    // (сам номер в ответе не возвращается — только компания, которой он принадлежит)
    const phone = phoneQuery(raw);
    res.json(
      q(
        `SELECT * FROM company_stats cs WHERE (name LIKE :t OR bin LIKE :t
             OR (:p IS NOT NULL AND EXISTS (SELECT 1 FROM users pu WHERE pu.company_id = cs.id AND pu.phone = :p
               AND COALESCE(json_extract(pu.settings, '$.showPhone'), 1) != 0)))
           AND (:k IS NULL OR kind = :k) AND (:c IS NULL OR city_id = :c)
           AND id NOT IN (SELECT company_id FROM users WHERE is_admin = 1) AND ${L.SAME_SIDE('cs.id')} AND (cs.is_sample = 0 OR :s = 1)
           AND EXISTS (SELECT 1 FROM users u WHERE u.company_id = cs.id AND u.phone NOT LIKE 'deleted-%')
         ORDER BY (verified = 'verified') DESC, trips DESC, reviews DESC, id DESC LIMIT 100`,
        { t: term, p: phone, k: kind, c: city, rv: L.sideOf(req.user), s: SAMPLES_ON && !L.DEMO ? 1 : 0 },
      ).map((c) => ({ ...L.companyOut(c), cityId: c.city_id, bin: c.bin })),
    );
  });
  app.get('/api/companies/:id', auth, (req, res) => {
    const c = q1('SELECT * FROM company_stats WHERE id = ?', id(req));
    if (!c || !L.seesCompany(req.user, c.id)) throw bad('not_found', 'Компания не найдена', 404);
    // контакты сотрудников — в пределах суточного счёта (server/contacts.js); своя компания и партнёры по сделкам — всегда
    const mine = c.id === req.user.company_id;
    if (!mine && !req.user.is_admin) L.rateLimit('card:' + req.user.id, 90, 60_000, 'Слишком много запросов, подождите минуту');
    // водителю из команды контакты чужих компаний не нужны: со сторонами рейса он говорит по телефонам из самого рейса
    const driver = req.user.company_role === 'driver';
    const contact = mine || !driver && !!q1('SELECT 1 FROM trips WHERE (customer_company = :a AND carrier_company = :b) OR (customer_company = :b AND carrier_company = :a) LIMIT 1', { a: req.user.company_id, b: c.id })
      || !driver && contactAllowed(req.user, `c:${c.id}`);
    res.json({
      ...L.companyOut(c),
      contactLimit: !contact,
      bin: c.bin,
      binValid: isValidBin(c.bin),
      about: c.about,
      cityId: c.city_id,
      since: c.created_at,
      mine: c.id === req.user.company_id,
      // запись в чёрный список может оставить только тот, у кого с компанией была сделка
      hadDeal: !!dealBetween(req.user.company_id, c.id),
      isPartner: !!q1('SELECT 1 FROM partners WHERE company_id = ? AND partner_id = ?', req.user.company_id, c.id),
      isBlocked: !!q1('SELECT 1 FROM blocks WHERE company_id = ? AND blocked_id = ?', req.user.company_id, c.id),
      contacts: q(`SELECT name, phone, role, settings, company_id FROM users WHERE company_id = ? AND is_admin = 0 AND company_role != 'driver' AND phone NOT LIKE 'deleted-%' LIMIT 5`, c.id)
        .map((u) => ({ name: u.name, role: u.role, phone: contact ? L.phoneFor(req.user, u) : null })),
      vehicles: q1('SELECT COUNT(*) AS n FROM vehicles WHERE company_id = ?', c.id).n,
      documents: q(`SELECT kind FROM documents WHERE company_id = ? AND status = 'approved' GROUP BY kind`, c.id).map((d) => d.kind),
      reviewList: q(
        `SELECT r.rating, r.text, r.created_at AS createdAt, a.name AS author, a.id AS authorId, a.verified = 'verified' AS counted, t.status AS tripStatus
         FROM visible_reviews r JOIN companies a ON a.id = r.author_company JOIN trips t ON t.id = r.trip_id WHERE r.target_company = ? ORDER BY r.id DESC LIMIT 50`,
        c.id,
      ).map((r) => ({ ...r, counted: !!r.counted })),
      // отзывы по каталогу услуг (после подтверждённой «совместной работы»): в звёздный рейтинг компании не входят — он по рейсам
      serviceReviews: q(
        `SELECT v.rating, v.text, v.created_at AS createdAt, a.name AS author, a.id AS authorId, a.verified = 'verified' AS counted, s.category
         FROM visible_service_reviews v JOIN companies a ON a.id = v.author_company JOIN services s ON s.id = v.service_id WHERE v.target_company = :c
         UNION ALL
         -- и по таможенному оформлению груза (брокер ↔ заказчик)
         SELECT v.rating, v.text, v.created_at AS createdAt, a.name AS author, a.id AS authorId, a.verified = 'verified' AS counted, 'broker' AS category
         FROM visible_broker_reviews v JOIN companies a ON a.id = v.author_company WHERE v.target_company = :c
         ORDER BY createdAt DESC LIMIT 50`,
        { c: c.id },
      ).map((r) => ({ ...r, counted: !!r.counted })),
      blacklist: q(
        `SELECT b.id, b.reason, b.review, b.reply, b.created_at AS createdAt, a.name AS author, a.id AS authorId, a.verified = 'verified' AS counted
         FROM blacklist b JOIN companies a ON a.id = b.author_company WHERE b.company_id = ? ORDER BY b.id DESC`,
        c.id,
      ),
      // водителю из команды объявления и ставки не показываются
      listings: req.user.company_role === 'driver' || !L.seesCompany(req.user, c.id) ? [] : L.listings(req.user, `l.company_id = :c AND l.status = 'active' AND l.date_to >= :today`, { c: c.id, today: L.today() }).slice(0, 10),
    });
  });

  // ---------- отзывы ----------
  // all — обо всех (с поиском по компании: название, БИН, точный номер), about — о нас, mine — что оставили мы (и ещё не видимые другим)
  app.get('/api/reviews', auth, (req, res) => {
    L.browseLimit(req);
    const tab = ['about', 'mine'].includes(req.query.tab) ? req.query.tab : 'all';
    const raw = String(req.query.q || '').trim().slice(0, 100);
    const phone = phoneQuery(raw);
    const v = tab === 'mine' ? '' : 'visible_';
    const who = tab === 'mine' ? 'r.author_company = :c' : tab === 'about' ? 'r.target_company = :c' : '1 = 1';
    const part = (table, source, visible) => `SELECT '${source}' AS source, r.id, r.rating, r.text, r.created_at AS createdAt, r.author_company AS authorId, r.target_company AS targetId, ${visible} AS seen
      FROM ${v}${table} r WHERE ${who}`;
    const seen = (table) => (tab === 'mine' ? `EXISTS (SELECT 1 FROM visible_${table} x WHERE x.id = r.id)` : '1');
    res.json(
      q(
        `SELECT x.*, a.name AS author, (a.verified = 'verified' AND a.banned = 0) AS counted, t.name AS target
         FROM (${part('reviews', 'trip', seen('reviews'))} UNION ALL ${part('service_reviews', 'service', seen('service_reviews'))} UNION ALL ${part('broker_reviews', 'broker', seen('broker_reviews'))}) x
         JOIN companies a ON a.id = x.authorId JOIN companies t ON t.id = x.targetId
         WHERE ${L.SAME_SIDE('x.targetId')} AND ${L.SAME_SIDE('x.authorId')} AND (t.is_sample = 0 OR :s = 1)
           AND (:t = '%%' OR t.name LIKE :t OR t.bin LIKE :t OR (:p IS NOT NULL AND EXISTS (SELECT 1 FROM users pu WHERE pu.company_id = t.id AND pu.phone = :p
             AND COALESCE(json_extract(pu.settings, '$.showPhone'), 1) != 0)))
         ORDER BY x.createdAt DESC, x.id DESC LIMIT 100`,
        { ...(tab === 'all' ? {} : { c: req.user.company_id }), t: `%${raw}%`, p: phone, rv: L.sideOf(req.user), s: SAMPLES_ON && !L.DEMO ? 1 : 0 },
      ).map(({ seen: ok, ...r }) => ({ ...r, id: `${r.source}${r.id}`, counted: !!r.counted, waiting: !ok })),
    );
  });

  // ---------- чёрный список ----------
  app.get('/api/blacklist', auth, (req, res) => {
    res.json(
      q(
        `SELECT b.id, b.reason, b.review, b.reply, b.created_at AS createdAt, b.author_company = :c AS mine, b.company_id = :c AS aboutUs,
           :admin AS canDelete, a.verified = 'verified' AS counted, t.id AS companyId, t.name, t.form, t.bin, a.name AS author, (SELECT COUNT(*) FROM blacklist x WHERE x.company_id = t.id) AS total
         FROM blacklist b JOIN companies t ON t.id = b.company_id JOIN companies a ON a.id = b.author_company
         WHERE (t.name LIKE :t OR t.bin LIKE :t) AND ${L.SAME_SIDE('t.id')} ORDER BY b.id DESC LIMIT 200`,
        { c: req.user.company_id, t: `%${String(req.query.q || '').trim()}%`, admin: req.user.is_admin ? 1 : 0, rv: L.sideOf(req.user) },
      ).map((b) => ({ ...b, mine: !!b.mine, aboutUs: !!b.aboutUs, canDelete: !!b.canDelete, counted: !!b.counted })),
    );
  });
  app.post('/api/blacklist', auth, owner, (req, res) => {
    const b = parse(z.object({ companyId: z.number().int(), reason: z.string().trim().min(3).max(200), review: z.string().trim().max(1000).default('') }), req.body);
    L.requireActiveCompany(req.user);
    if (b.companyId === req.user.company_id) throw bad('own', 'Нельзя добавить свою компанию');
    if (!q1('SELECT 1 FROM companies WHERE id = ?', b.companyId) || !L.seesCompany(req.user, b.companyId)) throw bad('not_found', 'Компания не найдена', 404);
    if (!dealBetween(req.user.company_id, b.companyId))
      throw bad('no_deal', 'В чёрный список можно внести только компанию, с которой у вас был рейс. Если это мошенники — нажмите «Пожаловаться модератору»', 403);
    // правка своей записи без изменений компанию не уведомляет; изменённая запись снимает прежний ответ (он был на другой текст)
    // и компания может ответить заново
    const prev = q1('SELECT reason, review, reply FROM blacklist WHERE company_id = ? AND author_company = ?', b.companyId, req.user.company_id);
    const changed = prev && (prev.reason !== b.reason || prev.review !== b.review);
    run(
      `INSERT INTO blacklist(company_id, author_user, author_company, reason, review) VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(company_id, author_company) DO UPDATE SET reason = excluded.reason, review = excluded.review, reply = CASE WHEN ? THEN '' ELSE reply END`,
      b.companyId, req.user.id, req.user.company_id, b.reason, b.review, changed ? 1 : 0,
    );
    L.resetCompanyCache();
    if (changed) notify(q('SELECT id FROM users WHERE company_id = ?', b.companyId).map((u) => u.id), {
      kind: 'system', title: 'Запись о вашей компании в чёрном списке изменена', body: prev.reply ? 'Прежний ответ снят — можно ответить на новый текст' : 'Вы можете ответить на неё на странице своей компании', link: `/company/${b.companyId}`,
    });
    if (!prev) notify(q('SELECT id FROM users WHERE company_id = ?', b.companyId).map((u) => u.id), {
      kind: 'system', title: 'О вашей компании появилась запись в чёрном списке', body: 'Вы можете ответить на неё на странице своей компании', link: `/company/${b.companyId}`,
    });
    res.json({ ok: true });
  });
  // Компания вправе один раз ответить на запись о себе.
  app.post('/api/blacklist/:id/reply', auth, owner, (req, res) => {
    const { reply } = parse(z.object({ reply: z.string().trim().min(3).max(1000) }), req.body);
    const row = q1('SELECT reply FROM blacklist WHERE id = ? AND company_id = ?', id(req), req.user.company_id);
    if (!row) throw bad('not_found', 'Запись не найдена', 404);
    if (row.reply) throw bad('state', 'Ответ уже опубликован', 409);
    run(`UPDATE blacklist SET reply = ? WHERE id = ? AND company_id = ? AND reply = ''`, reply, id(req), req.user.company_id);
    res.json({ ok: true });
  });
  app.delete('/api/blacklist/:id', auth, (req, res) => {
    // автор убирает свою запись, модератор — любую
    if (req.user.is_admin) {
      const e = q1('SELECT c.name FROM blacklist b JOIN companies c ON c.id = b.company_id WHERE b.id = ?', id(req));
      run('DELETE FROM blacklist WHERE id = ?', id(req));
      L.resetCompanyCache();
      if (e) L.modLog(req.user, 'blacklist_delete', e.name);
    }
    else {
      if (req.user.company_role !== 'owner') throw bad('forbidden', 'Доступно только владельцу компании', 403);
      run('DELETE FROM blacklist WHERE id = ? AND author_company = ?', id(req), req.user.company_id);
      L.resetCompanyCache();
    }
    res.json({ ok: true });
  });

  // ---------- документы и проверка ----------
  app.get('/api/documents', auth, owner, (req, res) => {
    res.json(q('SELECT id, kind, filename, status, note, created_at AS createdAt FROM documents WHERE company_id = ? ORDER BY id DESC', req.user.company_id));
  });
  const docSchema = z.object({ kind: z.enum(L.DOC_KINDS), filename: z.string().trim().min(1).max(120), mime: z.string(), data: z.string() });
  app.post('/api/documents', auth, owner, (req, res) => {
    const b = parse(docSchema, req.body);
    const ext = Object.hasOwn(MIME, b.mime) ? MIME[b.mime] : null;
    if (!ext) throw bad('file_type', 'Допустимы PDF, JPG, PNG или WEBP');
    const buf = Buffer.from(b.data, 'base64');
    if (buf.length < 10) throw bad('file_empty', 'Файл пустой или повреждён — выберите другой');
    if (buf.length > 5 * 1024 * 1024) throw bad('file_size', 'Файл больше 5 МБ');
    if (q1('SELECT COUNT(*) AS n FROM documents WHERE company_id = ?', req.user.company_id).n >= 20) throw bad('limit', 'Не более 20 документов');
    // новый файл того же вида заменяет прежний непринятый: в очереди нет дублей
    for (const old of q(`SELECT id, path FROM documents WHERE company_id = ? AND kind = ? AND status != 'approved'`, req.user.company_id, b.kind)) {
      fs.rmSync(path.join(UPLOAD_DIR, path.basename(old.path)), { force: true });
      run('DELETE FROM documents WHERE id = ?', old.id);
    }
    const name = `${L.token(16)}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
    res.json({ id: insert('INSERT INTO documents(company_id, user_id, kind, filename, mime, path) VALUES(?, ?, ?, ?, ?, ?)',
      req.user.company_id, req.user.id, b.kind, b.filename, b.mime, name) });
  });
  app.get('/api/documents/:id/file', auth, (req, res) => {
    const d = q1('SELECT * FROM documents WHERE id = ?', id(req));
    const mineAsOwner = d && d.company_id === req.user.company_id && req.user.company_role === 'owner';
    if (!d || (!mineAsOwner && !req.user.is_admin)) throw bad('not_found', 'Документ не найден', 404);
    const file = path.join(UPLOAD_DIR, path.basename(d.path));
    if (!fs.existsSync(file)) throw bad('not_found', 'Файл документа не найден', 404);
    res.setHeader('Content-Type', d.mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // файл могут удалить, пока он читается: ошибка потока не должна ронять сервер
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
  app.delete('/api/documents/:id', auth, owner, (req, res) => {
    const d = q1('SELECT * FROM documents WHERE id = ? AND company_id = ?', id(req), req.user.company_id);
    if (d) {
      fs.rmSync(path.join(UPLOAD_DIR, path.basename(d.path)), { force: true });
      run('DELETE FROM documents WHERE id = ?', d.id);
    }
    res.json({ ok: true });
  });
  app.post('/api/company/verify-request', auth, owner, (req, res) => {
    const c = q1('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    if (!isValidBin(c.bin)) throw bad('bin', 'Сначала укажите корректный БИН/ИИН');
    if (!q1(`SELECT 1 FROM documents WHERE company_id = ? AND kind IN ('registration', 'id_card')`, c.id))
      throw bad('documents', 'Загрузите свидетельство о регистрации или удостоверение личности');
    if (c.verified === 'verified') throw bad('state', 'Компания уже проверена', 409);
    // каждая новая заявка — уведомление всем модераторам
    if (c.verified !== 'pending') L.rateLimit('verify:' + c.id, 3, 86400_000, 'Заявку на проверку можно отправить не чаще трёх раз в сутки');
    run(`UPDATE companies SET verified = 'pending', verify_note = '', verify_at = ? WHERE id = ?`, c.verified === 'pending' ? c.verify_at || L.now() : L.now(), c.id);
    L.resetCompanyCache();
    // компании — запись в уведомлениях: всплывающая надпись живёт секунды, а здесь подтверждение можно перечитать
    if (c.verified !== 'pending')
      notify(q(`SELECT id FROM users WHERE company_id = ? AND company_role != 'driver'`, c.id).map((u) => u.id), {
        kind: 'system', title: 'Заявка на проверку принята', body: 'Модератор ответит в течение рабочего дня. О решении придёт уведомление.', link: '/cabinet/profile',
      });
    // модераторы узнают о заявке сразу: клиенту обещан ответ в течение рабочего дня. Повторная отправка той же заявки молчит
    if (c.verified !== 'pending')
      for (const a of q('SELECT id FROM users WHERE is_admin = 1')) notify(a.id, { kind: 'system', title: 'Новая заявка на проверку компании', body: c.name, link: '/cabinet/admin' });
    if (c.verified !== 'pending') track(req, 'Company Verification Requested', { method: 'documents' });
    res.json({ ok: true });
  });

  // ---------- проверка подписью ЭЦП (server/ecp.js) ----------
  // владелец подписывает одноразовую строку в NCALayer; БИН организации или ИИН ИП в сертификате должен совпасть с профилем
  const ecpReady = (req) => {
    if (!ecpOn()) throw bad('ecp_off', 'Проверка через ЭЦП сейчас недоступна — отправьте документы модератору', 503);
    const c = q1('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    if (!isValidBin(c.bin)) throw bad('bin', 'Сначала укажите корректный БИН/ИИН');
    if (c.verified === 'verified') throw bad('state', 'Компания уже проверена', 409);
    return c;
  };
  app.post('/api/company/ecp/start', auth, owner, (req, res) => {
    const c = ecpReady(req);
    L.rateLimit('ecp:' + c.id, 20, 86400_000, 'Слишком много попыток подписи за сутки — попробуйте завтра');
    res.json({ data: newNonce(c) });
  });
  const ECP_REASON = {
    revoked: 'Сертификат ЭЦП отозван. Получите новый ключ в НУЦ РК',
    expired: 'Срок действия ЭЦП истёк. Получите новый ключ в НУЦ РК',
    chain: 'Ключ выдан не НУЦ РК — подойдёт только ЭЦП НУЦ РК',
    invalid: 'Подпись не прошла проверку. Попробуйте ещё раз',
    auth_key: 'Выбран ключ для входа (AUTH). Выберите ключ для подписи (RSA или GOST)',
    bin_mismatch: 'БИН/ИИН в ЭЦП не совпадает с БИН/ИИН компании в профиле',
    no_right: 'Ключ сотрудника без права подписи. Нужна ЭЦП первого руководителя или лица с правом подписи',
  };
  app.post('/api/company/ecp/verify', auth, owner, async (req, res) => {
    const { cms } = parse(z.object({ cms: z.string().min(100).max(200_000) }), req.body);
    const c = ecpReady(req);
    const data = takeNonce(c.id);
    if (!data) throw bad('expired', 'Время на подпись вышло — нажмите «Подтвердить через ЭЦП» ещё раз', 410);
    let r;
    try {
      r = await verifyCms(cms, data);
    } catch (e) {
      console.error('ncanode', e.message);
      throw bad('ecp_down', 'Проверка подписи сейчас недоступна — попробуйте позже или отправьте документы модератору', 503);
    }
    const s = checkSigner(r, c.bin);
    if (!s.ok) throw bad('ecp_' + s.reason, ECP_REASON[s.reason] || ECP_REASON.invalid, 422);
    // пока ждали ответ NCANode, компанию мог проверить модератор — повторно не отмечаем
    const now = q1('SELECT verified FROM companies WHERE id = ?', c.id);
    if (now.verified === 'verified') return res.json({ ok: true });
    run(`UPDATE companies SET verified = 'verified', verify_note = '', verify_method = 'ecp', verify_signer = ?, verify_at = ? WHERE id = ?`,
      s.name.slice(0, 120), L.now(), c.id);
    // документы, ждавшие модератора, больше не нужны: компания подтверждена подписью
    run(`UPDATE documents SET status = 'approved', note = '' WHERE company_id = ? AND status = 'pending'`, c.id);
    L.resetCompanyCache();
    notify(q('SELECT id FROM users WHERE company_id = ?', c.id).map((u) => u.id), {
      kind: 'system', title: 'Компания проверена', body: 'Ваши отзывы теперь учитываются в оценке компаний.', link: '/cabinet/profile',
    });
    track(req, 'Company Verification Requested', { method: 'ecp', result: 'verified' });
    res.json({ ok: true });
  });

  // ---------- модерация ----------
  app.get('/api/admin/queue', auth, L.admin, (_req, res) => {
    res.json({
      // вместе с заявкой — все документы компании: модератор видит картину целиком.
      // Отдельной очередью — только новые документы уже проверенных компаний (например, лицензия);
      // документы компании, которая ещё не отправила заявку, модератору не нужны.
      companies: q(`SELECT id, name, form, bin, kind, created_at AS createdAt FROM companies WHERE verified = 'pending' ORDER BY id`)
        .map((c) => ({ ...c, binValid: isValidBin(c.bin), docs: q(`SELECT id, kind, filename, status FROM documents WHERE company_id = ? ORDER BY id DESC`, c.id) })),
      documents: q(
        `SELECT d.id, d.kind, d.filename, d.status, d.created_at AS createdAt, c.id AS companyId, c.name AS companyName
         FROM documents d JOIN companies c ON c.id = d.company_id WHERE d.status = 'pending' AND c.verified = 'verified' ORDER BY d.id LIMIT 200`,
      ),
    });
  });
  const decision = z.object({ approve: z.boolean(), note: z.string().trim().max(500).default('') });
  app.post('/api/admin/companies/:id', auth, L.admin, (req, res) => {
    const d = parse(decision, req.body);
    const ok = d.approve;
    const c = q1('SELECT verified FROM companies WHERE id = ?', id(req));
    if (!c) throw bad('not_found', 'Компания не найдена', 404);
    // решение принимается по заявке один раз: повторное нажатие не шлёт компании второе уведомление,
    // а проверенную компанию не «отклонить» задним числом — для нарушителя есть блокировка с причиной
    if (c.verified !== 'pending') throw bad('state', 'Заявка уже рассмотрена', 409);
    if (!ok && d.note.length < 5) throw bad('reason', 'Укажите причину отказа — компания её увидит');
    run(`UPDATE companies SET verified = ?, verify_note = ?, verify_method = ?, verify_signer = '' WHERE id = ?`, ok ? 'verified' : 'rejected', ok ? '' : d.note, ok ? 'docs' : '', id(req));
    L.resetCompanyCache();
    // при отказе непроверенные документы компании тоже отклоняются с той же причиной — компания видит, что исправить
    if (!ok) run(`UPDATE documents SET status = 'rejected', note = ? WHERE company_id = ? AND status = 'pending'`, d.note, id(req));
    // при одобрении документы, по которым принято решение, принимаются вместе с компанией и уходят из очереди
    else run(`UPDATE documents SET status = 'approved', note = '' WHERE company_id = ? AND status = 'pending'`, id(req));
    L.modLog(req.user, ok ? 'verify_approve' : 'verify_reject', q1('SELECT name FROM companies WHERE id = ?', id(req))?.name, d.note);
    notify(q('SELECT id FROM users WHERE company_id = ?', id(req)).map((u) => u.id), {
      kind: 'system', title: ok ? 'Компания проверена' : 'Проверка компании не пройдена',
      body: ok ? 'Ваши отзывы теперь учитываются в оценке компаний.' : d.note || 'Проверьте БИН и документы и отправьте заявку заново.', link: '/cabinet/profile',
    });
    res.json({ ok: true });
  });
  app.post('/api/admin/documents/:id', auth, L.admin, (req, res) => {
    const d = parse(decision, req.body);
    const doc = q1('SELECT d.*, c.name FROM documents d JOIN companies c ON c.id = d.company_id WHERE d.id = ?', id(req));
    if (!doc) throw bad('not_found', 'Документ не найден', 404);
    if (!d.approve && d.note.length < 5) throw bad('reason', 'Укажите причину отказа — компания её увидит');
    run('UPDATE documents SET status = ?, note = ? WHERE id = ?', d.approve ? 'approved' : 'rejected', d.approve ? '' : d.note, doc.id);
    L.modLog(req.user, d.approve ? 'doc_approve' : 'doc_reject', `${doc.name}: ${doc.filename}`, d.note);
    if (!d.approve) notify(q(`SELECT id FROM users WHERE company_id = ? AND company_role = 'owner'`, doc.company_id).map((u) => u.id), {
      kind: 'system', title: 'Документ отклонён модератором', body: d.note || doc.filename, link: '/cabinet/profile',
    });
    res.json({ ok: true });
  });

  // ---------- машины ----------
  const vehicleSchema = z.object({
    brand: z.string().trim().min(1).max(60),
    // те же правила, что при подтверждении рейса: иначе о коротком номере человек узнает только в самом конце
    plate: z.string().trim().max(20).transform((v) => v.toUpperCase().replace(/\s+/g, ' ')).refine((v) => !v || v.length >= 4, 'Госномер: не короче 4 знаков').default(''),
    bodyType: z.enum(L.BODY).nullable().optional(),
    weight: optNum(500),
    volume: optNum(1000),
    loading: z.array(z.enum(L.LOADING)).default([]),
  });
  const vehicleOut = (v) => ({ id: v.id, brand: v.brand, plate: v.plate, bodyType: v.body_type, weight: v.weight, volume: v.volume, loading: L.j(v.loading, []) });
  app.get('/api/vehicles', auth, (req, res) => res.json(q('SELECT * FROM vehicles WHERE company_id = ? ORDER BY id DESC', req.user.company_id).map(vehicleOut)));
  app.post('/api/vehicles', auth, (req, res) => {
    L.requireActiveCompany(req.user);
    const b = parse(vehicleSchema, req.body);
    if (q1('SELECT COUNT(*) AS n FROM vehicles WHERE company_id = ?', req.user.company_id).n >= 300) throw L.tbad('limit', 'В списке может быть не больше {n} машин', { n: 300 }, 429);
    if (b.plate && q1('SELECT 1 FROM vehicles WHERE company_id = ? AND plate = ?', req.user.company_id, b.plate)) throw bad('exists', 'Машина с таким госномером уже есть в парке', 409);
    res.json({ id: insert('INSERT INTO vehicles(company_id, brand, plate, body_type, weight, volume, loading) VALUES(?, ?, ?, ?, ?, ?, ?)',
      req.user.company_id, b.brand, b.plate, b.bodyType ?? null, b.weight ?? null, b.volume ?? null, JSON.stringify(b.loading)) });
  });
  app.put('/api/vehicles/:id', auth, (req, res) => {
    const b = parse(vehicleSchema, req.body);
    if (b.plate && q1('SELECT 1 FROM vehicles WHERE company_id = ? AND plate = ? AND id != ?', req.user.company_id, b.plate, id(req))) throw bad('exists', 'Машина с таким госномером уже есть в парке', 409);
    run('UPDATE vehicles SET brand = ?, plate = ?, body_type = ?, weight = ?, volume = ?, loading = ? WHERE id = ? AND company_id = ?',
      b.brand, b.plate, b.bodyType ?? null, b.weight ?? null, b.volume ?? null, JSON.stringify(b.loading), id(req), req.user.company_id);
    res.json({ ok: true });
  });
  app.delete('/api/vehicles/:id', auth, (req, res) => {
    run('DELETE FROM vehicles WHERE id = ? AND company_id = ?', id(req), req.user.company_id);
    res.json({ ok: true });
  });

  // ---------- сотрудники ----------
  const employeeSchema = z.object({
    name: z.string().trim().min(2).max(100),
    phone: z.string().trim().max(20).default(''),
    position: z.string().trim().max(60).default(''),
    licenseCats: z.string().trim().max(30).default(''),
    experience: optNum(70),
    esutd: z.enum(['unknown', 'registered', 'missing']).default('unknown'),
    esutdNumber: z.string().trim().max(40).default(''),
  });
  app.get('/api/employees', auth, (req, res) => {
    res.json(
      q(
        `SELECT id, name, phone, position, license_cats AS licenseCats, experience, esutd, esutd_number AS esutdNumber
         FROM employees WHERE company_id = ? ORDER BY id DESC`,
        req.user.company_id,
      ),
    );
  });
  app.post('/api/employees', auth, (req, res) => {
    L.requireActiveCompany(req.user);
    const b = parse(employeeSchema, req.body);
    if (q1('SELECT COUNT(*) AS n FROM employees WHERE company_id = ?', req.user.company_id).n >= 300) throw L.tbad('limit', 'В списке может быть не больше {n} сотрудников', { n: 300 }, 429);
    if (b.phone && q1('SELECT 1 FROM employees WHERE company_id = ? AND phone = ?', req.user.company_id, b.phone)) throw bad('exists', 'Этот человек уже есть в «Сотрудниках»', 409);
    res.json({ id: insert('INSERT INTO employees(company_id, name, phone, position, license_cats, experience, esutd, esutd_number) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
      req.user.company_id, b.name, b.phone, b.position, b.licenseCats, b.experience ?? null, b.esutd, b.esutdNumber) });
  });
  app.put('/api/employees/:id', auth, (req, res) => {
    const b = parse(employeeSchema, req.body);
    run('UPDATE employees SET name = ?, phone = ?, position = ?, license_cats = ?, experience = ?, esutd = ?, esutd_number = ? WHERE id = ? AND company_id = ?',
      b.name, b.phone, b.position, b.licenseCats, b.experience ?? null, b.esutd, b.esutdNumber, id(req), req.user.company_id);
    res.json({ ok: true });
  });
  app.delete('/api/employees/:id', auth, (req, res) => {
    run('DELETE FROM employees WHERE id = ? AND company_id = ?', id(req), req.user.company_id);
    res.json({ ok: true });
  });

  // ---------- баланс ----------
  app.get('/api/balance', auth, owner, (req, res) => {
    res.json({
      balance: q1('SELECT balance FROM companies WHERE id = ?', req.user.company_id).balance,
      transactions: q('SELECT id, amount, kind, note, created_at AS createdAt FROM transactions WHERE company_id = ? ORDER BY id DESC LIMIT 100', req.user.company_id),
    });
  });
  // Пополнение без платёжного провайдера доступно только в демо-режиме.
  app.post('/api/balance/topup', auth, owner, (req, res) => {
    if (!L.DEMO) throw bad('payments_off', 'Онлайн-оплата ещё не подключена', 501);
    // заблокированная компания не платит: деньги за то, чем нельзя пользоваться, придётся возвращать
    L.requireActiveCompany(req.user);
    const { amount } = parse(z.object({ amount: z.number().int().min(100).max(1_000_000) }), req.body);
    tx(() => {
      run('UPDATE companies SET balance = balance + ? WHERE id = ?', amount, req.user.company_id);
      run(`INSERT INTO transactions(company_id, amount, kind, note) VALUES(?, ?, 'topup', 'Демо-пополнение')`, req.user.company_id, amount);
    });
    res.json({ ok: true });
  });

  // ---------- работа: вакансии и резюме ----------
  const jobSchema = z.object({
    kind: z.enum(['vacancy', 'resume']),
    title: z.string().trim().min(3).max(120),
    cityId: z.string().refine((c) => cityById.has(c), 'Неизвестный город'),
    vehicle: z.string().trim().max(120).default(''),
    licenseCats: z.string().trim().max(30).default(''),
    experience: optNum(70),
    salary: z.string().trim().max(60).default(''),
    dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    description: z.string().trim().max(2000).default(''),
  });
  app.get('/api/jobs', auth, (req, res) => {
    const kind = req.query.kind === 'resume' ? 'resume' : 'vacancy';
    // список с телефонами: человеку столько запросов не нужно, а сбор базы замедляется
    L.browseLimit(req);
    res.json(
      q(
        `SELECT j.id, j.kind, j.title, j.city_id AS cityId, j.vehicle, j.license_cats AS licenseCats, j.experience, j.salary, j.date_from AS dateFrom,
           j.description, j.phone AS rawPhone, CASE WHEN j.user_id = :u OR COALESCE(json_extract(u.settings, '$.showPhone'), 1) THEN j.phone END AS phone, j.created_at AS createdAt, j.user_id = :u AS mine, u.name AS userName, c.name AS companyName, c.id AS companyId, c.is_sample AS sample
         FROM jobs j JOIN users u ON u.id = j.user_id JOIN companies c ON c.id = j.company_id
         WHERE j.kind = :k AND j.status = 'active' AND c.banned = 0 AND (:city IS NULL OR j.city_id = :city) AND ${L.SAME_SIDE('c.id')} ORDER BY c.is_sample, j.id DESC LIMIT 200`,
        { u: req.user.id, k: kind, city: cityById.has(req.query.city) ? req.query.city : null, rv: L.sideOf(req.user) },
      ).map((r) => {
        // свои объявления и объявления своей компании в счёт не идут; сверх дневного счёта номер открывается кнопкой
        const shown = r.mine || !r.phone || r.companyId === req.user.company_id || jobContactAllowed(req.user, r.id);
        const { rawPhone, ...rest } = r;
        // у резюме — оценка водителя по отзывам заказчиков (по его номеру), сам номер при этом не раскрывается
        return { ...rest, mine: !!r.mine, sample: !!r.sample, phone: shown ? r.phone : null, phoneHidden: !shown, driver: kind === 'resume' ? L.driverRating(rawPhone) : undefined };
      }),
    );
  });
  // Номер одного объявления сверх дневного счёта списка: человек открыл его сам — в счёт общего предела контактов.
  // отзывы заказчиков о водителе из резюме
  app.get('/api/jobs/:id/reviews', auth, (req, res) => {
    const job = q1(`SELECT j.phone FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = :id AND j.kind = 'resume' AND j.status = 'active' AND c.banned = 0 AND ${L.SAME_SIDE('c.id')}`,
      { id: id(req), rv: L.sideOf(req.user) });
    if (!job) throw bad('not_found', 'Объявление не найдено', 404);
    res.json(L.driverReviews(job.phone));
  });
  app.post('/api/jobs/:id/phone', auth, (req, res) => {
    const job = q1(
      `SELECT j.id, j.phone FROM jobs j JOIN users u ON u.id = j.user_id JOIN companies c ON c.id = j.company_id
       WHERE j.id = :id AND j.status = 'active' AND c.banned = 0 AND COALESCE(json_extract(u.settings, '$.showPhone'), 1) AND ${L.SAME_SIDE('c.id')}`,
      { id: id(req), rv: L.sideOf(req.user) },
    );
    if (!job) throw bad('not_found', 'Объявление не найдено', 404);
    if (!jobContactAllowed(req.user, job.id, true)) throw bad('contact_limit', 'Сегодня вы открыли слишком много контактов. Телефон появится завтра.', 429);
    res.json({ phone: job.phone });
  });
  app.post('/api/jobs', auth, (req, res) => {
    const b = parse(jobSchema, req.body);
    // те же правила, что у объявлений: заблокированная компания не размещает, раздел нельзя занять одному
    L.requireActiveCompany(req.user);
    if (q1(`SELECT COUNT(*) AS n FROM jobs WHERE company_id = ? AND status = 'active'`, req.user.company_id).n >= JOBS_ACTIVE)
      throw L.tbad('limit', 'Одновременно можно держать не больше {n} объявлений о работе — закройте старые', { n: JOBS_ACTIVE }, 429);
    if (q1(`SELECT COUNT(*) AS n FROM jobs WHERE company_id = ? AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')`, req.user.company_id).n >= JOBS_DAY)
      throw L.tbad('limit', 'В сутки можно разместить не больше {n} объявлений о работе', { n: JOBS_DAY }, 429);
    res.json({ id: insert(
      `INSERT INTO jobs(kind, user_id, company_id, title, city_id, vehicle, license_cats, experience, salary, date_from, description, phone)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      b.kind, req.user.id, req.user.company_id, b.title, b.cityId ?? null, b.vehicle, b.licenseCats, b.experience ?? null, b.salary, b.dateFrom ?? null, b.description, req.user.phone) });
  });
  app.delete('/api/jobs/:id', auth, (req, res) => {
    // автор закрывает своё, модератор — любое (с записью в журнал)
    if (req.user.is_admin) {
      const job = q1(`SELECT title, user_id FROM jobs WHERE id = ? AND status = 'active'`, id(req));
      if (job && job.user_id !== req.user.id) L.modLog(req.user, 'job_remove', `job:${id(req)}`, job.title);
      run(`UPDATE jobs SET status = 'closed' WHERE id = ?`, id(req));
    } else run(`UPDATE jobs SET status = 'closed' WHERE id = ? AND user_id = ?`, id(req), req.user.id);
    res.json({ ok: true });
  });
}
