// Образцы с пометкой «Пример» на пустой бирже: человек видит, как выглядят заявки, машины, вакансии, резюме и услуги.
// Включаются PUBLIC_SAMPLES=1. Компании образцов помечены is_sample: у них на карточке «Пример», откликнуться, написать,
// заказать услугу и открыть телефон нельзя (L.noSample), в счётчики, цены и витрину для гостей они не идут (L.HIDDEN_CO).
// Рейсов и отзывов у образцов нет и не будет: выдуманная репутация вводила бы людей в заблуждение.
// Без PUBLIC_SAMPLES образцы при запуске снимаются: объявления — в архив, вакансии и резюме закрыты, услуги скрыты.
import { q, q1, run, insert, tx } from './db.js';
import * as L from './lib.js';
import { cityById, roadKm } from './geo.js';

export const SAMPLES_ON = process.env.PUBLIC_SAMPLES === '1';
export const SAMPLE_MARK = 'ПРИМЕР — образец, не настоящее объявление. Откликнуться на него нельзя.';

// [номер-метка, имя, компания, форма, роль, город, о компании]; номер-метка — не телефон: войти под ним нельзя
const PEOPLE = [
  ['sample-1', 'Пример: менеджер', 'Пример — владелец груза', 'ТОО', 'logist', 'almaty', 'Так выглядит карточка владельца груза: кто он, какие грузы отправляет, проверен ли модератором.'],
  ['sample-2', 'Пример: владелец', 'Пример — перевозчик', 'ИП', 'carrier', 'astana', 'Так выглядит карточка перевозчика: парк, направления, отзывы после рейсов.'],
  ['sample-3', 'Пример: логист', 'Пример — логист', 'ТОО', 'logist', 'karaganda', 'Так выглядит карточка логиста или экспедитора.'],
  ['sample-4', 'Пример: брокер', 'Пример — таможенный брокер', 'ТОО', 'broker', 'almaty', 'Так выглядит карточка таможенного брокера.'],
  ['sample-5', 'Пример: водитель', 'Пример — водитель', 'ИП', 'driver', 'shymkent', 'Так выглядит карточка водителя.'],
];
// [чей (номер-метка), вид, откуда, куда, кузов, груз, тонн, м³, тенге за км, описание]
const LISTINGS = [
  ['sample-1', 'cargo', 'almaty', 'astana', 'tent', 'consumer', 20, 82, 330, 'Товары народного потребления на паллетах, 33 паллеты. Загрузка сзади.'],
  ['sample-1', 'cargo', 'shymkent', 'almaty', 'ref', 'food', 18, 80, 400, 'Овощи, режим +2…+4 °C.'],
  ['sample-1', 'cargo', 'pavlodar', 'kostanay', 'board', 'metal', 21, null, 340, 'Металлические трубы, длина 12 м.'],
  ['sample-3', 'cargo', 'almaty', 'tashkent', 'tent', 'furniture', 8, 60, 420, 'Мебель в упаковке, догруз.'],
  ['sample-3', 'cargo', 'aktobe', 'atyrau', 'trawl', 'equipment', 24, null, 520, 'Буровое оборудование, нужен трал.'],
  ['sample-2', 'truck', 'astana', 'almaty', 'ref', null, 20, 82, 310, 'Рефрижератор свободен, готов к загрузке.'],
  ['sample-2', 'truck', 'karaganda', 'almaty', 'tent', null, 22, 92, 300, 'Тент, иду порожняком — возьму попутный груз.'],
  ['sample-2', 'truck', 'almaty', 'shymkent', 'tent', null, 20, 90, 320, 'Тентованный полуприцеп, 92 м³.'],
  ['sample-5', 'truck', 'shymkent', 'tashkent', 'van', null, 3, 18, 350, 'Фургон до 3 тонн.'],
  ['sample-1', 'relocation', 'almaty', 'astana', null, null, null, null, 60, 'Перегнать легковой автомобиль из Алматы в Астану.'],
];
// [чей, вид, должность, город, техника, категории, стаж, зарплата, описание]
const JOBS = [
  ['sample-2', 'vacancy', 'Водитель категории CE на межгород', 'astana', 'Тягач с тентованным полуприцепом', 'CE', 3, 'от 500 000 ₸', 'Рейсы по Казахстану, оплата за рейс.'],
  ['sample-3', 'vacancy', 'Логист по междугородним перевозкам', 'karaganda', '', '', 1, 'от 350 000 ₸', 'Поиск машин и грузов, сопровождение рейсов.'],
  ['sample-5', 'resume', 'Водитель CE, рефрижератор', 'shymkent', 'Рефрижератор', 'CE', 8, 'от 600 000 ₸', 'Опыт международных рейсов, есть ЕСУТД.'],
  ['sample-5', 'resume', 'Водитель категории C, фургон', 'shymkent', 'Фургон', 'C', 4, 'по договорённости', 'Город и область.'],
];
// [чей, вид услуги, название, города, вся страна, описание]
const SERVICES = [
  ['sample-2', 'escort', 'Сопровождение негабаритных грузов', [], 1, 'Машина сопровождения с проблесковыми маячками.'],
  ['sample-4', 'broker', 'Таможенное оформление импорта и экспорта', ['almaty', 'astana'], 0, 'Декларации, сертификаты, консультации.'],
  ['sample-5', 'relocation', 'Перегон автомобилей по Казахстану', [], 1, 'Перегоню легковой автомобиль в любой город.'],
];

const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const desc = (text) => `${SAMPLE_MARK}\n${text}`;

/** Пользователь образца с его компанией: создаётся один раз. */
function person([phone, name, company, form, role, city, about]) {
  const u = q1('SELECT u.* FROM users u JOIN companies c ON c.id = u.company_id WHERE u.phone = ? AND c.is_sample = 1', phone);
  if (u) {
    if (u.name !== name) run('UPDATE users SET name = ? WHERE id = ?', name, u.id); // имя образца поменяли в списке
    // роль, название и текст образца тоже берутся из списка: 23.12.2026 вместо убранной роли «Заказчик» — владелец груза
    if (u.role !== role) run('UPDATE users SET role = ? WHERE id = ?', role, u.id);
    const c = q1('SELECT name, kind, about FROM companies WHERE id = ?', u.company_id);
    if (c.name !== company || c.kind !== role || c.about !== about) {
      run('UPDATE companies SET name = ?, kind = ?, about = ? WHERE id = ?', company, role, about, u.company_id);
      L.resetCompanyCache();
    }
    return u;
  }
  if (q1('SELECT 1 FROM users WHERE phone = ?', phone)) return null; // метка занята чем-то другим — не трогаем
  const companyId = insert('INSERT INTO companies(name, form, kind, about, city_id, is_sample) VALUES(?, ?, ?, ?, ?, 1)', company, form, role, about, city);
  const id = insert(`INSERT INTO users(name, phone, email, role, company_id, settings) VALUES(?, ?, '', ?, ?, '{"showPhone":false}')`, name, phone, role, companyId);
  L.resetCompanyCache();
  return q1('SELECT * FROM users WHERE id = ?', id);
}

/** Создать недостающие образцы и продлить сроки объявлениям. Повторный вызов ничего не дублирует. */
export function ensureSamples() {
  tx(() => {
    const who = new Map();
    for (const p of PEOPLE) {
      const u = person(p);
      if (u) who.set(p[0], u);
    }
    for (const [owner, kind, from, to, body, cargo, weight, volume, perKm, text] of LISTINGS) {
      const u = who.get(owner);
      if (!u) continue;
      const old = q1(`SELECT id FROM listings WHERE company_id = ? AND kind = ? AND from_id = ? AND to_id = ? AND status != 'removed' ORDER BY id DESC LIMIT 1`, u.company_id, kind, from, to);
      if (old) {
        run(`UPDATE listings SET status = 'active', closed_at = NULL, date_from = ?, date_to = ?, description = ? WHERE id = ?`, day(0), day(30), desc(text), old.id);
        continue;
      }
      const km = roadKm([cityById.get(from), cityById.get(to)]);
      insert(
        `INSERT INTO listings(kind, user_id, company_id, points, from_id, to_id, brand, body_type, cargo_type, weight, volume, loading, date_from, date_to,
           pay_terms, rate, description, distance_km, vehicle_kind, licenses)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        kind, u.id, u.company_id, JSON.stringify([from, to]), from, to, kind === 'relocation' ? 'Toyota Camry' : '', body, cargo, weight, volume,
        JSON.stringify(kind === 'relocation' ? [] : ['rear']), day(0), day(30), '["cashless_vat"]', Math.round((km * perKm) / 5000) * 5000, desc(text), km,
        kind === 'relocation' ? 'car' : null, kind === 'relocation' ? '["B"]' : '[]',
      );
    }
    for (const [owner, kind, title, city, vehicle, cats, exp, salary, text] of JOBS) {
      const u = who.get(owner);
      if (!u) continue;
      const old = q1('SELECT id FROM jobs WHERE company_id = ? AND title = ? ORDER BY id DESC LIMIT 1', u.company_id, title);
      if (old) run(`UPDATE jobs SET status = 'active', description = ? WHERE id = ?`, desc(text), old.id);
      else insert(
        `INSERT INTO jobs(kind, user_id, company_id, title, city_id, vehicle, license_cats, experience, salary, date_from, description, phone)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, '')`,
        kind, u.id, u.company_id, title, city, vehicle, cats, exp, salary, desc(text),
      );
    }
    for (const [owner, category, title, cities, all, text] of SERVICES) {
      const u = who.get(owner);
      if (!u) continue;
      const old = q1('SELECT id FROM services WHERE company_id = ? AND title = ? ORDER BY id DESC LIMIT 1', u.company_id, title);
      if (old) run(`UPDATE services SET removed = 0, paid_until = ?, description = ? WHERE id = ?`, `${day(365)}T00:00:00.000Z`, desc(text), old.id);
      else insert(
        `INSERT INTO services(company_id, user_id, category, title, cities, all_country, description, phone, paid_until) VALUES(?, ?, ?, ?, ?, ?, ?, '', ?)`,
        u.company_id, u.id, category, title, JSON.stringify(cities), all, desc(text), `${day(365)}T00:00:00.000Z`,
      );
    }
  });
}

/** Снять образцы: объявления в архив, вакансии и резюме закрыть, услуги скрыть. Компании остаются, но в каталоге не видны. */
export function removeSamples() {
  const ids = q('SELECT id FROM companies WHERE is_sample = 1').map((r) => r.id);
  if (!ids.length) return;
  const list = ids.join(',');
  tx(() => {
    run(`UPDATE listings SET status = 'archived', closed_at = ? WHERE status = 'active' AND company_id IN (${list})`, L.now());
    run(`UPDATE jobs SET status = 'closed' WHERE status = 'active' AND company_id IN (${list})`);
    run(`UPDATE services SET removed = 1 WHERE removed = 0 AND company_id IN (${list})`);
  });
}

/** При запуске и в плановой уборке: включены — поддерживаем, выключены — снимаем. В демо-режиме свои демо-данные.
 * Без нужды базу не трогаем: каждая запись сбрасывает кэши поиска. */
export function syncSamples() {
  const ids = 'SELECT id FROM companies WHERE is_sample = 1';
  if (SAMPLES_ON && !L.DEMO) {
    const live = q1(`SELECT COUNT(*) AS n, MIN(date_to) AS until FROM listings WHERE status = 'active' AND company_id IN (${ids})`);
    const jobs = q1(`SELECT COUNT(*) AS n FROM jobs WHERE status = 'active' AND company_id IN (${ids})`).n;
    const services = q1(`SELECT COUNT(*) AS n FROM services WHERE removed = 0 AND company_id IN (${ids})`).n;
    if (live.n < LISTINGS.length || live.until < day(20) || jobs < JOBS.length || services < SERVICES.length) ensureSamples();
  } else if (q1(`SELECT 1 FROM listings WHERE status = 'active' AND company_id IN (${ids}) UNION ALL SELECT 1 FROM jobs WHERE status = 'active' AND company_id IN (${ids})
      UNION ALL SELECT 1 FROM services WHERE removed = 0 AND company_id IN (${ids}) LIMIT 1`)) removeSamples();
}
