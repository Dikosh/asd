// Оценки и отзывы, которые повторяются в разных разделах: водитель после рейса, исполнитель услуги, резюме, команда.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Star } from 'lucide-react';
import { api, fmtDate, t, useLoad } from './core';
import { Empty, Loading, Modal, Stars } from './ui';

export type Score = { rating: number | null; reviews: number } | null | undefined;
export interface ReviewItem { rating: number; text: string; createdAt: string; author: string; authorId?: number; counted?: boolean }

/** «★ 4,7 · 12 отзывов». Без отзывов ничего не показывает. По нажатию — список отзывов. */
export function ScoreChip({ s, onClick }: { s: Score; onClick?: () => void }) {
  if (!s || !s.reviews) return null;
  const label = s.rating != null
    ? t('{r} · отзывов: {n}', { r: s.rating.toLocaleString('ru-RU'), n: s.reviews })
    : t('отзывов: {n}', { n: s.reviews });
  return (
    <button type="button" className="chip score" onClick={onClick} disabled={!onClick} title={t('Отзывы')}>
      <Star size={13} fill="currentColor" /> {label}
    </button>
  );
}

export function ReviewList({ items }: { items: ReviewItem[] }) {
  if (!items.length) return <Empty title={t('Отзывов пока нет')} />;
  return (
    <div className="list">
      {items.map((r, i) => (
        <div className="card review" key={i}>
          <div className="row between"><Stars value={r.rating} size={15} /><span className="muted small">{fmtDate(r.createdAt)}</span></div>
          {r.text && <p>{r.text}</p>}
          <span className="muted small">
            {r.authorId ? <Link to={`/company/${r.authorId}`}>{r.author}</Link> : r.author}
            {r.counted === false && ` · ${t('компания не проверена — в оценке не учитывается')}`}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Окно со списком отзывов: url — адрес API, который их отдаёт. */
export function ReviewsModal({ title, url, onClose }: { title: string; url: string; onClose: () => void }) {
  const { data, loading } = useLoad(() => api<ReviewItem[]>(url), [url]);
  return (
    <Modal title={title} onClose={onClose}>
      {loading && !data ? <Loading /> : <ReviewList items={data || []} />}
    </Modal>
  );
}

/** Оценка звёздами и комментарий. onSend возвращает true, если отзыв принят. */
export function ReviewForm({ title, hint, onSend }: { title: string; hint?: string; onSend: (rating: number, text: string) => Promise<boolean | undefined> }) {
  const [rating, setRating] = useState(0);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="card stack-s highlight">
      <b>{title}</b>
      {hint && <p className="muted small">{hint}</p>}
      <div className="center"><Stars value={rating} onChange={setRating} size={32} /></div>
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Что понравилось или не понравилось?')} maxLength={1000} />
      <button className="btn primary block" disabled={!rating || busy} onClick={async () => { setBusy(true); await onSend(rating, text); setBusy(false); }}>{t('Отправить отзыв')}</button>
    </div>
  );
}
