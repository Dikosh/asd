// Удаление аккаунта не должно снимать блокировку и плохую историю: иначе заблокированный удаляет аккаунт и через минуту
// регистрируется с того же номера чистым. Поэтому при удалении компании, у которой была блокировка, чёрный список,
// низкие оценки или открытые жалобы, остаётся отметка — не сам номер и БИН, а их отпечатки. У остальных не остаётся ничего.
// Номер пришёл снова — блокировка переходит на новую компанию, а о плохой истории узнают модераторы.
// Отпечаток считается с секретным ключом из файла рядом с базой (departed.key): номеров телефонов мало, и по простому
// отпечатку их восстановил бы перебором любой, к кому попала база. В резервную копию ключ не входит: копия без него
// номеров не раскрывает, а после восстановления на новом сервере старые отметки просто перестают срабатывать.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, q, q1, run } from './db.js';
import { notify } from './notify.js';

let key;
function secret() {
  if (key) return key;
  const file = path.join(DATA_DIR, 'departed.key');
  try {
    key = fs.readFileSync(file);
  } catch {
    key = crypto.randomBytes(32);
    try {
      fs.writeFileSync(file, key, { mode: 0o600, flag: 'wx' });
    } catch (e) {
      // ключ не сохранился — отметки проживут до перезапуска, но регистрация и удаление из-за этого не ломаются
      console.error('[departed] не удалось сохранить ключ отметок:', e.message);
    }
  }
  return key;
}
const mark = (kind, value) => crypto.createHmac('sha256', secret()).update(`${kind}:${value}`).digest('base64url');

/** Запомнить уходящую компанию, если ей есть что скрывать. Вызывается до того, как БИН и номер стёрты. */
export function rememberDeparted(companyId, phone) {
  const c = q1('SELECT bin, banned, ban_reason FROM companies WHERE id = ?', companyId);
  const trouble = c.banned
    || q1('SELECT 1 FROM blacklist WHERE company_id = ? LIMIT 1', companyId)
    || q1('SELECT 1 FROM reviews WHERE target_company = ? AND rating <= 2 LIMIT 1', companyId)
    || q1('SELECT 1 FROM service_reviews WHERE target_company = ? AND rating <= 2 LIMIT 1', companyId)
    || q1('SELECT 1 FROM broker_reviews WHERE target_company = ? AND rating <= 2 LIMIT 1', companyId)
    || q1(`SELECT 1 FROM complaints WHERE company_id = ? AND status = 'open' LIMIT 1`, companyId);
  if (!trouble) return;
  for (const m of [mark('phone', phone), c.bin && mark('bin', c.bin)].filter(Boolean))
    run(
      `INSERT INTO departed(mark, company_id, banned, ban_reason) VALUES(?, ?, ?, ?)
       ON CONFLICT(mark) DO UPDATE SET company_id = excluded.company_id, banned = MAX(banned, excluded.banned),
         ban_reason = CASE WHEN excluded.banned THEN excluded.ban_reason ELSE ban_reason END, created_at = excluded.created_at`,
      m, companyId, c.banned ? 1 : 0, c.banned ? c.ban_reason : '',
    );
}

/** Отметка по номеру или БИН — или undefined. */
export const departed = (kind, value) => (value ? q1('SELECT * FROM departed WHERE mark = ?', mark(kind, value)) : undefined);

/**
 * Отметка сработала: остальные отметки прежней компании (её БИН) теперь относятся к новой — модератор снимет блокировку разом.
 * Без companyId (человек вошёл в чужую команду) отметка просто гасится: о возвращении модераторы уже знают.
 */
export function claimDeparted(past, companyId) {
  run('DELETE FROM departed WHERE mark = ?', past.mark);
  if (companyId) run('UPDATE departed SET company_id = ? WHERE company_id = ?', companyId, past.company_id);
}

/** Модераторам: компания с отметкой вернулась. */
export function reportReturn(past, company) {
  notify(q('SELECT id FROM users WHERE is_admin = 1').map((a) => a.id), {
    kind: 'system',
    title: past.banned ? 'Заблокированная компания зарегистрировалась заново' : 'Компания с плохой историей зарегистрировалась заново',
    body: past.banned
      ? '«{name}»: прежний аккаунт был удалён во время блокировки. Блокировка перенесена на новую компанию.'
      : '«{name}»: у прежнего, удалённого аккаунта были жалобы, низкие оценки или записи в чёрном списке. Проверьте компанию.',
    vars: { name: company.name },
    link: `/company/${company.id}`,
  });
}

/** Компанию заблокировали уже после удаления аккаунта (модератор разобрал жалобу) — её отметки становятся блокирующими. */
export const banDeparted = (companyId, reason) => run('UPDATE departed SET banned = 1, ban_reason = ? WHERE company_id = ?', reason, companyId);

/** Блокировку сняли — отметки компании больше не нужны. */
export const forgetDeparted = (companyId) => run('DELETE FROM departed WHERE company_id = ?', companyId);
