// «Отзывы»: все отзывы участников друг о друге, отзывы о нашей компании и те, что оставили мы.
// Новый отзыв — только после рейса, поэтому рейсы без нашей оценки стоят здесь же, сверху.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Search, Star } from 'lucide-react';
import { api, fmtDate, t, useApp, useLoad } from '../core';
import { Empty, Loading, Stars, Tabs } from '../ui';

type Item = { id: string; rating: number; text: string; createdAt: string; author: string; authorId: number; target: string; targetId: number; source: 'trip' | 'service' | 'broker'; counted: boolean; waiting: boolean };
const SOURCE_L: Record<string, string> = { trip: 'По рейсу', service: 'По услуге', broker: 'По таможенному оформлению' };

export default function ReviewsPage() {
  const { me, routeName } = useApp();
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const { data, loading } = useLoad(() => api<Item[]>(`/reviews?${new URLSearchParams({ tab, q: tab === 'all' ? q : '' })}`), [tab, tab === 'all' ? q : '']);
  const pending = me!.pendingReviews;
  return (
    <div className="stack">
      <h1 className="page-title">{t('Отзывы')}</h1>
      <p className="muted">{t('Что участники пишут друг о друге. Оставить отзыв можно после рейса — так в отзывах нет выдуманных.')}</p>
      {pending.length > 0 && (
        <div className="card stack-s">
          <b>{t('Ждут вашего отзыва')}</b>
          {pending.map((p) => (
            <Link key={p.tripId} to={`/trip/${p.tripId}`} className="line">
              <Star size={18} />
              <span className="grow">{p.companyName}<span className="muted small"> · {t('Рейс №{n}', { n: p.tripId })}{p.points?.length ? ` · ${routeName(p.points)}` : ''}</span></span>
              <ChevronRight size={18} className="muted" />
            </Link>
          ))}
        </div>
      )}
      <Tabs items={[{ value: 'all', label: t('Все отзывы') }, { value: 'about', label: t('О нас') }, { value: 'mine', label: t('Мы оставили') }]} value={tab} onChange={setTab} />
      {tab === 'all' && <div className="search-input"><Search size={17} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Название, БИН или телефон')} aria-label={t('Название, БИН или телефон')} inputMode="search" /></div>}
      {loading && !data ? <Loading /> : (
        <div className="list">
          {data?.map((r) => (
            <div className="card review" key={r.id}>
              <div className="row between wrap"><Link to={`/company/${r.targetId}`}><b>{r.target}</b></Link><span className="muted small">{fmtDate(r.createdAt)}</span></div>
              <div className="row"><Stars value={r.rating} size={15} /><span className="muted small">{t(SOURCE_L[r.source])}</span></div>
              {r.text && <p>{r.text}</p>}
              {tab !== 'mine' && <span className="muted small">{t('Автор')}: <Link to={`/company/${r.authorId}`}>{r.author}</Link>{!r.counted && ` · ${t('компания не проверена — в оценке не учитывается')}`}</span>}
              {r.waiting && <span className="muted small">{t('Появится у всех, когда вторая сторона оставит свой отзыв или пройдёт 7 дней.')}</span>}
            </div>
          ))}
          {data?.length === 0 && <div className="card"><Empty icon={<Star size={26} />} title={t('Отзывов пока нет')} text={t('Отзывы появляются после завершённых рейсов.')} /></div>}
        </div>
      )}
    </div>
  );
}
