// Опрос участников рынка (/survey): заказчики, перевозчики, водители, логисты, экспедиторы, брокеры отвечают без входа.
// Страница и вопросы — отдельные файлы в server/survey/ (не часть React-сайта): ссылку рассылают в мессенджерах,
// открываться она должна быстро. Сервер хранит ответ как есть; итоги считает страница /survey/results (только модератор).
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { db, insert, q } from './db.js';
import { admin, auth, bad, ip, now, parse, rateLimit } from './lib.js';

db.exec(`CREATE TABLE IF NOT EXISTS survey_answers(
  id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, lang TEXT NOT NULL, role TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
  answers TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '', seconds INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS survey_answers_role ON survey_answers(role);`);

export const SURVEY_ROLES = ['customer', 'carrier', 'driver', 'logist', 'forwarder', 'broker'];
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'survey');
const id = z.string().regex(/^[a-z0-9_]{1,40}$/);

const Answer = z.object({
  role: z.enum(SURVEY_ROLES),
  lang: z.enum(['kk', 'ru']),
  source: z.string().max(40).regex(/^[\w.-]*$/).default(''),
  seconds: z.number().int().min(0).max(86400).default(0),
  // ответ на вопрос: выбранные варианты и свой текст
  answers: z.record(id, z.object({ p: z.array(id).max(30).default([]), t: z.string().max(1500).default('') })),
  contact: z.object({ name: z.string().max(80).default(''), phone: z.string().max(40).default('') }).optional(),
  website: z.string().max(200).optional(), // ловушка для роботов: поле скрыто от людей
});

export default function surveyRoutes(app) {
  app.post('/api/survey', (req, res) => {
    // в одной конторе может быть несколько человек за одним адресом — запас есть, а заваливать базу нельзя
    rateLimit('survey:' + ip(req), 20, 3600_000, 'Слишком много запросов, подождите минуту');
    const b = parse(Answer, req.body);
    if (Object.keys(b.answers).length > 80) throw bad('validation', 'Слишком длинный список в запросе');
    if (b.website) return res.json({ ok: true });
    const answers = {};
    for (const [k, v] of Object.entries(b.answers)) {
      const t = v.t.trim();
      if (v.p.length || t) answers[k] = { p: [...new Set(v.p)], t };
    }
    const c = b.contact && (b.contact.name.trim() || b.contact.phone.trim()) ? JSON.stringify({ name: b.contact.name.trim(), phone: b.contact.phone.trim() }) : '';
    insert('INSERT INTO survey_answers(created_at, lang, role, source, answers, contact, seconds) VALUES(?, ?, ?, ?, ?, ?, ?)',
      now(), b.lang, b.role, b.source, JSON.stringify(answers), c, b.seconds);
    res.json({ ok: true });
  });

  app.get('/api/admin/survey', auth, admin, (_req, res) => {
    const rows = q('SELECT id, created_at AS at, lang, role, source, answers, contact, seconds FROM survey_answers ORDER BY id DESC');
    res.json(rows.map((r) => ({ ...r, answers: JSON.parse(r.answers), contact: r.contact ? JSON.parse(r.contact) : null })));
  });

  // страницы опроса: открываются без входа и без собранного сайта; поисковикам их не показываем
  const page = (file) => (_req, res) => res.set({ 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex' }).sendFile(path.join(DIR, file));
  app.get(['/survey', '/survey/'], page('index.html'));
  app.get(['/survey/results', '/survey/results/'], page('results.html'));
  app.use('/survey', express.static(DIR, { index: false, maxAge: 0, setHeaders: (res) => res.set('X-Robots-Tag', 'noindex') }));
}
