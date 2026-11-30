// Защита базы контактов от выкачивания. Телефон и точные адреса отдаются только в открытой карточке объявления
// или компании, и число таких открытий на компанию в сутки ограничено: человеку, который ищет груз или машину,
// предела хватает с запасом, а программа конкурента упирается в него за минуты. Свои объявления, объявления,
// на которые компания откликнулась, и партнёры по рейсам в счёт не идут.
import { q, q1 } from './db.js';
import { notify } from './notify.js';
import { LIMITS, today } from './lib.js';

const opened = new Map(); // «компания:день» → набор открытых карточек
let day = '';

/**
 * Можно ли показать этой компании контакты карточки `key` («l:12» — объявление, «c:7» — компания).
 * Уже открытая сегодня карточка открывается повторно без счёта. Модераторы получают уведомление, когда компания
 * исчерпала предел: это либо очень активный участник, либо сбор базы.
 */
export function contactAllowed(user, key) {
  if (user.is_admin) return true;
  const now = today();
  if (now !== day) {
    opened.clear();
    day = now;
  }
  const k = `${user.company_id}:${now}`;
  const set = opened.get(k) || opened.set(k, new Set()).get(k);
  if (set.has(key)) return true;
  const c = q1('SELECT name, form, verified, pro FROM company_stats WHERE id = ?', user.company_id);
  const cap = c?.verified === 'verified' || c?.pro ? LIMITS.contactsTrusted : LIMITS.contactsNew;
  if (set.size >= cap) return false;
  set.add(key);
  if (set.size === cap) {
    notify(q('SELECT id FROM users WHERE is_admin = 1').map((a) => a.id), {
      kind: 'system', title: 'Компания открыла слишком много контактов',
      body: '«{name}» за сутки открыла {n} карточек с контактами — предел исчерпан. Так выглядит сбор базы: проверьте компанию.',
      vars: { name: c?.form ? `${c.form} ${c.name}` : c?.name || '', n: cap }, link: `/company/${user.company_id}`,
    });
  }
  return true;
}
// Телефоны в списке «Работа» отдаются сразу, без открытия карточки, поэтому у них свой, меньший счёт: столько разных
// объявлений о работе компания видит с телефоном за сутки. Дальше список приходит без номеров (`phoneHidden`), а номер
// открывается кнопкой по одному объявлению — уже в счёт общего предела контактов (`contactAllowed`). Человеку, который
// ищет водителя, этого хватает, а выкачать раздел пачками по 200 номеров нельзя.
export const JOB_CONTACTS_DAY = 60;
const jobsOpened = new Map(); // «компания:день» → набор объявлений о работе
let jobsDay = '';
export function jobContactAllowed(user, jobId, opened = false) {
  if (user.is_admin) return true;
  const now = today();
  if (now !== jobsDay) {
    jobsOpened.clear();
    jobsDay = now;
  }
  const k = `${user.company_id}:${now}`;
  const set = jobsOpened.get(k) || jobsOpened.set(k, new Set()).get(k);
  if (set.has(jobId)) return true;
  // сверх бесплатных — только то, что человек открыл сам, и в счёт общего предела контактов
  if (set.size >= JOB_CONTACTS_DAY && !(opened && contactAllowed(user, `j:${jobId}`))) return false;
  set.add(jobId);
  return true;
}
/** Для тестов: начать счёт заново. */
export const resetContacts = () => { opened.clear(); jobsOpened.clear(); };
