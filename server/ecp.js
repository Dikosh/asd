// Проверка компании подписью ЭЦП (НУЦ РК). Браузер подписывает одноразовую строку через NCALayer на компьютере
// владельца, сервер проверяет подпись в NCANode (github.com/ncanode-kz/NCANode, отдельная служба, по умолчанию
// http://127.0.0.1:14579): цепочку до корня НУЦ, отзыв сертификата (OCSP) и совпадение БИН/ИИН с компанией.
// Без NCANODE_URL кнопки «Подтвердить через ЭЦП» нет (meta.ecp = false).
import crypto from 'node:crypto';

export const ecp = { url: (process.env.NCANODE_URL || '').replace(/\/+$/, '') };
export const ecpOn = () => !!ecp.url;

// одноразовая строка на компанию: живёт 10 минут и годится для одной проверки
const NONCE_TTL = 10 * 60_000;
const nonces = new Map();

/** Строка для подписи: человеку в окне NCALayer видно, что и для кого он подписывает. */
export function newNonce(company) {
  for (const [k, v] of nonces) if (v.until < Date.now()) nonces.delete(k);
  const text = `Ovi: подтверждение компании «${company.name}», БИН/ИИН ${company.bin}. ${new Date().toISOString()} ${crypto.randomBytes(12).toString('hex')}`;
  const data = Buffer.from(text, 'utf8').toString('base64');
  nonces.set(company.id, { data, until: Date.now() + NONCE_TTL });
  return data;
}
/** Забирает строку компании (второй раз ту же подпись не принять). */
export function takeNonce(companyId) {
  const n = nonces.get(companyId);
  nonces.delete(companyId);
  return n && n.until >= Date.now() ? n.data : null;
}

// роли в сертификате юрлица, которым можно подтверждать компанию: первый руководитель или лицо с правом подписи
const ORG_SIGNERS = ['CEO', 'CAN_SIGN'];

/**
 * Разбирает ответ NCANode /cms/verify. Возвращает { ok: true, name, iin, bin, kind } или { ok: false, reason }.
 * bin — БИН/ИИН компании из профиля: с ним должен совпасть БИН организации из сертификата или ИИН ИП.
 */
export function checkSigner(r, bin) {
  const signer = r?.signers?.[0];
  const cert = signer?.certificates?.[0];
  if (!r?.valid || !cert) {
    const sub = signer?.subIndication || '';
    if (sub === 'CERT_REVOKED' || cert?.revocations?.some((x) => x.revoked)) return { ok: false, reason: 'revoked' };
    if (sub === 'CHAIN_INCOMPLETE') return { ok: false, reason: 'chain' };
    return { ok: false, reason: 'invalid' };
  }
  if (!cert.valid || cert.revocations?.some((x) => x.revoked)) return { ok: false, reason: cert.revocations?.some((x) => x.revoked) ? 'revoked' : 'expired' };
  if (cert.keyUsage && cert.keyUsage !== 'SIGN') return { ok: false, reason: 'auth_key' };
  const s = cert.subject || {};
  const users = cert.keyUser || [];
  const name = [s.surName || s.lastName, s.commonName && s.surName && s.commonName.startsWith(s.surName) ? s.commonName.slice(s.surName.length).trim() : s.commonName]
    .filter(Boolean).join(' ').trim() || s.commonName || '';
  if (users.includes('ORGANIZATION')) {
    if (s.bin !== bin) return { ok: false, reason: 'bin_mismatch' };
    if (!users.some((u) => ORG_SIGNERS.includes(u))) return { ok: false, reason: 'no_right' };
    return { ok: true, kind: 'organization', name, iin: s.iin || '', bin: s.bin, organization: s.organization || '' };
  }
  // ИП подписывает личной ЭЦП: его БИН равен ИИН
  if (s.iin && s.iin === bin) return { ok: true, kind: 'individual', name, iin: s.iin, bin: '' };
  return { ok: false, reason: 'bin_mismatch' };
}

/** Проверка подписи в NCANode. Ошибка связи — исключение (сервер отвечает «проверка недоступна»). */
export async function verifyCms(cms, data) {
  const res = await fetch(`${ecp.url}/cms/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cms, data, revocationCheck: ['OCSP'] }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json().catch(() => null);
  if (!body) throw new Error(`NCANode ${res.status}`);
  return body;
}
