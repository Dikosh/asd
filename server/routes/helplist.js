// «Полезные телефоны» — справочник для водителей в дороге, как Helplist на привычных биржах: тёплые боксы, отогрев
// (в том числе с выездом на трассу), мастера, шиномонтаж, запчасти, авторазборы и стоянки по городам.
// Записи ведёт только администратор: это номера мастерских и магазинов, а не пользователей, поэтому счёт контактов
// (server/contacts.js) их не касается. Видят все вошедшие, кроме тестовых аккаунтов проверяющих магазинов.
import { z } from 'zod';
import { q, q1, run, insert } from '../db.js';
import { cityById } from '../geo.js';
import * as L from '../lib.js';

const { bad, parse, auth, admin } = L;

export const HELP_CATS = ['warmbox', 'heating', 'mechanic', 'tires', 'parts', 'scrap', 'parking'];

const schema = z.object({
  cityId: z.string().refine((id) => cityById.has(id), 'Неизвестный город'),
  category: z.enum(HELP_CATS),
  name: z.string().trim().min(2, 'Название: не короче 2 символов').max(80),
  phone: z.string().trim().min(5).max(30),
  address: z.string().trim().max(160).default(''),
  note: z.string().trim().max(300).default(''),
});

const out = (r) => ({ id: r.id, cityId: r.city_id, category: r.category, name: r.name, phone: r.phone, address: r.address, note: r.note });

export default function helplistRoutes(app) {
  // города, где есть записи, и сколько их — для списка «Выберите город»; с ?city= — записи этого города
  app.get('/api/helplist', auth, (req, res) => {
    if (req.user.is_review) return res.json({ cities: [], items: [] });
    L.browseLimit(req);
    const city = String(req.query.city || '');
    res.json({
      cities: q('SELECT city_id AS cityId, COUNT(*) AS n FROM helplist GROUP BY city_id ORDER BY n DESC'),
      items: city ? q('SELECT * FROM helplist WHERE city_id = ? ORDER BY category, name', city).map(out) : [],
    });
  });
  app.post('/api/admin/helplist', auth, admin, (req, res) => {
    const b = parse(schema, req.body);
    const id = insert('INSERT INTO helplist(city_id, category, name, phone, address, note) VALUES(?, ?, ?, ?, ?, ?)', b.cityId, b.category, b.name, L.normPhone(b.phone), b.address, b.note);
    L.modLog(req.user, 'helplist_add', b.name, b.cityId);
    res.json({ id });
  });
  app.put('/api/admin/helplist/:id', auth, admin, (req, res) => {
    const r = q1('SELECT * FROM helplist WHERE id = ?', Number(req.params.id));
    if (!r) throw bad('not_found', 'Запись не найдена', 404);
    const b = parse(schema, req.body);
    run('UPDATE helplist SET city_id = ?, category = ?, name = ?, phone = ?, address = ?, note = ? WHERE id = ?', b.cityId, b.category, b.name, L.normPhone(b.phone), b.address, b.note, r.id);
    res.json({ ok: true });
  });
  app.delete('/api/admin/helplist/:id', auth, admin, (req, res) => {
    const r = q1('SELECT * FROM helplist WHERE id = ?', Number(req.params.id));
    if (!r) throw bad('not_found', 'Запись не найдена', 404);
    run('DELETE FROM helplist WHERE id = ?', r.id);
    L.modLog(req.user, 'helplist_remove', r.name, r.city_id);
    res.json({ ok: true });
  });
}
