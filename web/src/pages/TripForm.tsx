// ТТН и путевой лист по рейсу. Ovi заполняет бланк из данных рейса, компания правит любое поле и печатает или сохраняет PDF.
// Сохраняются только поля, которые отличаются от данных рейса: заменили водителя или машину — бланк подхватит новое.
// Состав сведений — по приложению 1 к Правилам перевозок грузов автомобильным транспортом (приказ МИР РК № 546).
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Printer, RotateCcw, Save } from 'lucide-react';
import { api, CARGO_L, companyTitle, t, Trip, useApp, useLoad } from '../core';
import { Empty, Loading } from '../ui';

type Kind = 'ttn' | 'waybill';
type Ctx = { trip: Trip; city: (id: string) => string };
type F = { key: string; label: string; fill?: (c: Ctx) => string | null | undefined };
type Section = { title: string; fields: F[] };

const pad = (n: number) => String(n).padStart(2, '0');
const date = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
};
const stamp = (iso?: string | null) => (iso ? `${date(iso)} ${pad(new Date(iso).getHours())}:${pad(new Date(iso).getMinutes())}` : '');
/** Когда рейс перешёл на этап: из истории этапов. */
const at = (trip: Trip, stage: string) => stamp(trip.events?.find((e) => e.stage === stage)?.at);
const vehicle = (trip: Trip) => [trip.confirmed ? trip.vehicle.brand : trip.brand, trip.confirmed && trip.vehicle.plate].filter(Boolean).join(', ');
/** Город пункта и адрес; если город уже написан в адресе, второй раз его не повторяем. */
const place = (c: Ctx, i: number, address?: string) => {
  const city = c.city(c.trip.points.at(i) || '');
  return address && city && address.toLowerCase().includes(city.toLowerCase()) ? address : [city, address].filter(Boolean).join(', ');
};

const TTN: Section[] = [
  { title: 'Грузоотправитель', fields: [
    { key: 'shipperName', label: 'Наименование', fill: ({ trip }) => (trip.customer.name ? companyTitle(trip.customer) : '') },
    { key: 'shipperBin', label: 'БИН / ИИН', fill: ({ trip }) => trip.customer.bin },
    { key: 'shipperAddress', label: 'Адрес' },
    { key: 'shipperPhone', label: 'Телефон', fill: ({ trip }) => trip.customer.phone },
  ] },
  { title: 'Грузополучатель', fields: [
    { key: 'consigneeName', label: 'Наименование' },
    { key: 'consigneeBin', label: 'БИН / ИИН' },
    { key: 'consigneeAddress', label: 'Адрес', fill: (c) => place(c, -1, c.trip.unloadAddress) },
    { key: 'consigneePhone', label: 'Телефон' },
  ] },
  { title: 'Перевозчик', fields: [
    { key: 'carrierName', label: 'Наименование', fill: ({ trip }) => companyTitle(trip.carrier) },
    { key: 'carrierBin', label: 'БИН / ИИН', fill: ({ trip }) => trip.carrier.bin },
    { key: 'carrierAddress', label: 'Адрес' },
    { key: 'carrierPhone', label: 'Телефон', fill: ({ trip }) => trip.carrier.phone },
  ] },
  { title: 'Груз', fields: [
    { key: 'cargoName', label: 'Наименование (вид) груза', fill: ({ trip }) => (trip.cargoType ? t(CARGO_L[trip.cargoType]) : '') },
    { key: 'cargoCode', label: 'Код груза по Национальному каталогу товаров' },
    { key: 'cargoWeight', label: 'Масса груза, т', fill: ({ trip }) => (trip.weight ? String(trip.weight) : '') },
    { key: 'cargoPlaces', label: 'Количество мест' },
    { key: 'cargoSize', label: 'Габариты груза (длина × ширина × высота), м' },
    { key: 'cargoDanger', label: 'Класс опасности (для опасного груза)' },
    { key: 'cargoValue', label: 'Объявленная ценность груза' },
    { key: 'cargoWeighing', label: 'Акт замера / акт взвешивания' },
  ] },
  { title: 'Перевозка', fields: [
    { key: 'loadPlace', label: 'Пункт и адрес погрузки', fill: (c) => place(c, 0, c.trip.loadAddress) },
    { key: 'unloadPlace', label: 'Пункт и адрес выгрузки', fill: (c) => place(c, -1, c.trip.unloadAddress) },
    { key: 'vehicle', label: 'Автомобиль: марка, госномер', fill: ({ trip }) => vehicle(trip) },
    { key: 'trailer', label: 'Прицеп / полуприцеп: госномер', fill: ({ trip }) => (trip.confirmed ? trip.vehicle.trailerPlate : '') },
    { key: 'driver', label: 'Водитель (Ф. И. О.)', fill: ({ trip }) => (trip.confirmed ? trip.driver?.name : '') },
    { key: 'waybillNo', label: 'Номер путевого листа' },
    { key: 'permit', label: 'Разрешение на перевозку опасного, крупногабаритного или тяжеловесного груза: номер, срок' },
    { key: 'routePermit', label: 'Номер отечественного / иностранного разрешения' },
  ] },
  { title: 'Отметки о времени', fields: [
    { key: 'loadArrive', label: 'Прибытие под погрузку', fill: ({ trip }) => at(trip, 'loading') },
    { key: 'loadLeave', label: 'Убытие с погрузки', fill: ({ trip }) => at(trip, 'in_transit') },
    { key: 'unloadArrive', label: 'Прибытие под выгрузку', fill: ({ trip }) => at(trip, 'unloading') },
    { key: 'unloadLeave', label: 'Убытие с выгрузки', fill: ({ trip }) => at(trip, 'delivered') },
  ] },
];

const WAYBILL: Section[] = [
  { title: 'Перевозчик', fields: [
    { key: 'carrierName', label: 'Наименование', fill: ({ trip }) => companyTitle(trip.carrier) },
    { key: 'carrierBin', label: 'БИН / ИИН', fill: ({ trip }) => trip.carrier.bin },
    { key: 'carrierAddress', label: 'Адрес' },
    { key: 'carrierPhone', label: 'Телефон', fill: ({ trip }) => trip.carrier.phone },
  ] },
  { title: 'Водитель и автомобиль', fields: [
    { key: 'driver', label: 'Водитель (водители): Ф. И. О.', fill: ({ trip }) => (trip.confirmed ? trip.driver?.name : '') },
    { key: 'medical', label: 'Медицинское освидетельствование водителя' },
    { key: 'vehicle', label: 'Автомобиль: марка, госномер', fill: ({ trip }) => vehicle(trip) },
    { key: 'trailer', label: 'Прицеп / полуприцеп: госномер', fill: ({ trip }) => (trip.confirmed ? trip.vehicle.trailerPlate : '') },
    { key: 'inspection', label: 'Обязательный техосмотр: пройден, действует до' },
    { key: 'maxMass', label: 'Разрешённая максимальная масса, т' },
    { key: 'dimensions', label: 'Габариты автомобиля (длина × ширина × высота), м' },
  ] },
  { title: 'Рейс', fields: [
    { key: 'route', label: 'Маршрут: начальный, промежуточные и конечный пункты', fill: ({ trip, city }) => trip.points.map(city).join(' → ') },
    { key: 'departure', label: 'Место (адрес) и время выезда из начального пункта', fill: (c) => place(c, 0, c.trip.loadAddress) },
    { key: 'ttn', label: 'Номер и дата ТТН / CMR' },
    { key: 'baseOut', label: 'Выезд с базы перевозчика: дата, время' },
    { key: 'finish', label: 'Прибытие в конечный пункт: дата, время', fill: ({ trip }) => at(trip, 'unloading') },
    { key: 'baseIn', label: 'Возвращение на базу перевозчика: дата, время' },
    { key: 'trips', label: 'Количество рейсов', fill: () => '1' },
  ] },
  { title: 'Пробег и топливо', fields: [
    { key: 'odoStart', label: 'Показания одометра до рейса, км' },
    { key: 'odoEnd', label: 'Показания одометра после рейса, км' },
    { key: 'distance', label: 'Протяжённость рейса, км', fill: ({ trip }) => (trip.distanceKm ? String(trip.distanceKm) : '') },
    { key: 'mileage', label: 'Пробег автомобиля, км' },
    { key: 'fuelKind', label: 'Марка топлива' },
    { key: 'fuelUsed', label: 'Расход топлива, л' },
  ] },
];

type DocSpec = { title: string; sections: Section[]; signs: string[] };
const DOCS: Record<Kind, DocSpec> = {
  ttn: { title: 'Товарно-транспортная накладная', sections: TTN, signs: ['Груз сдал (грузоотправитель)', 'Груз принял к перевозке (водитель)', 'Груз получил (грузополучатель)'] },
  waybill: { title: 'Путевой лист грузового автомобиля', sections: WAYBILL, signs: ['Выпуск на линию разрешил (механик)', 'Медосмотр (медработник)', 'Водитель'] },
};

export default function TripForm({ kind }: { kind: Kind }) {
  const id = Number(useParams().id);
  const { cityName, toast } = useApp();
  const doc = DOCS[kind];
  const { data: trip, loading } = useLoad(() => api<Trip>(`/trips/${id}`), [id]);
  const { data: saved, loading: loadingSaved } = useLoad(() => api<{ data: Record<string, string> }>(`/trips/${id}/docs/${kind}`), [id, kind]);
  // что Ovi подставляет из рейса; номер и дата документа — номер рейса и сегодняшний день
  const filled = useMemo(() => {
    const out: Record<string, string> = { no: String(id), date: date(new Date().toISOString()) };
    if (trip) for (const s of doc.sections) for (const f of s.fields) out[f.key] = f.fill?.({ trip, city: cityName }) || '';
    return out;
  }, [trip, doc, id, cityName]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (saved) { setEdits(saved.data || {}); setDirty(false); } }, [saved]);

  if (loading || loadingSaved) return <Loading />;
  if (!trip) return <div className="card"><Empty title={t('Рейс не найден')} /></div>;

  const value = (key: string) => edits[key] ?? filled[key] ?? '';
  const change = (key: string, v: string) => {
    setDirty(true);
    setEdits((e) => {
      const next = { ...e };
      // совпадает с данными рейса — правку не храним, бланк и дальше берёт поле из рейса
      if (v === (filled[key] ?? '')) delete next[key]; else next[key] = v;
      return next;
    });
  };
  const save = async (data = edits) => {
    setBusy(true);
    try {
      await api(`/trips/${id}/docs/${kind}`, 'PUT', { data });
      setDirty(false);
      return true;
    } catch (e: any) {
      toast(e.message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const input = (key: string, label: string) => (
    <>
      <input className="doc-in no-print" value={value(key)} maxLength={500} onChange={(e) => change(key, e.target.value)} placeholder="________________" aria-label={label} />
      <span className="print-only">{value(key) || '________________'}</span>
    </>
  );

  return (
    <div className="stack">
      <div className="row between wrap no-print">
        <Link to={`/trip/${trip.id}`} className="link back"><ArrowLeft size={16} /> {t('К рейсу')}</Link>
        <div className="row wrap">
          {Object.keys(edits).length > 0 && (
            <button className="btn soft" disabled={busy} onClick={async () => { if (await save({})) { setEdits({}); toast(t('Бланк заполнен из рейса заново')); } }}>
              <RotateCcw size={16} /> {t('Заполнить из рейса')}
            </button>
          )}
          <button className="btn soft" disabled={busy || !dirty} onClick={async () => { if (await save()) toast(t('Сохранено')); }}><Save size={16} /> {t('Сохранить')}</button>
          <button className="btn primary" disabled={busy} onClick={async () => { if (!dirty || (await save())) window.print(); }}><Printer size={16} /> {t('Печать или PDF')}</button>
        </div>
      </div>
      <p className="muted small no-print">{t('Ovi заполнил бланк из данных рейса. Любое поле можно исправить или дописать — правки увидят только сотрудники вашей компании.')}</p>
      <article className="doc">
        <header>
          <h1>{t(doc.title)} № {input('no', t('Номер'))}</h1>
          <span>{t('от')} {input('date', t('Дата'))}</span>
        </header>
        {doc.sections.map((s) => (
          <table key={s.title} className="doc-table">
            <tbody>
              <tr><th colSpan={2} className="doc-sec">{t(s.title)}</th></tr>
              {s.fields.map((f) => <tr key={f.key}><th>{t(f.label)}</th><td>{input(f.key, `${t(s.title)}: ${t(f.label)}`)}</td></tr>)}
            </tbody>
          </table>
        ))}
        <table className="doc-sign three"><tbody><tr>
          {doc.signs.map((s) => <td key={s}><b>{t(s)}</b><div className="sign-line" /><span>{t('подпись, фамилия, печать при наличии')}</span></td>)}
        </tr></tbody></table>
        <footer>{t('Сформировано на платформе Ovi. Рейс №{n}.', { n: trip.id })}</footer>
      </article>
    </div>
  );
}
