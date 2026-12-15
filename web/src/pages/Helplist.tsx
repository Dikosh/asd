// «Полезные телефоны» — справочник для водителей в дороге (как Helplist на привычных биржах): тёплые боксы, отогрев,
// мастера, шиномонтаж, запчасти, авторазборы и стоянки по городам. Записи добавляет администратор (server/routes/helplist.js).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MapPin, Phone, PhoneCall, Plus, Trash2 } from 'lucide-react';
import { api, t, useApp, useLoad } from '../core';
import { CitySelect, Empty, Field, Loading, LoadError, Modal, Select } from '../ui';

const CATS: Record<string, string> = {
  warmbox: 'Тёплые боксы', heating: 'Отогрев (и с выездом на трассу)', mechanic: 'Мастера: электрики, мотористы, пневматика', tires: 'Шиномонтаж',
  parts: 'Магазины запчастей', scrap: 'Грузовые авторазборы', parking: 'Стоянки',
};
const ORDER = Object.keys(CATS);
type Item = { id: number; cityId: string; category: string; name: string; phone: string; address: string; note: string };
type Data = { cities: { cityId: string; n: number }[]; items: Item[] };

export default function HelplistPage() {
  const { me, cityName, act } = useApp();
  const isAdmin = !!me?.user.isAdmin;
  const [city, setCity] = useState<string | null>(() => { try { return localStorage.getItem('helplist.city'); } catch { return null; } });
  const pick = (c: string | null) => {
    setCity(c);
    try { if (c) localStorage.setItem('helplist.city', c); else localStorage.removeItem('helplist.city'); } catch { /* приватный режим */ }
  };
  const res = useLoad(() => api<Data>(`/helplist?city=${encodeURIComponent(city || '')}`), [city]);
  const [add, setAdd] = useState(false);
  const groups = ORDER.map((k) => ({ k, items: (res.data?.items || []).filter((x) => x.category === k) })).filter((g) => g.items.length);

  return (
    <div className="stack">
      <h1 className="page-title">{t('Полезные телефоны')}</h1>
      <p className="muted">{t('Тёплые боксы, отогрев, мастера, шиномонтаж, запчасти и авторазборы по городам — когда помощь нужна в дороге.')}</p>
      <div className="row wrap">
        <div className="grow"><CitySelect value={city} onChange={pick} placeholder={t('Выберите город')} /></div>
        {isAdmin && <button className="btn soft" onClick={() => setAdd(true)}><Plus size={16} /> {t('Добавить номер')}</button>}
      </div>
      {res.loading && !res.data ? <Loading /> : res.error ? <LoadError error={res.error} onRetry={res.reload} /> : !city ? (
        res.data!.cities.length ? (
          <div className="card help-cities">
            {res.data!.cities.map((c) => (
              <button key={c.cityId} type="button" className="side-item" onClick={() => pick(c.cityId)}>
                <MapPin size={18} /><span className="grow">{cityName(c.cityId)}</span><span className="muted small">{c.n}</span>
              </button>
            ))}
          </div>
        ) : <div className="card"><Empty icon={<PhoneCall size={26} />} title={t('Справочник пока пуст')} text={t('Знаете хороший тёплый бокс или мастера? Напишите в поддержку — добавим.')}><Link to="/help/support" className="btn soft">{t('Написать в поддержку')}</Link></Empty></div>
      ) : groups.length === 0 ? (
        <div className="card"><Empty title={t('В этом городе пока нет номеров')} text={t('Знаете хороший тёплый бокс или мастера? Напишите в поддержку — добавим.')}><Link to="/help/support" className="btn soft">{t('Написать в поддержку')}</Link></Empty></div>
      ) : groups.map((g) => (
        <section key={g.k} className="stack-s">
          <h2 className="saved-title">{t(CATS[g.k])}</h2>
          <div className="card lrows">
            {g.items.map((x) => (
              <div key={x.id} className="help-row">
                <div className="grow">
                  <b>{x.name}</b>
                  {x.address && <div className="muted small">{x.address}</div>}
                  {x.note && <div className="small">{x.note}</div>}
                </div>
                <a className="btn soft" href={`tel:${x.phone}`}><Phone size={16} /> {x.phone}</a>
                {isAdmin && (
                  <button className="icon-btn" aria-label={t('Удалить')} title={t('Удалить')}
                    onClick={async () => confirm(t('Удалить «{name}» из справочника?', { name: x.name })) && (await act(() => api(`/admin/helplist/${x.id}`, 'DELETE'), t('Запись удалена'))) && res.reload()}>
                    <Trash2 size={17} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
      {city && <p className="muted small">{t('Знаете хороший тёплый бокс или мастера? Напишите в поддержку — добавим.')} <Link to="/help/support">{t('Написать в поддержку')}</Link></p>}
      {add && <AddModal city={city} onClose={() => setAdd(false)} onSaved={() => { setAdd(false); res.reload(); }} />}
    </div>
  );
}

function AddModal({ city, onClose, onSaved }: { city: string | null; onClose: () => void; onSaved: () => void }) {
  const { act } = useApp();
  const [f, setF] = useState({ cityId: city, category: 'warmbox', name: '', phone: '', address: '', note: '' });
  const set = (k: string, v: string | null) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Modal title={t('Добавить номер')} onClose={onClose}>
      <Field label={t('Город')}><CitySelect value={f.cityId} onChange={(v) => set('cityId', v)} placeholder={t('Выберите город')} /></Field>
      <Field label={t('Что это')}><Select value={f.category} onChange={(v) => set('category', v)} options={ORDER.map((k) => ({ value: k, label: t(CATS[k]) }))} /></Field>
      <Field label={t('Название')}><input value={f.name} onChange={(e) => set('name', e.target.value)} maxLength={80} /></Field>
      <Field label={t('Телефон')}><input type="tel" inputMode="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} maxLength={30} /></Field>
      <Field label={t('Адрес (необязательно)')}><input value={f.address} onChange={(e) => set('address', e.target.value)} maxLength={160} /></Field>
      <Field label={t('Комментарий (необязательно)')}><input value={f.note} onChange={(e) => set('note', e.target.value)} maxLength={300} /></Field>
      <div className="row end">
        <button className="btn ghost" onClick={onClose}>{t('Отмена')}</button>
        <button className="btn primary" disabled={!f.cityId || f.name.trim().length < 2 || !f.phone.trim()}
          onClick={async () => (await act(() => api('/admin/helplist', 'POST', f), t('Номер добавлен'))) && onSaved()}>{t('Добавить')}</button>
      </div>
    </Modal>
  );
}
