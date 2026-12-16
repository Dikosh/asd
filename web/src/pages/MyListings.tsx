// «Мои грузы» и «Мои машины»: списки по статусам и размещение в 4 шага.
import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Archive, ArrowLeft, ArrowRight, Check, Copy, History, Package, Pencil, Plus, Route as RouteIcon, RotateCcw, Trash2, Truck, Undo2, Users, Zap } from 'lucide-react';
import { api, BODY_L, bodyGroups, CARGO_L, cargoGroups, CUR, FLAG_L, fmtDates, fmtDay, fmtWhen, Listing, LOADING_L, money, num, opts, PAY_L, t, todayStr, Trip, useApp, useLoad } from '../core';
import { Chips, CitySelect, Empty, Field, Loading, LoadError, SearchSelect, Select, Tabs } from '../ui';
import { ListingCard, MenuButton, MenuItem, RouteTitle } from '../listing';
import { AiFill, AiListing, AiNote } from '../ai';
import { uiOf } from '../sidemenu';

type Kind = 'cargo' | 'truck';

export default function MyListings() {
  const k = useParams().kind;
  const kind = (k === 'truck' || k === 'relocation' ? k : 'cargo') as Kind | 'relocation';
  // заявки на перегон размещаются своей короткой формой в разделе «Перегон»
  const newUrl = kind === 'relocation' ? '/relocation/new' : `/my/${kind}/new`;
  const editUrl = (id: number) => (kind === 'relocation' ? `/relocation/${id}/edit` : `/my/${kind}/${id}/edit`);
  const { act, me, meta, reloadMe } = useApp();
  const nav = useNavigate();
  const [status, setStatus] = useState('active');
  const { data, loading, error, reload } = useLoad(() => api<Listing[]>(`/listings/mine?kind=${kind}`), [kind]);
  const by = (s: string) => (data || []).filter((l) => l.status === s);
  const setSt = async (l: Listing, s: string, ok: string) => (await act(() => api(`/listings/${l.id}/status`, 'POST', { status: s }), ok)) && reload();
  const pro = !!me?.company.pro;
  const boost = async (l: Listing) => {
    const ask = pro
      ? t('Поднять объявление в топ на 24 часа? Это входит в тариф Pro.')
      : t('Поднять объявление в топ на 24 часа за {n} ₸ с баланса компании? Деньги списываются сразу и не возвращаются, если закрыть объявление раньше.', { n: meta.boostPrice });
    if (!confirm(ask)) return;
    if (await act(() => api(`/listings/${l.id}/boost`, 'POST'), t('Объявление поднято в топ'))) {
      reload();
      reloadMe();
    }
  };
  const close = (l: Listing) => {
    if (!confirm(l.tripId || l.hadTrip
      ? t('Закрыть объявление? Оно пропадёт из поиска, отклики без ответа будут отклонены, а идущие рейсы продолжатся.')
      : t('Закрыть объявление? Оно пропадёт из поиска, а отклики без ответа будут отклонены. Вернуть его можно на вкладке «Закрытые».'))) return;
    setSt(l, 'closed', t('Объявление закрыто'));
  };
  const repeat = (l: Listing) => nav(`${newUrl}?copy=${l.id}`);
  // на виду — «Отклики» и «Изменить» (или рейс, если менять уже нельзя), остальное — в меню «⋯»
  const myActions = (l: Listing) => {
    const canEdit = !l.tripId || (l.kind !== 'truck' && l.trucks > 1);
    const tripLink = l.tripId ? (l.booked > 1 ? '/cabinet/trips' : `/trip/${l.tripId}`) : null;
    const tripLabel = l.booked > 1 ? t('Рейсы: {n}', { n: l.booked }) : t('Открыть рейс');
    if (l.status === 'active') {
      const more: MenuItem[] = [
        ...(tripLink && canEdit ? [{ label: tripLabel, icon: <RouteIcon size={16} />, onClick: () => nav(tripLink) }] : []),
        ...(!l.tripId && !l.boosted ? [{ label: `${t('В топ')} · ${pro ? 'Pro' : `${num(meta.boostPrice)} ₸`}`, icon: <Zap size={16} />, onClick: () => boost(l) }] : []),
        { label: t('Разместить снова'), icon: <Copy size={16} />, onClick: () => repeat(l) },
        { label: t('Закрыть'), icon: <Check size={16} />, onClick: () => close(l) },
      ];
      return (
        <div className="my-actions">
          {l.boostedUntil && <span className="muted small"><Zap size={13} /> {t('В топе до {d}', { d: fmtWhen(l.boostedUntil) })}</span>}
          <Link to={`/listing/${l.id}`} className="btn soft"><Users size={16} /> {t('Отклики')}{l.responsesCount > 0 && <span className="badge inline">{l.responsesCount}</span>}</Link>
          {/* у груза на несколько машин рейсов несколько — ведём в список, где видны все */}
          {canEdit ? <Link to={editUrl(l.id)} className="btn soft"><Pencil size={16} /> {t('Изменить')}</Link>
            : tripLink && <Link to={tripLink} className="btn primary">{tripLabel}</Link>}
          <MenuButton label={t('Ещё')} items={more} />
        </div>
      );
    }
    return (
      <div className="my-actions">
        {l.status === 'closed' && (
          <>
            {/* сервер не вернёт в активные объявление с истёкшим сроком — для него остаётся «Разместить снова» */}
            {l.dateTo >= todayStr() && !l.hadTrip && (
              <button type="button" className="btn soft" onClick={() => setSt(l, 'active', t('Объявление снова активно'))}><Undo2 size={16} /> {t('Вернуть в активные')}</button>
            )}
            <button type="button" className="btn soft" onClick={() => repeat(l)}><RotateCcw size={16} /> {t('Разместить снова')}</button>
            <MenuButton label={t('Ещё')} items={[{ label: t('В архив'), icon: <Archive size={16} />, onClick: () => setSt(l, 'archived', t('Перенесено в архив')) }]} />
          </>
        )}
        {l.status === 'archived' && <button type="button" className="btn soft" onClick={() => repeat(l)}><RotateCcw size={16} /> {t('Разместить снова')}</button>}
        {l.status === 'removed' && <span className="status declined">{t('Снято модератором')}</span>}
      </div>
    );
  };

  return (
    <div className="stack">
      <div className="page-head">
        <Tabs
          items={[{ value: 'cargo', label: t('Мои грузы') }, { value: 'truck', label: t('Мои машины') }, { value: 'relocation', label: t('Мои перегоны') }]}
          value={kind}
          onChange={(v) => nav(`/my/${v}`)}
        />
        <Link to={newUrl} className="btn primary"><Plus size={17} /> {kind === 'cargo' ? t('Разместить груз') : kind === 'truck' ? t('Разместить транспорт') : t('Заказать перегон')}</Link>
      </div>
      <Tabs
        items={[
          { value: 'active', label: t('Активные'), count: by('active').length },
          { value: 'closed', label: t('Закрытые'), count: by('closed').length },
          { value: 'archived', label: t('Архив'), count: by('archived').length + by('removed').length },
        ]}
        value={status}
        onChange={setStatus}
      />
      {loading ? <Loading /> : error && !data ? <LoadError error={error} onRetry={reload} /> : (
        <div className="list">
          {(status === 'archived' ? [...by('removed'), ...by('archived')] : by(status)).map((l) => (
            <ListingCard
              key={l.id}
              l={l}
              onChange={reload}
              hideKind
              footer={myActions(l)}
            />
          ))}
          {(status === 'archived' ? by('archived').length + by('removed').length : by(status).length) === 0 && (
            <div className="card">
              <Empty
                icon={kind === 'cargo' ? <Package size={26} /> : <Truck size={26} />}
                title={status === 'active' ? (kind === 'cargo' ? t('У вас нет активных грузов') : kind === 'truck' ? t('У вас нет активного транспорта') : t('У вас нет активных заявок на перегон')) : t('Здесь пока пусто')}
                text={status === 'active' ? (kind === 'relocation' ? t('Нужно перегнать машину или технику своим ходом? Оформите заявку — перегонщики рядом получат уведомление.') : t('Разместите объявление — это занимает четыре коротких шага.')) : status === 'closed' ? t('Сюда попадают выполненные, истёкшие и закрытые вами объявления. Их можно разместить снова.') : t('Архив хранит историю закрытых объявлений.')}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- размещение: 4 шага ----------
interface Form {
  points: (string | null)[]; brand: string; bodyType: string | null; cargoType: string | null; weight: string; volume: string; loading: string[];
  adrClass: string; flags: string[];
  dateFrom: string; dateTo: string; payTerms: string[]; withRate: boolean; rate: string; currency: string; description: string;
  trucks: string; loadAddress: string; unloadAddress: string; loadTime: string;
  loadContact: string; loadPhone: string; unloadContact: string; unloadPhone: string;
}
const empty = (): Form => ({
  points: [null, null], brand: '', bodyType: null, cargoType: null, weight: '', volume: '', loading: [], adrClass: '', flags: [],
  dateFrom: todayStr(), dateTo: todayStr(7), payTerms: [], withRate: true, rate: '', currency: 'KZT', description: '',
  trucks: '1', loadAddress: '', unloadAddress: '', loadTime: '',
  loadContact: '', loadPhone: '', unloadContact: '', unloadPhone: '',
});
const fromListing = (l: Listing, keepDates: boolean): Form => ({
  points: l.points, brand: l.brand, bodyType: l.bodyType, cargoType: l.cargoType, weight: l.weight?.toString() || '', volume: l.volume?.toString() || '',
  loading: l.loading, adrClass: l.adrClass ? String(l.adrClass) : '', flags: l.flags || [],
  dateFrom: keepDates ? l.dateFrom : todayStr(), dateTo: keepDates ? l.dateTo : todayStr(7), payTerms: l.payTerms,
  withRate: l.rate != null, rate: l.rate?.toString() || '', currency: l.currency, description: l.description,
  trucks: String(l.trucks || 1), loadAddress: l.loadAddress || '', unloadAddress: l.unloadAddress || '', loadTime: l.loadTime || '',
  loadContact: l.loadContact || '', loadPhone: l.loadPhone || '', unloadContact: l.unloadContact || '', unloadPhone: l.unloadPhone || '',
});
/** Объявление «ищу машину» под рейс, который логист уже взял: груз, маршрут и адреса — из рейса, ставку он ставит свою. */
const fromTrip = (tr: Trip): Form => {
  const today = todayStr();
  const dateFrom = tr.dateFrom && tr.dateFrom > today ? tr.dateFrom : today;
  return {
    points: tr.points, brand: '', bodyType: tr.bodyType, cargoType: tr.cargoType, weight: tr.weight?.toString() || '', volume: tr.volume?.toString() || '',
    loading: tr.loading || [], adrClass: tr.adrClass ? String(tr.adrClass) : '', flags: tr.flags || [],
    dateFrom, dateTo: tr.dateTo && tr.dateTo >= dateFrom ? tr.dateTo : dateFrom, payTerms: [],
    withRate: true, rate: '', currency: tr.currency || 'KZT', description: tr.description || '',
    trucks: '1', loadAddress: tr.loadAddress || '', unloadAddress: tr.unloadAddress || '', loadTime: tr.loadTime || '',
    loadContact: tr.contacts?.load.name || '', loadPhone: tr.contacts?.load.phone || '', unloadContact: tr.contacts?.unload.name || '', unloadPhone: tr.contacts?.unload.phone || '',
  };
};

// Пределы — те же, что проверяет сервер (server/routes/listings.js).
// Скрыто по отзыву тестеров (08.12.2026): на старте форма без лишнего. Блок всё равно виден, если в объявлении
// уже есть такие данные (старое объявление, заполнил помощник), — чтобы ничего не сохранялось незаметно. Вернуть — true.
const SHOW_EXTRA_DOCS = false; // «Опасный груз и международные документы»
const SHOW_ADDRESSES = false; // «Адреса, время и контакты» — адреса пока уточняют в переписке или по звонку

const MAX_WEIGHT = 500;
const MAX_VOLUME = 1000;
const MAX_RATE = 1e9;
const MAX_DAYS = 180;
// классический вид: вес и объём — выбором из списка, как на fa-fa
const FA_W = [0.1, 0.5, ...Array.from({ length: 25 }, (_, i) => i + 1)];
const FA_V = [1, 3, 5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 82, 86, 90, 92, 100, 110, 120, 130, 140];
/** Число из поля ввода: пусто — null, «1,5» — 1.5, не число — NaN. */
const toNum = (s: string) => {
  const x = s.replace(/\s+/g, '').replace(',', '.');
  return x === '' ? null : /^\d+(\.\d+)?$/.test(x) ? Number(x) : NaN;
};
const dmy = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

type FieldKey = 'brand' | 'bodyType' | 'weight' | 'volume' | 'dateFrom' | 'dateTo' | 'rate' | 'trucks' | 'adrClass';
const MAX_TRUCKS = 50;
/** Ошибки по полям: показываются под полем на том шаге, где оно вводится. */
function validate(f: Form, kind: Kind, isNew: boolean) {
  const e: Partial<Record<FieldKey, string>> = {};
  const points = f.points.map((p, i) => (!p ? t('Выберите город из списка') : i > 0 && p === f.points[i - 1] ? t('Этот пункт совпадает с предыдущим') : ''));
  if (kind === 'truck' && !f.brand.trim()) e.brand = t('Укажите марку транспорта');
  if (kind === 'truck' && !f.bodyType) e.bodyType = t('Выберите тип кузова');
  const w = toNum(f.weight);
  if (w === null) e.weight = kind === 'cargo' ? t('Укажите вес груза в тоннах') : t('Укажите грузоподъёмность в тоннах');
  else if (isNaN(w)) e.weight = t('Введите число, например 20 или 1,5');
  else if (w <= 0) e.weight = t('Вес должен быть больше нуля');
  else if (w > MAX_WEIGHT) e.weight = t('Вес указывается в тоннах — не больше {n} т', { n: MAX_WEIGHT });
  const v = toNum(f.volume);
  if (v !== null) {
    if (isNaN(v)) e.volume = t('Введите число, например 20 или 1,5');
    else if (v <= 0) e.volume = t('Объём должен быть больше нуля');
    else if (v > MAX_VOLUME) e.volume = t('Объём — не больше {n} м³', { n: MAX_VOLUME });
  }
  // при типе груза «опасный» блок с классом ADR показывается всегда (сервер без класса не примет)
  if (kind === 'cargo' && f.cargoType === 'adr' && !f.adrClass) e.adrClass = t('Для опасного груза укажите класс ADR');
  if (kind === 'cargo') {
    const n = toNum(f.trucks);
    if (n === null || isNaN(n) || !Number.isInteger(n) || n < 1) e.trucks = t('Укажите число машин, например 1 или 3');
    else if (n > MAX_TRUCKS) e.trucks = t('Не больше {n} машин в одном объявлении', { n: MAX_TRUCKS });
  }
  const today = todayStr();
  const last = todayStr(MAX_DAYS);
  if (!f.dateFrom) e.dateFrom = t('Укажите дату начала');
  else if (isNew && f.dateFrom < today) e.dateFrom = t('Эта дата уже прошла');
  else if (f.dateFrom > last) e.dateFrom = t('Период размещения — не дальше полугода, до {d}', { d: dmy(last) });
  if (!f.dateTo) e.dateTo = t('Укажите дату окончания');
  else if (f.dateTo < today) e.dateTo = t('Эта дата уже прошла');
  else if (f.dateFrom && f.dateTo < f.dateFrom) e.dateTo = t('Дата окончания раньше даты начала');
  else if (f.dateTo > last) e.dateTo = t('Период размещения — не дальше полугода, до {d}', { d: dmy(last) });
  if (f.withRate) {
    const r = f.rate.replace(/\s+/g, '');
    if (!r) e.rate = t('Введите сумму ставки или выберите «Без ставки»');
    else if (!/^\d+$/.test(r)) e.rate = t('Сумма — целое число без копеек, например 350000');
    else if (Number(r) <= 0) e.rate = t('Введите сумму ставки или выберите «Без ставки»');
    else if (Number(r) > MAX_RATE) e.rate = t('Слишком большая сумма');
  }
  return { points, ...e };
}

// На каком шаге вводится поле, которое отклонил сервер.
const FIELD_STEP: Record<string, number> = {
  points: 0, loadAddress: 0, unloadAddress: 0, loadTime: 0, brand: 1, bodyType: 1, cargoType: 1, weight: 1, volume: 1, loading: 1, adrClass: 1, flags: 1, trucks: 1,
  dateFrom: 2, dateTo: 2, payTerms: 2, rate: 2, currency: 2, description: 3,
};
function stepOfError(e: { field?: string; message?: string; raw?: string }) {
  if (e.field && e.field in FIELD_STEP) return FIELD_STEP[e.field];
  const m = (e.raw || e.message || '').toLowerCase();
  if (/маршрут|пункт|город|points/.test(m)) return 0;
  if (/вес|объ[её]м|кузов|марк|weight|volume|brand|bodytype|cargotype|loading|adr|flags/.test(m)) return 1;
  if (/дат|период|срок|ставк|сумм|валют|оплат|date|rate|currency|payterms/.test(m)) return 2;
  if (/описани|description/.test(m)) return 3;
  return -1;
}

// Черновик хранится на устройстве, отдельно для груза и транспорта, и стирается после размещения.
const DRAFT_DAYS = 30;
function loadDraft(key: string): Record<string, unknown> | null {
  try {
    const d = JSON.parse(localStorage.getItem(key) || 'null');
    return d && typeof d.f === 'object' && d.f && Date.now() - Number(d.at) < DRAFT_DAYS * 86400_000 ? d.f : null;
  } catch {
    return null; // хранилище недоступно или запись испорчена — начинаем с чистой формы
  }
}
function saveDraft(key: string, f: Form | null) {
  try {
    if (f) localStorage.setItem(key, JSON.stringify({ f, at: Date.now() }));
    else localStorage.removeItem(key);
  } catch {
    /* хранилище недоступно — форма работает без черновика */
  }
}

/** Поле формы: отметка обязательного или необязательного, ошибка под полем вместо подсказки. */
function F({ label, req, opt, error, errId, hint, children }: { label: string; req?: boolean; opt?: boolean; error?: string; errId?: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">
        {label}
        {req && <span className="req" aria-hidden="true"> *</span>}
        {opt && <span className="opt"> · {t('необязательно')}</span>}
      </span>
      {children}
      {error ? <span className="field-error" id={errId}>{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function ListingForm() {
  const params = useParams();
  const kind = (params.kind === 'truck' ? 'truck' : 'cargo') as Kind;
  const editId = params.id ? Number(params.id) : null;
  const loc = useLocation();
  const query = new URLSearchParams(loc.search);
  const copyId = editId ? null : query.get('copy');
  // машину ищут под рейс, который уже взят у заказчика (кнопка «Найти машину на Ovi» в рейсе)
  const tripId = !editId && kind === 'cargo' ? Number(query.get('trip')) || null : null;
  // «Отправить посылку» из бокового меню: груз с типом «Посылки и почта» и малым весом — остаются маршрут, дата и цена
  const parcel = !editId && !copyId && !tripId && kind === 'cargo' && query.get('parcel') === '1';
  const { meta, toast, cityName, city, me } = useApp();
  const nav = useNavigate();
  const [base, setBase] = useState<Form | null>(null); // с чего форма началась; null — ещё загружается
  const [f, setF] = useState<Form>(empty);
  const [restored, setRestored] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState<Record<number, boolean>>({});
  const [touched, setTouched] = useState<Partial<Record<FieldKey, boolean>>>({});
  const [serverErr, setServerErr] = useState<{ step: number; text: string; duplicate?: boolean } | null>(null);
  const [extraOpen, setExtraOpen] = useState<boolean | null>(null);
  const [aiRes, setAiRes] = useState<AiListing | null>(null); // итог разбора помощником: что проверить
  const [aiUsed, setAiUsed] = useState(false); // поля заполнял помощник — у объявления будет пометка
  const formRef = useRef<HTMLFormElement>(null);
  const gone = useRef(false); // форму покидают — черновик больше не пишем
  // скрытый блок формы, раз показавшись (есть данные, опасный груз), остаётся до закрытия формы — иначе он пропадёт,
  // если стереть последнее поле, и вернуться в него будет нельзя
  const shownBlocks = useRef({ addr: false, extra: false });
  const vehicles = useLoad(() => (kind === 'truck' ? api<any[]>('/vehicles') : Promise.resolve([])), [kind]);
  // «Последние маршруты»: 2–3 маршрута из своих прошлых объявлений — подставляются одним нажатием
  const fresh = !editId && !copyId && !tripId;
  const mine = useLoad(() => (fresh ? api<Listing[]>(`/listings/mine?kind=${kind}`).catch(() => [] as Listing[]) : Promise.resolve([] as Listing[])), [kind, fresh]);
  const lastRoutes = (() => {
    const seen = new Set<string>();
    const out: string[][] = [];
    for (const l of mine.data || []) {
      const key = l.points.join('>');
      if (seen.has(key) || !l.points.every((p) => city(p))) continue;
      seen.add(key);
      out.push(l.points);
      if (out.length === 3) break;
    }
    return out;
  })();
  const set = (patch: Partial<Form>) => {
    setF((x) => ({ ...x, ...patch }));
    setServerErr(null);
  };
  /** Поля от помощника ИИ — в форму; пустое не трогаем, человек проверит всё по шагам. */
  const applyAi = (r: AiListing) => {
    const x = r.fields;
    const p: Partial<Form> = {};
    if (x.from || x.to) p.points = [x.from, ...x.via, x.to].filter((v, i, a) => i === 0 || i === a.length - 1 || (v && v !== a[i - 1]));
    if (x.dateFrom) Object.assign(p, { dateFrom: x.dateFrom, dateTo: x.dateTo || x.dateFrom });
    if (x.bodyType) p.bodyType = x.bodyType;
    if (x.cargoType && kind === 'cargo') p.cargoType = x.cargoType;
    if (x.weight) p.weight = String(x.weight);
    if (x.volume) p.volume = String(x.volume);
    if (x.trucks && kind === 'cargo') p.trucks = String(x.trucks);
    if (x.rate) Object.assign(p, { withRate: true, rate: String(x.rate) });
    if (x.currency) p.currency = x.currency;
    if (x.payTerms.length) p.payTerms = x.payTerms;
    if (x.loading.length) p.loading = x.loading;
    if (x.adrClass) p.adrClass = String(x.adrClass);
    if (x.brand && kind === 'truck') p.brand = x.brand;
    if (kind === 'cargo') {
      if (x.loadAddress) p.loadAddress = x.loadAddress;
      if (x.unloadAddress) p.unloadAddress = x.unloadAddress;
      if (x.loadTime) p.loadTime = x.loadTime;
    }
    if (x.note) p.description = f.description.trim() ? `${f.description.trim()}\n${x.note}` : x.note;
    set(p);
    setAiRes(r);
    setAiUsed(true);
    setTried({});
  };
  const draftKey = `jolda.draft.${kind}${editId ? `.edit${editId}` : tripId ? `.trip${tripId}` : copyId ? `.copy${copyId}` : parcel ? '.parcel' : ''}`;
  const listUrl = tripId ? `/trip/${tripId}` : `/my/${kind}`;

  /** Черновик из хранилища приводим к виду формы: чужие и устаревшие значения отбрасываем. */
  const fromDraft = (d: Record<string, any>, b: Form): Form => {
    const str = (v: unknown, fb: string) => (typeof v === 'string' ? v : fb);
    const arr = (v: unknown, allowed: string[]) => (Array.isArray(v) ? v.filter((x) => allowed.includes(x)) : []);
    const one = (v: unknown, allowed: string[]) => (typeof v === 'string' && allowed.includes(v) ? v : null);
    const date = (v: unknown, fb: string) => (typeof v === 'string' && (v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : fb);
    let points: (string | null)[] = Array.isArray(d.points) ? d.points.slice(0, 8).map((p: unknown) => (typeof p === 'string' && city(p) ? p : null)) : b.points;
    if (points.length < 2) points = b.points;
    let dateFrom = date(d.dateFrom, b.dateFrom);
    let dateTo = date(d.dateTo, b.dateTo);
    if (!editId) {
      // черновик мог пролежать несколько дней: прошедшие даты сдвигаем на сегодня
      const today = todayStr();
      if (dateFrom && dateFrom < today) dateFrom = today;
      if (dateTo && dateTo < dateFrom) dateTo = dateFrom > todayStr(7) ? dateFrom : todayStr(7);
    }
    return {
      points, brand: str(d.brand, b.brand).slice(0, 60), bodyType: one(d.bodyType, meta.body), cargoType: one(d.cargoType, meta.cargo),
      weight: str(d.weight, b.weight), volume: str(d.volume, b.volume), loading: arr(d.loading, meta.loading),
      adrClass: /^[1-9]$/.test(str(d.adrClass, '')) ? d.adrClass : '', flags: arr(d.flags, meta.flags),
      dateFrom, dateTo, payTerms: arr(d.payTerms, meta.pay), withRate: typeof d.withRate === 'boolean' ? d.withRate : b.withRate,
      rate: str(d.rate, b.rate), currency: one(d.currency, meta.currencies) || b.currency, description: str(d.description, b.description).slice(0, 2000),
      trucks: str(d.trucks, b.trucks).slice(0, 3), loadAddress: str(d.loadAddress, b.loadAddress).slice(0, 200), unloadAddress: str(d.unloadAddress, b.unloadAddress).slice(0, 200),
      loadTime: str(d.loadTime, b.loadTime).slice(0, 40),
      loadContact: str(d.loadContact, b.loadContact).slice(0, 60), loadPhone: str(d.loadPhone, b.loadPhone).slice(0, 20),
      unloadContact: str(d.unloadContact, b.unloadContact).slice(0, 60), unloadPhone: str(d.unloadPhone, b.unloadPhone).slice(0, 20),
    };
  };

  useEffect(() => {
    let off = false;
    gone.current = false;
    setBase(null);
    const init = (b: Form) => {
      if (off) return;
      const d = loadDraft(draftKey);
      const start = d ? fromDraft(d, b) : b;
      setBase(b);
      setF(start);
      setRestored(!!d && JSON.stringify(start) !== JSON.stringify(b));
      setTried({});
      setTouched({});
      setServerErr(null);
      setExtraOpen(null);
    };
    const src = editId || copyId;
    if (tripId) api<Trip>(`/trips/${tripId}`).then((tr) => init(fromTrip(tr))).catch(() => !off && nav('/cabinet/trips', { replace: true }));
    else if (!src) init(parcel ? { ...empty(), cargoType: 'parcels', weight: '0.1', description: t('Конверт (посылка)') } : empty());
    else api<Listing>(`/listings/${src}`).then((l) => {
      // чужое объявление редактировать нельзя — не показываем форму, которую потом не сохранить
      if (editId && l.company.id !== me?.company.id) {
        toast(t('Это не ваше объявление'), 'error');
        return !off && nav(listUrl, { replace: true });
      }
      init(fromListing(l, !!editId));
    }).catch(() => !off && nav(listUrl, { replace: true }));
    return () => {
      off = true;
    };
  }, [draftKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = !!base && JSON.stringify(f) !== JSON.stringify(base);
  useEffect(() => {
    if (base && !gone.current) saveDraft(draftKey, dirty ? f : null);
  }, [f, base]); // eslint-disable-line react-hooks/exhaustive-deps

  const pts = f.points.filter(Boolean) as string[];
  // классический вид (как fa-fa): все поля на одной странице, без шагов; пустая ставка — «Договорная»
  const one = uiOf(me?.user.settings) === 'classic';
  const errs = validate(one && !f.rate.trim() ? { ...f, withRate: false } : f, kind, !editId);
  const stepBad = [
    errs.points.some(Boolean),
    !!(errs.brand || errs.bodyType || errs.weight || errs.volume || errs.trucks || errs.adrClass),
    !!(errs.dateFrom || errs.dateTo || errs.rate),
    false,
  ];
  const km = pts.length === f.points.length && pts.length > 1
    ? Math.round(pts.slice(1).reduce((s, p, i) => s + dist(city(pts[i])!, city(p)!), 0) * 1.22)
    : 0;

  // ---- шаги: каждый — запись в истории браузера, «Назад» возвращает на предыдущий ----
  const depth: number = (loc.state as { jf?: number } | null)?.jf ?? 0; // сколько предыдущих шагов лежит в истории прямо за этим
  const urlStep = Math.min(3, Math.max(0, (Number(query.get('step')) || 1) - 1));
  const firstBad = stepBad.findIndex(Boolean);
  // дальше первого шага с ошибкой не пускаем: например, после перезагрузки без черновика или перехода «Вперёд»
  const step = one ? 0 : firstBad >= 0 ? Math.min(urlStep, firstBad) : urlStep;
  const vis = (i: number) => one || step === i;
  const stepUrl = (i: number) => {
    const q = new URLSearchParams(loc.search);
    if (i > 0) q.set('step', String(i + 1));
    else q.delete('step');
    const s = q.toString();
    return loc.pathname + (s ? `?${s}` : '');
  };
  const go = (i: number) => {
    if (i === urlStep) return;
    if (i === urlStep + 1) nav(stepUrl(i), { state: { jf: depth + 1 } });
    else if (i < urlStep && depth >= urlStep - i) nav(i - urlStep);
    else nav(stepUrl(i), { replace: true, state: { jf: 0 } });
  };
  useEffect(() => {
    if (one || !base || step === urlStep) return;
    setTried((x) => ({ ...x, [step]: true }));
    nav(stepUrl(step), { replace: true, state: { jf: 0 } });
  }, [base, step, urlStep]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (base) window.scrollTo(0, 0);
  }, [step, !base]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Уйти из формы к списку так, чтобы «Назад» в браузере не возвращал на её шаги. */
  const leave = () => {
    gone.current = true;
    if (depth > 0) {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        window.removeEventListener('popstate', finish);
        nav(listUrl, { replace: true });
      };
      window.addEventListener('popstate', finish);
      setTimeout(finish, 400); // на случай, если браузер не сообщит о переходе
      nav(-depth);
    } else nav(listUrl, { replace: true });
  };
  const cancel = () => {
    if (dirty && !confirm(t('Закрыть форму? Всё, что вы ввели, будет удалено.'))) return;
    saveDraft(draftKey, null);
    leave();
  };
  const startOver = () => {
    if (!base || !confirm(t('Очистить форму? Всё, что вы ввели, будет удалено.'))) return;
    setF(base);
    setRestored(false);
    setAiRes(null);
    setAiUsed(false);
    setTried({});
    setTouched({});
    setServerErr(null);
    saveDraft(draftKey, null);
    go(0);
  };

  // ставка намного ниже обычной для такого рейса (часто — пропущен ноль): переспросить, прежде чем размещать
  const rateLooksOk = async (body: { rate: number | null; currency: string; points: string[]; bodyType: unknown; weight: unknown }) => {
    if (body.rate == null || body.currency !== 'KZT' || body.points.length < 2) return true;
    let r: any;
    try {
      r = await api(`/tools/route?${new URLSearchParams({ points: body.points.join(','), kind, body: String(body.bodyType || ''), weight: body.weight == null ? '' : String(body.weight) })}`);
    } catch {
      return true; // нет связи или предел запросов — размещению не мешаем
    }
    const km = Number(r?.km) || 0;
    if (km <= 0) return true;
    const low = Number(r?.cost?.low) || 0;
    if (low > 0 ? body.rate >= low / 2 : body.rate / km >= 50) return true;
    const perKm = Math.round(body.rate / km);
    const vars = { r: num(body.rate), p: num(perKm), low: num(Math.round(low)), km: num(Math.round(km)) };
    // меньше 1 ₸ за километр: «это 0 ₸ за километр» звучало бы как ошибка самого сайта
    return confirm(perKm < 1
      ? t('Ставка {r} ₸ за {km} км — это меньше 1 ₸ за километр. Проверьте сумму: возможно, пропущены нули.', vars)
      : low > 0
      ? t('Ставка {r} ₸ — это {p} ₸ за километр, намного ниже обычной для такого рейса (от {low} ₸). Проверьте сумму: возможно, пропущен ноль.', vars)
      : t('Ставка {r} ₸ — это всего {p} ₸ за километр. Проверьте сумму: возможно, пропущен ноль.', vars));
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setServerErr(null);
    const body = {
      kind, points: pts, brand: f.brand, bodyType: f.bodyType, cargoType: kind === 'cargo' ? f.cargoType : null, weight: toNum(f.weight), volume: toNum(f.volume),
      loading: f.loading, adrClass: f.adrClass ? Number(f.adrClass) : null, flags: f.flags, dateFrom: f.dateFrom, dateTo: f.dateTo, payTerms: f.payTerms,
      rate: f.withRate && f.rate.trim() ? Number(f.rate.replace(/\s+/g, '')) : null, currency: f.currency, description: f.description,
      trucks: kind === 'cargo' ? Number(toNum(f.trucks)) || 1 : 1,
      loadAddress: kind === 'cargo' ? f.loadAddress.trim() : '', unloadAddress: kind === 'cargo' ? f.unloadAddress.trim() : '', loadTime: kind === 'cargo' ? f.loadTime.trim() : '',
      ...(kind === 'cargo' ? { loadContact: f.loadContact.trim(), loadPhone: f.loadPhone.trim(), unloadContact: f.unloadContact.trim(), unloadPhone: f.unloadPhone.trim() } : {}),
      ...(tripId ? { parentTripId: tripId, trucks: 1 } : {}),
      ...(aiUsed && !editId ? { aiFilled: true } : {}),
    };
    if (!(await rateLooksOk(body))) {
      setBusy(false);
      return;
    }
    try {
      await (editId ? api(`/listings/${editId}`, 'PUT', body) : api('/listings', 'POST', body));
    } catch (e: any) {
      const text = t(e.message);
      const at = e.code === 'validation' ? stepOfError(e) : -1;
      setServerErr({ step: at >= 0 ? at : 3, text, duplicate: e.code === 'duplicate' });
      if (e.code !== 'duplicate') toast(text, 'error');
      if (at >= 0) {
        setTried((x) => ({ ...x, [at]: true }));
        if (one) setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
        else go(at); // возвращаем на шаг, где это поле вводится
      }
      setBusy(false);
      return;
    }
    gone.current = true;
    saveDraft(draftKey, null);
    toast(editId ? t('Изменения сохранены') : t('Объявление размещено'));
    leave();
  };

  const next = () => {
    if (!stepBad[step]) return go(step + 1);
    setTried((x) => ({ ...x, [step]: true }));
    // после отрисовки ошибок ставим курсор в первое поле с ошибкой
    setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (one) {
      if (!stepBad.some(Boolean)) return save();
      setTried({ 0: true, 1: true, 2: true, 3: true });
      setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
    } else if (step < 3) next();
    else if (!stepBad.some(Boolean)) save();
  };

  // таможенный брокер нужен только на международном маршруте (точки в разных странах)
  const intlRoute = new Set(f.points.filter(Boolean).map((p) => city(p!)?.country)).size > 1;
  useEffect(() => {
    if (!intlRoute && f.flags.includes('customs')) setF((x) => ({ ...x, flags: x.flags.filter((y) => y !== 'customs') }));
  }, [intlRoute]); // eslint-disable-line react-hooks/exhaustive-deps
  const steps = [t('Маршрут'), kind === 'cargo' ? t('Груз') : t('Машина'), t('Даты и оплата'), t('Описание')];
  if (!base) return <Loading />;

  const shown = (k: FieldKey) => (tried[step] || touched[k] ? errs[k] : undefined);
  const touch = (k: FieldKey) => () => setTouched((x) => (x[k] ? x : { ...x, [k]: true }));
  /** Свойства поля ввода: отметка об ошибке и связь с её текстом. */
  const inv = (k: FieldKey) => ({ 'aria-invalid': shown(k) ? true : undefined, 'aria-describedby': shown(k) ? `lf-${k}-err` : undefined, onBlur: touch(k) });
  const intl = pts.some((p) => city(p)?.country !== 'KZ');
  const docFlags = meta.flags.filter((x) => x !== 'customs');
  const extraCount = (f.adrClass ? 1 : 0) + f.flags.filter((x) => x !== 'customs').length;
  const extraIsOpen = extraOpen ?? (extraCount > 0 || intl || f.cargoType === 'adr');
  const hasAddr = !!(f.loadAddress || f.unloadAddress || f.loadTime || f.loadContact || f.loadPhone || f.unloadContact || f.unloadPhone);

  // части формы, общие для обоих видов
  const addrBlock = (
    <>
      {kind === 'cargo' && shownBlocks.current.addr && (
              <details className="opt-block" open={hasAddr}>
                <summary>
                  <span className="opt-title">{t('Адреса, время и контакты')}</span>
                  <span className="opt-note">{t('необязательно — водитель увидит их в рейсе')}</span>
                </summary>
                <div className="opt-body">
                  <F label={t('Адрес погрузки')} opt>
                    <input value={f.loadAddress} onChange={(e) => set({ loadAddress: e.target.value })} maxLength={200} placeholder={t('Улица, дом, склад или ориентир')} />
                  </F>
                  <F label={t('Адрес выгрузки')} opt>
                    <input value={f.unloadAddress} onChange={(e) => set({ unloadAddress: e.target.value })} maxLength={200} placeholder={t('Улица, дом, склад или ориентир')} />
                  </F>
                  <F label={t('Время погрузки')} opt>
                    <input value={f.loadTime} onChange={(e) => set({ loadTime: e.target.value })} maxLength={40} placeholder={t('Например: 9:00–13:00')} />
                  </F>
                  {/* кто встретит машину: водитель звонит ему из рейса; в карточке объявления этих номеров нет */}
                  <div className="grid2">
                    <F label={t('Контакт на погрузке')} opt>
                      <input value={f.loadContact} onChange={(e) => set({ loadContact: e.target.value })} maxLength={60} placeholder={t('Имя')} autoComplete="off" />
                    </F>
                    <F label={t('Телефон на погрузке')} opt>
                      <input type="tel" inputMode="tel" value={f.loadPhone} onChange={(e) => set({ loadPhone: e.target.value })} maxLength={20} placeholder="+7 7__ ___ __ __" autoComplete="off" />
                    </F>
                    <F label={t('Контакт на выгрузке')} opt>
                      <input value={f.unloadContact} onChange={(e) => set({ unloadContact: e.target.value })} maxLength={60} placeholder={t('Имя')} autoComplete="off" />
                    </F>
                    <F label={t('Телефон на выгрузке')} opt>
                      <input type="tel" inputMode="tel" value={f.unloadPhone} onChange={(e) => set({ unloadPhone: e.target.value })} maxLength={20} placeholder="+7 7__ ___ __ __" autoComplete="off" />
                    </F>
                  </div>
                  <p className="muted small">{t('Телефоны видят только перевозчик и водитель — в рейсе, а не в объявлении.')}</p>
                </div>
              </details>
            )}
    </>
  );
  const trucksField = (
    <>
      {kind === 'cargo' && !tripId && (
              <F label={t('Сколько машин нужно')} req error={shown('trucks')} errId="lf-trucks-err">
                <input inputMode="numeric" value={f.trucks} onChange={(e) => set({ trucks: e.target.value.replace(/\D/g, '') })} maxLength={2} aria-required="true" {...inv('trucks')} />
              </F>
            )}
    </>
  );
  const loadingField = (
    <div className="field">
              <span className="field-label">{kind === 'cargo' ? t('Тип загрузки — какая нужна') : t('Тип загрузки — по устройству машины')}<span className="opt"> · {t('необязательно')}</span></span>
              <Chips options={opts(meta.loading, LOADING_L)} value={f.loading} onChange={(v) => set({ loading: v })} />
            </div>
  );
  const extraBlock = (
    <>
      {shownBlocks.current.extra && <details className="opt-block" open={extraIsOpen} onToggle={(e) => setExtraOpen(e.currentTarget.open)}>
              <summary>
                <span className="opt-title">{t('Опасный груз и международные документы')}{extraCount > 0 && <span className="badge inline">{extraCount}</span>}</span>
                <span className="opt-note">{t('необязательно — для опасных грузов и международных рейсов')}</span>
              </summary>
              <div className="opt-body">
                <Field label={kind === 'cargo' ? t('Опасный груз (ADR)') : t('Допуск к опасным грузам (ADR)')}>
                  <Select value={f.adrClass} onChange={(v) => set({ adrClass: v })} placeholder={kind === 'cargo' ? t('Груз не опасный') : t('Нет допуска')}
                    options={[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ value: String(n), label: t('Класс {n}', { n }) }))} />
                  {errs.adrClass && (tried[1] || f.cargoType === 'adr') && <span className="field-error">{errs.adrClass}</span>}
                </Field>
                <div className="field">
                  <span className="field-label">{kind === 'cargo' ? t('Документы, которые нужны для рейса') : t('Документы, которые есть у перевозчика')}</span>
                  <Chips options={opts(docFlags, FLAG_L)} value={f.flags.filter((x) => x !== 'customs')} onChange={(v: string[]) => set({ flags: [...v, ...f.flags.filter((x) => x === 'customs')] })} />
                  <span className="field-hint">{t('Для международных рейсов: CMR — накладная, TIR — книжка МДП, ЕКМТ — разрешение, T1 — транзитная декларация.')}</span>
                </div>
              </div>
            </details>}
    </>
  );
  const customsField = (
    <>
      {kind === 'cargo' && meta.flags.includes('customs') && intlRoute && (
              <label className="switch customs-switch">
                <input type="checkbox" checked={f.flags.includes('customs')} onChange={(e) => set({ flags: e.target.checked ? [...f.flags, 'customs'] : f.flags.filter((x) => x !== 'customs') })} />
                <span>
                  <b>{t(FLAG_L.customs)}</b>
                  <span className="field-hint">{t('Таможенные брокеры получат уведомление и смогут откликнуться. Перевозчик тоже может взять растаможку вместе с перевозкой.')}</span>
                </span>
              </label>
            )}
    </>
  );
  // скрытый блок, раз показавшись, остаётся до закрытия формы (shownBlocks — выше, до раннего return)
  if (SHOW_ADDRESSES || hasAddr) shownBlocks.current.addr = true;
  if (SHOW_EXTRA_DOCS || extraCount > 0 || (kind === 'cargo' && f.cargoType === 'adr')) shownBlocks.current.extra = true;

  // классический вид — форма как на fa-fa: короткая, поля без подписей, «Готово» в шапке; редкое — под «Ещё условия»
  const spanDays = Math.max(0, Math.round((Date.parse(f.dateTo) - Date.parse(f.dateFrom)) / 86400_000)) || 0;
  const faDays = [...new Set([0, 1, 2, 3, 5, 7, 10, 14, 21, 30, spanDays])].sort((a, b) => a - b);
  const faStart = (() => {
    const out: string[] = [];
    for (let i = 0; i <= 30; i++) out.push(todayStr(i));
    if (f.dateFrom && !out.includes(f.dateFrom)) out.unshift(f.dateFrom);
    return out;
  })();
  const plusDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86400_000).toISOString().slice(0, 10);
  const faList = (list: number[], cur: string) => {
    const c = Number(cur.replace(',', '.'));
    return [...new Set([...list, ...(cur && Number.isFinite(c) && c > 0 ? [c] : [])])].sort((a, b) => a - b);
  };
  const err = (k: FieldKey) => shown(k) ? <span className="field-error" id={`lf-${k}-err`}>{shown(k)}</span> : null;
  const faBody = (
    <>
      {meta.ai && fresh && <AiFill kind={kind} onFill={applyAi} />}
      {f.points.map((p, i) => {
        const last = i === f.points.length - 1;
        return (
          <div className="fa-f" key={i}>
            <div className="row">
              <CitySelect value={p} error={tried[0] ? errs.points[i] : undefined} onChange={(id) => set({ points: f.points.map((x, k) => (k === i ? id : x)) })}
                placeholder={i === 0 ? t('Пункт отправки') : last ? t('Пункт доставки') : t('Промежуточный пункт')} />
              {i > 0 && !last && <button type="button" className="icon-btn" aria-label={t('Удалить пункт')} onClick={() => set({ points: f.points.filter((_, k) => k !== i) })}><Trash2 size={18} /></button>}
            </div>
          </div>
        );
      })}
      {f.points.length < 8 && (
        <button type="button" className="link fa-addpt" onClick={() => set({ points: [...f.points.slice(0, -1), null, f.points[f.points.length - 1]] })}>{t('Добавить промежуточный пункт')}</button>
      )}
      {km > 0 && <div className="muted small">{t('Расстояние по маршруту: ~{n} км', { n: num(km) })}</div>}
      <div className="fa-inner">
        <div className="fa-f">
          <div className="fa-dates">
            <Select value={f.dateFrom} label={t('Дата с')} onChange={(v) => set({ dateFrom: v, dateTo: plusDays(v, spanDays) })}
              options={faStart.map((d) => ({ value: d, label: t('с {d}', { d: fmtDay(d) }) }))} />
            <span aria-hidden="true">+</span>
            <Select value={String(spanDays)} label={t('Дата по')} onChange={(v) => set({ dateTo: plusDays(f.dateFrom, Number(v)) })}
              options={faDays.map((n) => ({ value: String(n), label: n ? t('{n} дн.', { n }) : t('только этот день') }))} />
          </div>
          {err('dateFrom') || err('dateTo')}
        </div>
        {kind === 'truck' && (
          <div className="fa-f">
            <input value={f.brand} onChange={(e) => set({ brand: e.target.value })} placeholder={t('Марка транспорта')} aria-label={t('Марка транспорта')} maxLength={60} {...inv('brand')} />
            {err('brand')}
          </div>
        )}
        {kind === 'cargo' && (
          <SearchSelect value={f.cargoType || ''} onChange={(v) => set({ cargoType: v || null })} placeholder={t('Тип груза')} groups={cargoGroups(meta.cargo)} />
        )}
        <div className="fa-f">
          <SearchSelect value={f.bodyType || ''} onChange={(v) => set({ bodyType: v || null })} placeholder={kind === 'cargo' ? t('Любой кузов') : t('Тип кузова')} groups={bodyGroups(meta.body, kind === 'cargo' ? f.cargoType : null)} />
          {err('bodyType')}
        </div>
        <div className="grid2 fa-pair">
          <div className="fa-f">
            <Select value={f.weight} label={kind === 'cargo' ? t('Вес, т') : t('Грузоподъёмность, т')} placeholder={kind === 'cargo' ? t('Вес, т') : t('Грузоподъёмность, т')} onChange={(v) => { set({ weight: v }); touch('weight')(); }}
              options={faList(FA_W, f.weight).map((n) => ({ value: String(n), label: n === 0.1 ? t('до 100 кг') : n === 0.5 ? t('до 500 кг') : t('{n} т', { n: num(n) }) }))} />
            {err('weight')}
          </div>
          <div className="fa-f">
            <Select value={f.volume} label={t('Объём, м³')} placeholder={t('Объём, м³')} onChange={(v) => set({ volume: v })}
              options={faList(FA_V, f.volume).map((n) => ({ value: String(n), label: t('{n} м³', { n: num(n) }) }))} />
            {err('volume')}
          </div>
        </div>
        <Select value={f.loading[0] || ''} label={t('Тип загрузки')} placeholder={t('Загрузка — любая')} onChange={(v) => set({ loading: v ? [v] : [] })} options={opts(meta.loading, LOADING_L)} />
        <div className="fa-f">
          <div className="fa-price">
            <input inputMode="numeric" value={f.withRate ? f.rate : ''} onChange={(e) => { const v = e.target.value.replace(/[^\d\s.,-]/g, ''); set({ rate: v, withRate: !!v.trim() }); }}
              placeholder={t('Договорная')} aria-label={t('Ставка')} maxLength={14} {...inv('rate')} />
            <Select value={f.currency} label={t('Валюта')} onChange={(v) => set({ currency: v })} options={meta.currencies.map((c) => ({ value: c, label: CUR[c] || c }))} />
            <Select value={f.payTerms[0] || ''} label={t('Условия оплаты')} placeholder={t('оплата')} onChange={(v) => set({ payTerms: v ? [v] : [] })} options={opts(meta.pay, PAY_L)} />
          </div>
          {err('rate')}
        </div>
      </div>
      <textarea rows={2} value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={2000} aria-label={t('Примечание')}
        placeholder={kind === 'cargo' ? t('Примечание: подвезут/заберут, упаковка, особые условия') : t('Примечание: готов взять догруз, документы')} />
      {customsField}
      <details className="opt-block fa-more" open={!!(errs.trucks && tried[0]) || undefined}>
        <summary><span className="opt-title">{t('Ещё условия')}</span><span className="opt-note">{kind === 'cargo' ? t('сколько машин, адреса, документы') : t('тип загрузки, документы')}</span></summary>
        <div className="opt-body">
          {trucksField}
          {addrBlock}
          {extraBlock}
        </div>
      </details>
    </>
  );

  return (
    <div className="narrow stack">
      {one ? (
        <div className="fa-head">
          <h1 className="page-title">{editId ? t('Изменить объявление') : kind === 'cargo' ? t('Добавление груза') : t('Добавление транспорта')}</h1>
          <button type="submit" form="lf-form" className="fa-done" disabled={busy}><Check size={20} /> {t('Готово')}</button>
        </div>
      ) : (
        <h1 className="page-title">{editId ? t('Изменить объявление') : tripId ? t('Найти машину на рейс №{n}', { n: tripId }) : parcel ? t('Отправить посылку') : kind === 'cargo' ? t('Разместить груз') : t('Разместить транспорт')}</h1>
      )}
      {tripId && <div className="info-line">{t('Груз, маршрут и адреса взяты из рейса. Укажите свою ставку для водителя: цену заказчика он не видит. Когда примете отклик, машина и водитель сами попадут в рейс заказчика.')}</div>}
      {!one && <ol className="stepper">
        {steps.map((s, i) => (
          <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''}>
            <button type="button" disabled={i > step && !(editId && !stepBad.slice(0, i).some(Boolean))} aria-current={i === step ? 'step' : undefined} aria-label={t('Шаг {n} из 4: {s}', { n: i + 1, s })} onClick={() => go(i)}>
              <span className="step-n">{i < step ? <Check size={14} /> : i + 1}</span>
              <span className="step-l">{s}</span>
            </button>
          </li>
        ))}
      </ol>}
      {/* на телефоне под полосками — одна строка, как в приложении */}
      {!one && <p className="step-cap only-s" aria-hidden="true">{t('Шаг {n} из 4: {s}', { n: step + 1, s: steps[step] })}</p>}

      {restored && (
        <div className="info-line draft-note">
          <span>{t('Мы восстановили несохранённый черновик.')}</span>
          <button type="button" className="link" onClick={startOver}>{t('Очистить форму')}</button>
        </div>
      )}

      {aiRes && <AiNote r={aiRes} onClose={() => setAiRes(null)} />}

      <form id="lf-form" className={`card form ${one ? 'one-page fa-form' : ''}`} ref={formRef} onSubmit={submit} noValidate>
        {one ? faBody : <>
        {vis(0) && (
          <>
            {meta.ai && fresh && <AiFill kind={kind} onFill={applyAi} />}
            {lastRoutes.length > 0 && (
              <div className="field">
                <span className="field-label">{t('Последние маршруты')}</span>
                <div className="chips-select">
                  {lastRoutes.map((pts) => (
                    <button type="button" key={pts.join('>')} className={`chip-btn ${f.points.join('>') === pts.join('>') ? 'on' : ''}`} onClick={() => set({ points: [...pts] })}>
                      <History size={14} /> <RouteTitle points={pts} />
                    </button>
                  ))}
                </div>
              </div>
            )}
            {f.points.map((p, i) => (
              <Field key={i} label={i === 0 ? t('Откуда') : i === f.points.length - 1 ? t('Куда') : t('Промежуточный пункт')}>
                <div className="row">
                  <CitySelect value={p} error={tried[0] ? errs.points[i] : undefined} onChange={(id) => set({ points: f.points.map((x, k) => (k === i ? id : x)) })} />
                  {i > 0 && i < f.points.length - 1 && (
                    <button type="button" className="icon-btn" aria-label={t('Удалить пункт')} onClick={() => set({ points: f.points.filter((_, k) => k !== i) })}><Trash2 size={18} /></button>
                  )}
                </div>
              </Field>
            ))}
            {f.points.length < 8 && (
              <button type="button" className="btn soft" onClick={() => set({ points: [...f.points.slice(0, -1), null, f.points[f.points.length - 1]] })}>
                <Plus size={16} /> {t('Добавить пункт')}
              </button>
            )}
            {km > 0 && <div className="info-line">{t('Расстояние по маршруту: ~{n} км', { n: num(km) })}</div>}
            {addrBlock}
          </>
        )}

        {vis(1) && (
          <>
            {kind === 'truck' && (
              <>
                {vehicles.data && vehicles.data.length > 0 && (
                  <Field label={t('Взять из «Мои машины»')}>
                    <Select
                      value=""
                      placeholder={t('Выберите машину из парка')}
                      onChange={(id) => {
                        const v = vehicles.data!.find((x) => String(x.id) === id);
                        if (v) set({ brand: v.brand, bodyType: v.bodyType, weight: v.weight?.toString() || '', volume: v.volume?.toString() || '', loading: v.loading });
                      }}
                      options={vehicles.data.map((v) => ({ value: String(v.id), label: `${v.brand}${v.plate ? ` · ${v.plate}` : ''}` }))}
                    />
                  </Field>
                )}
                <F label={t('Марка транспорта')} req error={shown('brand')} errId="lf-brand-err">
                  <input value={f.brand} onChange={(e) => set({ brand: e.target.value })} placeholder="Volvo FH, DAF XF, КамАЗ…" maxLength={60} aria-required="true" {...inv('brand')} />
                </F>
              </>
            )}
            {trucksField}
            {kind === 'cargo' && (
              <F label={t('Тип груза')} opt>
                <SearchSelect value={f.cargoType || ''} onChange={(v) => set({ cargoType: v || null })} placeholder={t('Не выбран')} groups={cargoGroups(meta.cargo)} />
              </F>
            )}
            <F label={kind === 'cargo' ? t('Нужный тип кузова') : t('Тип кузова')} req={kind === 'truck'} opt={kind === 'cargo'} error={shown('bodyType')} errId="lf-bodyType-err">
              {/* с поиском, как «Тип груза»; под выбранный груз подходящие кузова — первыми */}
              <SearchSelect value={f.bodyType || ''} onChange={(v) => set({ bodyType: v || null })} placeholder={kind === 'cargo' ? t('Любой') : t('Не выбран')} groups={bodyGroups(meta.body, kind === 'cargo' ? f.cargoType : null)} />
            </F>
            <div className="grid2 lf-pair">
              <F label={kind === 'cargo' ? t('Вес, т') : t('Грузоподъёмность, т')} req error={shown('weight')} errId="lf-weight-err">
                <input inputMode="decimal" value={f.weight} onChange={(e) => set({ weight: e.target.value })} placeholder="20" maxLength={12} aria-required="true" {...inv('weight')} />
              </F>
              <F label={t('Объём, м³')} opt error={shown('volume')} errId="lf-volume-err">
                <input inputMode="decimal" value={f.volume} onChange={(e) => set({ volume: e.target.value })} placeholder="82" maxLength={12} {...inv('volume')} />
              </F>
            </div>
            {loadingField}
            {extraBlock}
            {/* брокер — отдельная услуга, а не про опасный груз: отметка всегда на виду, по ней брокерам приходит уведомление */}
            {customsField}
          </>
        )}

        {vis(2) && (
          <>
            <div className="grid2 lf-pair">
              <F label={t('Дата с')} req error={shown('dateFrom')} errId="lf-dateFrom-err">
                <input type="date" value={f.dateFrom} min={editId ? undefined : todayStr()} max={todayStr(MAX_DAYS)} onChange={(e) => set({ dateFrom: e.target.value })} aria-required="true" {...inv('dateFrom')} />
              </F>
              <F label={t('Дата по')} req error={shown('dateTo')} errId="lf-dateTo-err">
                <input type="date" value={f.dateTo} min={f.dateFrom > todayStr() ? f.dateFrom : todayStr()} max={todayStr(MAX_DAYS)} onChange={(e) => set({ dateTo: e.target.value })} aria-required="true" {...inv('dateTo')} />
              </F>
            </div>
            <div className="field">
              <span className="field-label">{t('Ставка')}</span>
              <Chips
                options={[{ value: 'rate', label: t('Со ставкой') }, { value: 'none', label: t('Без ставки') }]}
                value={f.withRate ? 'rate' : 'none'}
                onChange={(v) => v && set({ withRate: v === 'rate' })}
              />
            </div>
            {f.withRate && (
              <div className="grid2 lf-pair">
                <F
                  label={t('Сумма')}
                  req
                  error={shown('rate')}
                  errId="lf-rate-err"
                  hint={km > 0 && !errs.rate && f.currency === 'KZT' ? `${Number(f.rate.replace(/\s+/g, '')) / km < 0.5 ? '< 1' : `≈ ${num(Math.round(Number(f.rate.replace(/\s+/g, '')) / km))}`} ₸/${t('км')}` : t('Целое число, без копеек')}
                >
                  <input inputMode="numeric" value={f.rate} onChange={(e) => set({ rate: e.target.value.replace(/[^\d\s.,-]/g, '') })} placeholder="350000" maxLength={14} aria-required="true" {...inv('rate')} />
                </F>
                <Field label={t('Валюта')}>
                  <Select value={f.currency} onChange={(v) => set({ currency: v })} options={meta.currencies.map((c) => ({ value: c, label: `${c} (${CUR[c]})` }))} />
                </Field>
              </div>
            )}
            <div className="field">
              <span className="field-label">{t('Условия оплаты')}<span className="opt"> · {t('необязательно')}</span></span>
              <Chips options={opts(meta.pay, PAY_L)} value={f.payTerms} onChange={(v) => set({ payTerms: v })} />
            </div>
          </>
        )}

        {vis(3) && (
          <>
            <Field label={t('Описание (необязательно)')}>
              <textarea rows={4} value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={2000}
                placeholder={kind === 'cargo' ? t('Упаковка, количество мест, особые условия погрузки…') : t('Состояние машины, документы, готовность взять догруз…')} />
            </Field>
            {!one && <div className="summary">
              <b>{pts.map(cityName).join(' → ')}</b>
              <span>{num(km)} {t('км')} · {fmtDates(f.dateFrom, f.dateTo)}{kind === 'cargo' && Number(f.trucks) > 1 ? ` · ${t('Нужно машин: {n}', { n: f.trucks })}` : ''}</span>
              {kind === 'cargo' && (f.loadAddress || f.unloadAddress) && <span>{[f.loadAddress, f.unloadAddress].filter(Boolean).join(' → ')}{f.loadTime ? ` · ${f.loadTime}` : ''}</span>}
              <span>
                {[kind === 'truck' ? f.brand : f.cargoType && t(CARGO_L[f.cargoType]), f.bodyType && t(BODY_L[f.bodyType]), f.weight && `${Number.isFinite(+f.weight.replace(',', '.')) ? num(+f.weight.replace(',', '.')) : f.weight} ${t('т')}`, f.volume && `${f.volume} ${t('м³')}`,
                  ...f.loading.map((x) => t(LOADING_L[x])), f.adrClass && `ADR ${f.adrClass}`, ...f.flags.map((x) => t(FLAG_L[x] || x))].filter(Boolean).join(' · ')}
              </span>
              <span>{money(f.withRate ? Number(f.rate.replace(/\s+/g, '')) : null, f.currency)}{f.payTerms.length ? ` · ${f.payTerms.map((p) => t(PAY_L[p])).join(', ')}` : ''}</span>
            </div>}
          </>
        )}

        </>}
        {serverErr && (one || serverErr.step === step) && (
          serverErr.duplicate ? (
            <div className="form-error form-error-rich" role="alert">
              <b>{t('Такое объявление у вас уже размещено')}</b>
              <span>{t('У вас уже есть активное объявление с тем же маршрутом, датами, весом и типом кузова. Измените даты или отредактируйте существующее объявление.')}</span>
              <span className="row wrap">
                <button type="button" className="btn ghost" onClick={() => go(2)}>{t('Изменить даты')}</button>
                <Link to={listUrl} className="btn ghost">{kind === 'cargo' ? t('Открыть мои грузы') : t('Открыть мои машины')}</Link>
              </span>
            </div>
          ) : (
            <div className="form-error" role="alert">{serverErr.text}</div>
          )
        )}
        <div className={`form-actions ${one ? 'fa-actions' : ''}`}>
          <button type="button" className="btn ghost fa-cancel" onClick={cancel}>{t('Отмена')}</button>
          {!one && step > 0 && <button type="button" className="btn soft fa-back" onClick={() => go(step - 1)}><ArrowLeft size={16} /> {t('Назад')}</button>}
          {!one && step < 3 ? (
            <button type="submit" className="btn primary fa-next">{t('Далее')} <ArrowRight size={16} /></button>
          ) : (
            <button type="submit" className="btn primary fa-next" disabled={busy || (!one && stepBad.some(Boolean))}>{editId ? t('Сохранить') : t('Разместить')}</button>
          )}
        </div>
      </form>
    </div>
  );
}

function dist(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}
