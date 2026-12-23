// «Найти груз» и «Найти транспорт»: фильтр, сохранённые поиски, список и карта.
// Условия фильтра, сортировка и режим «список / карта» хранятся в адресе страницы — ссылкой можно поделиться,
// а после возврата из объявления поиск остаётся тем же и на том же месте.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeftRight, ArrowUpDown, Bell, BellOff, BellRing, Bookmark, Check, ChevronDown, ChevronRight, HelpCircle, History, List, Map as MapIcon, PanelLeftClose, Plus, Save, Search, Send, SlidersHorizontal, X } from 'lucide-react';
import { api, BODY_L, CARGO_L, cargoGroups, COUNTRY_L, FLAG_L, fmtDates, fmtDay, Listing, LOADING_L, money, num, opts, PAY_L, t, todayStr, useApp, useLoad } from '../core';
import { Chips, CitySelect, Empty, Field, Loading, LoadError, MapView, Modal, SearchSelect, Select, Tabs } from '../ui';
import { ListingCard, ListingRow, RouteTitle } from '../listing';
import { AiSearch, AiSearchBox } from '../ai';
import { uiOf } from '../sidemenu';
import { track } from '../analytics';

type Filter = Record<string, string>;
type View = 'list' | 'map';
type Result = { total: number; items: Listing[] };
/** Последние условия, ушедшие в аналитику: возврат на экран с теми же условиями — не новый поиск. */
let trackedQuery = '';

// те же имена, что принимает API (FILTER_KEYS на сервере), — ссылки вида /search/cargo?flags=customs работают как есть
const KEYS = ['from', 'to', 'via', 'radius', 'rTo', 'actual', 'fromCountry', 'toCountry', 'dateFrom', 'dateTo', 'body', 'cargoType', 'wMin', 'wMax', 'vMin', 'vMax', 'loading',
  'rateMin', 'rateMax', 'currency', 'pay', 'flags', 'withRate', 'noRed', 'direct', 'partners', 'fresh', 'intl', 'sort'];
// простой поиск — маршрут, кузов, вес, объём, дата; остальное спрятано за «Расширенный поиск»
const EXTRA = ['cargoType', 'noRed', 'loading', 'rateMin', 'rateMax', 'currency', 'pay', 'fromCountry', 'toCountry', 'flags', 'direct', 'partners', 'fresh', 'withRate', 'intl'];
// общие условия, которые переносятся между «груз» и «транспорт»
const SHARED = ['from', 'to', 'via', 'radius', 'rTo', 'actual', 'dateFrom', 'dateTo', 'body', 'wMin', 'wMax', 'noRed', 'intl'];
const RADII = [0, 25, 50, 100, 200, 300];
const DAYS = [0, 1, 2, 3, 5, 7, 14, 30];
const addDays = (d: string, k: number) => new Date(Date.parse(d) + k * 86400_000).toISOString().slice(0, 10);
// классический вид: вес, объём и дата — выпадающими списками, как на fa-fa
const W_HEAVY = [30, 35, 40, 45, 50, 60, 80, 100]; // тяжёлые и негабаритные грузы
const W_LO = [...Array.from({ length: 26 }, (_, i) => i), ...W_HEAVY];
const W_HI = [...Array.from({ length: 25 }, (_, i) => i + 1), ...W_HEAVY]; // дальше — «больше 100 т»
const V_LO = [0, 1, 3, 5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 92, 100, 110, 120, 130];
const V_HI = [1, 3, 5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 92, 100, 110, 120, 130];
const RADII_FA = [0, 50, 100, 200, 300, 400, 500];
const DAYS_FA = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 20, 30, 40, 50, 60];
const DECIMAL = ['wMin', 'wMax', 'vMin', 'vMax'];
const INTEGER = ['rateMin', 'rateMax', 'radius', 'rTo'];
/** Только цифры и один десятичный разделитель: «12,5» → «12.5», «abc» → «». */
const decimal = (s: string) => {
  const v = s.replace(/,/g, '.').replace(/[^\d.]/g, '');
  const i = v.indexOf('.');
  return (i < 0 ? v : v.slice(0, i + 1) + v.slice(i + 1).replace(/\./g, '')).slice(0, 8);
};
const clean = (f: Filter): Filter => {
  const out: Filter = {};
  for (const k of KEYS) {
    let v = f[k];
    if (v == null || v === '') continue;
    // из «документов» в поиске остался только таможенный брокер: старые ссылки и сохранённые поиски не сужают выдачу молча
    if (k === 'flags') v = v.split(',').includes('customs') ? 'customs' : '';
    else if (DECIMAL.includes(k)) v = decimal(v);
    else if (INTEGER.includes(k)) v = v.replace(/\D/g, '').slice(0, 10);
    if (v !== '') out[k] = v;
  }
  return out;
};
const parse = (sp: URLSearchParams): { f: Filter; view: View } => ({ f: clean(Object.fromEntries(sp)), view: sp.get('view') === 'map' ? 'map' : 'list' });
const serialize = (f: Filter, view: View) => new URLSearchParams({ ...clean(f), ...(view === 'map' ? { view: 'map' } : {}) }).toString();

// последняя выдача и положение прокрутки: при возврате «Назад» список появляется сразу и на прежнем месте
let lastResult: { query: string; limit: number; data: Result } | null = null;
// сколько объявлений загружать сразу и по кнопке «Показать ещё»; больше 200 сервер не отдаёт
const PAGE = 60;
const PAGE_MAX = 200;
const SCROLL = 'jolda:search-scroll:';
const store = {
  get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* хранилище недоступно */ } },
};

// недавние поиски — в браузере, под префиксом черновиков: при выходе и смене пользователя стираются вместе с ними (clearDrafts)
const RECENT = 'jolda.draft.search.';
const hasTerms = (f: Filter) => Object.keys(f).some((k) => k !== 'sort');
const readRecent = (kind: string): Filter[] => {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT + kind) || '[]');
    return Array.isArray(v) ? v.map((x) => clean(x || {})).filter(hasTerms) : [];
  } catch {
    return [];
  }
};
const writeRecent = (kind: string, items: Filter[]) => {
  try {
    if (items.length) localStorage.setItem(RECENT + kind, JSON.stringify(items));
    else localStorage.removeItem(RECENT + kind);
  } catch { /* хранилище недоступно */ }
};
const sameQuery = (a: Filter, b: Filter) => new URLSearchParams(clean(a)).toString() === new URLSearchParams(clean(b)).toString();

export default function SearchPage() {
  const kind = useParams().kind === 'truck' ? 'truck' : 'cargo';
  const { meta, city, cityName, act, me } = useApp();
  const classic = uiOf(me?.user.settings) === 'classic';
  const nav = useNavigate();
  const loc = useLocation();
  const navType = useNavigationType();
  const [sp, setSp] = useSearchParams();
  const init = useRef(parse(sp)).current;
  const [f, setF] = useState<Filter>(init.f);
  const [view, setView] = useState<View>(init.view);
  const [debounced, setDebounced] = useState<Filter>(init.f);
  const [notifyNew, setNotifyNew] = useState(true);
  // рассылка в Telegram — каждое новое объявление по поиску сообщением с телефоном (как на fa-fa); есть, если подключён бот
  const tgOn = !!meta.login?.telegram;
  const [tgNew, setTgNew] = useState(false);
  const [tgConnect, setTgConnect] = useState<string | null>(null);
  type TgState = { telegram?: { linked: boolean; url: string } };
  // Telegram ещё не привязан к номеру — показать ссылку на бота
  const afterTg = (r?: TgState) => { if (r?.telegram && !r.telegram.linked && r.telegram.url) setTgConnect(r.telegram.url); };
  const toggleTg = async (s: { id: number; tg?: boolean }) => {
    let r: TgState | undefined;
    if (await act(async () => { r = await api<TgState>(`/searches/${s.id}`, 'PATCH', { tg: !s.tg }); }, s.tg ? t('Рассылка в Telegram выключена') : t('Новые объявления по этому поиску придут в Telegram'))) {
      saved.reload();
      afterTg(r);
    }
  };
  const [panel, setPanel] = useState(false);
  // на компьютере фильтр можно спрятать, чтобы объявления шли во всю ширину; выбор запоминается в браузере
  const [hideFilter, setHideFilter] = useState(() => { try { return localStorage.getItem('search.hideFilter') === '1'; } catch { return false; } });
  const toggleFilter = () => setHideFilter((v) => { try { localStorage.setItem('search.hideFilter', v ? '0' : '1'); } catch { /* приватный режим */ } return !v; });
  const [more, setMore] = useState(() => EXTRA.some((k) => init.f[k]));
  const [hint, setHint] = useState(false);
  const [viaOpen, setViaOpen] = useState(false);
  const [saveName, setSaveName] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null); // город, выбранный на карте
  // на телефоне после поиска форма сворачивается в строку «Откуда → Куда · Фильтр N» — результаты сразу на экране
  const [collapsed, setCollapsed] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches && hasTerms(init.f));
  // удалённый чип быстрого поиска можно вернуть: само удаление — через несколько секунд
  const [undo, setUndo] = useState<{ key: string; label: string } | null>(null);
  // быстрый поиск: «Изменить» показывает колокольчики и крестики, «Ещё N» — все чипы
  const [editQuick, setEditQuick] = useState(false);
  const [allQuick, setAllQuick] = useState(false);
  const undoRun = useRef<(() => void) | null>(null);
  const undoTimer = useRef<number | undefined>(undefined);
  const removeLater = (key: string, label: string, run: () => void) => {
    undoRun.current?.(); // прежнее удаление, которое ещё ждало, выполняется сразу
    undoRun.current = run;
    setUndo({ key, label });
    clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => {
      undoRun.current?.();
      undoRun.current = null;
      setUndo(null);
    }, 6000);
  };
  const cancelRemove = () => {
    clearTimeout(undoTimer.current);
    undoRun.current = null;
    setUndo(null);
  };
  useEffect(() => () => {
    clearTimeout(undoTimer.current);
    undoRun.current?.();
  }, []);
  const set = (k: string, v: string | null) => setF((x) => clean({ ...x, [k]: v ?? '' }));
  const broker = me?.company.kind === 'broker';

  // ---- адрес ⇄ фильтр ----
  const written = useRef(serialize(init.f, init.view)); // то, что уже отражено и в адресе, и в состоянии
  const prevKind = useRef(kind);
  const inUrl = serialize(parse(sp).f, parse(sp).view);
  useEffect(() => {
    // адрес изменился не нами: «Назад/Вперёд», переход по ссылке, другая вкладка «груз / транспорт»
    if (inUrl === written.current && prevKind.current === kind) return;
    // форма сейчас очистится — маршрут, по которому искали, остаётся в «Недавних поисках»
    if (prevKind.current === kind) remember(fRef.current);
    prevKind.current = kind;
    written.current = inUrl;
    const p = parse(sp);
    setF(p.f);
    setDebounced(p.f);
    setView(p.view);
    setSel(null);
    // зашли в поиск заново (из меню) — форма открыта и пустая; недавние поиски — под ней
    setCollapsed(window.matchMedia?.('(max-width: 900px)').matches && hasTerms(p.f));
  }, [inUrl, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // из адреса убираем то, что фильтр не понимает (например, ?wMin=abc)
    if (sp.toString() !== written.current) setSp(written.current, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const id = setTimeout(() => {
      setDebounced(f);
      const s = serialize(f, view);
      if (s !== written.current) {
        written.current = s;
        setSp(s, { replace: true });
      }
    }, 250);
    return () => clearTimeout(id);
  }, [f, view]); // eslint-disable-line react-hooks/exhaustive-deps

  const query = new URLSearchParams({ kind, ...debounced }).toString();
  // сколько показано — отдельно для каждого поиска: другие условия снова начинаются с первой порции
  const [shown, setShown] = useState({ query: lastResult?.query ?? query, limit: lastResult?.limit ?? PAGE });
  const limit = shown.query === query ? shown.limit : PAGE;
  const res = useLoad(async () => {
    const q = query;
    const data = await api<Result>(`/listings?${q}&limit=${limit}`);
    lastResult = { query: q, limit, data };
    return data;
  }, [query, limit]);
  const data = res.data ?? (lastResult?.query === query ? lastResult.data : null);
  // поиск в аналитику — раз на новые условия, когда пришла выдача: не на каждую букву, «Обновлять» и «Показать ещё»
  useEffect(() => {
    if (res.data && lastResult?.query === query && trackedQuery !== query) {
      trackedQuery = query;
      track('Search Performed', { kind, has_from: !!debounced.from, has_to: !!debounced.to, filters: Object.keys(debounced).length, results: res.data.total, view: uiOf(me?.user.settings) });
    }
  }, [res.data, query]); // eslint-disable-line react-hooks/exhaustive-deps
  // «Обновлять»: выдача сама перечитывается раз в минуту, пока вкладка открыта, — как на привычных биржах; выбор запоминается
  const [live, setLive] = useState(() => { try { return localStorage.getItem('search.live') === '1'; } catch { return false; } });
  const toggleLive = (on: boolean) => { setLive(on); try { localStorage.setItem('search.live', on ? '1' : '0'); } catch { /* приватный режим */ } };
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => { if (document.visibilityState === 'visible') res.reload(); }, 60_000);
    return () => clearInterval(id);
  }, [live, query, limit]); // eslint-disable-line react-hooks/exhaustive-deps
  const saved = useLoad(() => api<{ id: number; kind: string; name: string; params: Filter; notify: boolean; tg?: boolean; newCount?: number }[]>('/searches'));
  // поиски с колокольчиком — первыми: это подписки, их ищут чаще
  const mySaved = (saved.data || []).filter((s) => s.kind === kind).sort((a, b) => Number(!!b.notify) - Number(!!a.notify));
  const match = mySaved.find((s) => sameQuery(s.params, f));

  // ---- быстрый поиск: недавние условия, свежие первыми (не больше 6) ----
  const [recent, setRecent] = useState<Filter[]>(() => readRecent(kind));
  useEffect(() => setRecent(readRecent(kind)), [kind]);
  const remember = (x: Filter = f) => {
    const c = clean(x);
    if (!hasTerms(c)) return;
    const next = [c, ...readRecent(kind).filter((r) => !sameQuery(r, c))].slice(0, 6);
    writeRecent(kind, next);
    setRecent(next);
  };
  const forget = (x: Filter) => {
    const next = readRecent(kind).filter((r) => !sameQuery(r, x));
    writeRecent(kind, next);
    setRecent(next);
  };
  // поиск, которым пользовались, попадает в недавние, когда условия перестали меняться (3 с) или человек ушёл со страницы
  const fRef = useRef(f);
  fRef.current = f;
  useEffect(() => {
    const id = setTimeout(() => remember(debounced), 3000);
    return () => clearTimeout(id);
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => remember(fRef.current), [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const quick = recent.filter((r) => !mySaved.some((s) => sameQuery(s.params, r)));

  // ---- положение прокрутки ----
  const locKey = useRef(loc.key);
  locKey.current = loc.key;
  const restore = useRef<number | null>(null);
  useEffect(() => {
    if (navType === 'POP') {
      const y = Number(store.get(SCROLL + loc.key));
      if (y > 0) restore.current = y;
    }
    let y = window.scrollY;
    const onScroll = () => { y = window.scrollY; };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      store.set(SCROLL + locKey.current, String(Math.round(y)));
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // ждём и выдачу, и строку сохранённых поисков над ней — иначе список сдвинется уже после прокрутки
    if (restore.current == null || !data || saved.loading) return;
    const y = restore.current;
    restore.current = null;
    // общий каркас при смене страницы прокручивает вверх — возвращаемся уже после него
    const id = requestAnimationFrame(() => window.scrollTo(0, y));
    return () => cancelAnimationFrame(id);
  }, [data, saved.loading]);

  // ---- панель фильтра на телефоне: во весь экран, фон не прокручивается, Esc закрывает ----
  useEffect(() => {
    if (!panel) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.overlay') && setPanel(false);
    document.addEventListener('keydown', esc);
    document.documentElement.classList.add('filter-open');
    return () => {
      document.removeEventListener('keydown', esc);
      document.documentElement.classList.remove('filter-open');
    };
  }, [panel]);

  const flag = (k: string, label: string) => (
    <label className="switch small"><input type="checkbox" checked={f[k] === '1'} onChange={(e) => set(k, e.target.checked ? '1' : '')} /><span>{label}</span></label>
  );
  // «от владельцев машин» — условие только для транспорта: в старых поисках груза оно не действует и не считается
  const counts = (k: string, x: Filter = f) => !!x[k] && k !== 'sort' && !(k === 'direct' && kind === 'cargo');
  const active = Object.keys(f).filter((k) => counts(k)).length;
  const extraActive = EXTRA.filter((k) => counts(k)).length;
  useEffect(() => {
    if (extraActive > 0) setMore(true); // применили сохранённый поиск или ссылку с редким условием — показываем его
  }, [extraActive > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const foundLabel = kind === 'cargo' ? t('Найдено грузов: {n}', { n: data?.total ?? '…' }) : t('Найдено машин: {n}', { n: data?.total ?? '…' });
  const flags = f.flags ? f.flags.split(',') : [];
  // кроме маршрута задана только таможня (ссылка брокера ?flags=customs&intl=1)
  const onlyCustoms = f.flags === 'customs' && Object.keys(f).every((k) => ['flags', 'intl', 'from', 'to', 'sort'].includes(k));
  const toggleFlag = (x: string) => set('flags', (flags.includes(x) ? flags.filter((y) => y !== x) : [...flags, x]).join(','));

  // ---- карта: одна точка на город, по нажатию — объявления этого города ----
  const MAP_LIMIT = 60;
  const map = useMemo(() => {
    const items = (data?.items || []).slice(0, MAP_LIMIT).filter((l) => l.points.every((p) => city(p)));
    const pos = (id: string) => [city(id)!.lat, city(id)!.lon] as [number, number];
    const byCity = new Map<string, { id: string; from: Listing[]; to: Listing[] }>();
    const at = (id: string) => byCity.get(id) || byCity.set(id, { id, from: [], to: [] }).get(id)!;
    for (const l of items) {
      at(l.fromId).from.push(l);
      at(l.toId).to.push(l);
    }
    // сначала места только выгрузки, потом места погрузки — они оказываются сверху
    const groups = [...byCity.values()].sort((a, b) => Number(a.from.length > 0) - Number(b.from.length > 0));
    const markers = groups.map((g) => ({
      pos: pos(g.id),
      kind: (g.from.length ? 'a' : 'b') as 'a' | 'b',
      label: [cityName(g.id), g.from.length ? `${t('погрузка')}: ${g.from.length}` : '', g.to.length ? `${t('разгрузка')}: ${g.to.length}` : ''].filter(Boolean).join(' · '),
    }));
    // маршрут груза — синий, транспорта — серый пунктир (цвета палитры)
    const routes = items.map((l) => ({ pts: l.points.map(pos), color: l.kind === 'cargo' ? '#2d5bb9' : '#44506a', dashed: l.kind !== 'cargo', weight: 2 }));
    // карту наводим на места погрузки, отбросив далёкие одиночные точки, — иначе видна вся Евразия
    let focus = groups.filter((g) => g.from.length);
    if (focus.length > 4) {
      const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
      const c = [med(focus.map((g) => pos(g.id)[0])), med(focus.map((g) => pos(g.id)[1]))];
      const dist = (g: { id: string }) => Math.hypot(pos(g.id)[0] - c[0], (pos(g.id)[1] - c[1]) * Math.cos((c[0] * Math.PI) / 180));
      const limit = Math.max(med(focus.map(dist)) * 2.5, 4);
      focus = focus.filter((g) => dist(g) <= limit);
    }
    const fit = focus.map((g) => ({ pos: pos(g.id), kind: 'a' as const }));
    return { groups, markers, routes, fit, fitKey: `${kind}:${focus.map((g) => g.id).sort().join(',')}`, shown: items.length };
  }, [data, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  // MapView подгоняет масштаб один раз на каждый fitKey: сначала отдаём ему только точки, на которые надо навести карту,
  // а следующим кадром — все маршруты и точки (масштаб при этом уже не меняется)
  const [fitted, setFitted] = useState<string | null>(null);
  useEffect(() => {
    if (view !== 'map') {
      if (fitted !== null) setFitted(null);
    } else if (map.fit.length && fitted !== map.fitKey) setFitted(map.fitKey);
  }, [view, map, fitted]);
  const mapFull = fitted === map.fitKey;
  const narrow = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches; // на телефоне карта ниже: под ней сразу видны легенда и объявления города
  const wide = typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1280px)').matches; // широкий экран: карта рядом со списком
  // классический вид на компьютере — как fa-fa.kz: форма поиска над списком, выдача строками, расширенный поиск — сбоку по кнопке
  const faDesk = classic && !narrow;
  const [faAdv, setFaAdv] = useState(false);
  const selGroup = sel ? map.groups.find((g) => g.id === sel) : null;
  const onMapPick = (e: React.MouseEvent | React.KeyboardEvent) => {
    if ('key' in e && e.key !== 'Enter') return;
    const icon = (e.target as Element).closest?.('.leaflet-marker-icon');
    if (!icon?.parentElement || !mapFull) return;
    // значки на карте идут в том же порядке, что и переданные точки
    const g = map.groups[Array.prototype.indexOf.call(icon.parentElement.children, icon)];
    if (g) setSel(g.id);
  };
  const cityRows = (title: string, items: Listing[], key: 'from' | 'to') => items.length > 0 && (
    <div className="map-sel-group">
      <div className="muted small">{title}: {items.length}</div>
      {items.slice(0, 4).map((l) => (
        <Link key={l.id} to={`/listing/${l.id}`} className="map-row">
          <span className="map-row-main"><b><RouteTitle points={l.points} /></b><span className="muted small">{fmtDates(l.dateFrom, l.dateTo)}{l.weight != null ? ` · ${num(l.weight)} ${t('т')}` : ''}</span></span>
          <b className="map-row-rate">{money(l.rate, l.currency)}</b>
        </Link>
      ))}
      {items.length > 4 && (
        <button className="link" onClick={() => { setF(clean({ ...f, [key]: sel! })); setView('list'); }}>{t('Показать все {n} в списке', { n: items.length })}</button>
      )}
    </div>
  );

  // перевёрнутые диапазоны дают пустую выдачу — говорим об этом прямо в фильтре
  const gt = (a?: string, b?: string) => !!a && !!b && Number(a.replace(',', '.')) > Number(b.replace(',', '.'));
  const rangeErrors = [
    gt(f.wMin, f.wMax) && t('Вес «от» больше, чем «до»'),
    gt(f.vMin, f.vMax) && t('Объём «от» больше, чем «до»'),
    gt(f.rateMin, f.rateMax) && t('Ставка «от» больше, чем «до»'),
    !!f.dateFrom && !!f.dateTo && f.dateFrom > f.dateTo && t('Дата «с» позже, чем «по»'),
  ].filter(Boolean) as string[];
  const hasCity = !!(f.from || f.to || f.via);
  const defaultName = [f.from && city(f.from)?.ru, f.to && city(f.to)?.ru].filter(Boolean).join(' → ') || (kind === 'cargo' ? t('Все грузы') : t('Весь транспорт'));
  // коротко об условиях: «Алматы → Астана · Тент · +2»
  const describe = (x: Filter) => {
    const parts: string[] = [];
    if (x.from || x.to || x.via) parts.push([x.from ? cityName(x.from) : t('Любой город'), ...(x.via ? [cityName(x.via)] : []), x.to ? cityName(x.to) : t('Любой город')].join(' → '));
    if (x.body) parts.push(t(BODY_L[x.body] || x.body));
    if (x.cargoType) parts.push(t(CARGO_L[x.cargoType] || x.cargoType));
    const rest = Object.keys(x).filter((k) => counts(k, x) && !['from', 'to', 'via', 'radius', 'rTo', 'body', 'cargoType'].includes(k)).length;
    if (rest) parts.push(`+${rest}`);
    return parts.join(' · ') || (kind === 'cargo' ? t('Все грузы') : t('Весь транспорт'));
  };
  // «Сообщать о новых…» по текущему поиску: колокольчик у сохранённого поиска или новый сохранённый поиск с ним
  const notify = async (on: boolean) => {
    const name = describe(clean(f)).slice(0, 80);
    const ok = match
      ? await act(() => api(`/searches/${match.id}`, 'PATCH', { notify: on }), on ? t('Сообщим о новых объявлениях по этому поиску') : t('Уведомления по поиску выключены'))
      : on && await act(() => api('/searches', 'POST', { kind, name, params: clean(f), notify: true }), t('Сообщим о новых объявлениях по этому поиску'));
    if (ok) {
      remember();
      saved.reload();
    }
  };
  const numField = (k: string, label: string, int = false) => (
    <Field label={label}>
      <input inputMode={int ? 'numeric' : 'decimal'} autoComplete="off" value={f[k] || ''} onChange={(e) => set(k, int ? e.target.value.replace(/\D/g, '') : decimal(e.target.value))} />
    </Field>
  );

  const pairField = (lo: string, hi: string, label: string) => (
    <fieldset className="field pair-field">
      <legend className="field-label">{label}</legend>
      <div className="pair">
        <input inputMode="decimal" autoComplete="off" placeholder={t('мин.')} aria-label={`${label}: ${t('мин.')}`} value={f[lo] || ''} onChange={(e) => set(lo, decimal(e.target.value))} />
        <input inputMode="decimal" autoComplete="off" placeholder={t('макс.')} aria-label={`${label}: ${t('макс.')}`} value={f[hi] || ''} onChange={(e) => set(hi, decimal(e.target.value))} />
      </div>
    </fieldset>
  );
  // радиус у погрузки и у разгрузки — свой; без выбранного города выбирать нечего
  const radiusSelect = (k: 'radius' | 'rTo', value: string, off: boolean) => (
    <label className="sfield-r">
      <span className="sr-only">{t('Радиус от города')}</span>
      <select value={off ? '' : value} disabled={off} onChange={(e) => set(k, k === 'radius' && e.target.value === '50' ? '' : e.target.value)} title={t('Радиус от города')}>
        {off && <option value="">{classic ? `+0 ${t('км')}` : `± ${t('км')}`}</option>}
        {[...new Set([...(classic ? RADII_FA : RADII), ...(value && !off ? [Number(value)] : [])])].sort((a, b) => a - b).map((r) => <option key={r} value={String(r)}>{classic ? `+${r} ${t('км')}` : `± ${r} ${t('км')}`}</option>)}
      </select>
    </label>
  );
  // дата погрузки и сколько дней после неё подходит: «и позже» — без конечной даты
  const days = f.dateFrom && f.dateTo ? String(Math.max(0, Math.round((Date.parse(f.dateTo) - Date.parse(f.dateFrom)) / 86400_000))) : '';
  const setDate = (d: string) => setF((x) => clean({ ...x, dateFrom: d, dateTo: d && days ? addDays(d, Number(days)) : '' }));
  const setDays = (v: string) => setF((x) => {
    const from = x.dateFrom || todayStr();
    return clean({ ...x, dateFrom: v ? from : x.dateFrom || '', dateTo: v ? addDays(from, Number(v)) : '' });
  });
  // фильтр применяется сам; кнопка — сразу, без ожидания, и на телефоне закрывает панель
  const runSearch = () => {
    setDebounced(f);
    remember();
    setPanel(false);
    if (narrow) {
      setCollapsed(true);
      requestAnimationFrame(() => document.querySelector('.results')?.scrollIntoView({ behavior: 'smooth' }));
    }
  };

  // фраза от помощника ИИ → новый фильтр; другая вкладка («ищу машину» вместо «ищу груз») — переходом по адресу
  const aiSearch = (r: AiSearch) => {
    const nf = clean(r.filter);
    if (EXTRA.some((k) => nf[k])) setMore(true);
    if (r.kind !== kind) {
      const s = new URLSearchParams(nf).toString();
      nav(`/search/${r.kind}${s ? `?${s}` : ''}`);
      return;
    }
    setF(nf);
    setDebounced(nf);
    setPanel(false);
  };

  // итог условий под маршрутом в свёрнутой строке: «Тент · 0–22 т · до 86 м³ · с 16 дек. +7»
  const range = (lo?: string, hi?: string, unit = '') => lo || hi ? `${lo ? num(Number(lo)) : '0'}–${hi ? num(Number(hi)) : '…'} ${unit}` : '';
  const summary = [
    f.body ? t(BODY_L[f.body] || f.body) : '',
    range(f.wMin, f.wMax, t('т')),
    range(f.vMin, f.vMax, t('м³')),
    f.dateFrom ? `${t('с {d}', { d: fmtDates(f.dateFrom, f.dateFrom) })}${days ? ` +${days}` : ''}` : '',
    f.actual === '1' ? t('актуальные') : '',
    extraActive ? t('ещё условий: {n}', { n: extraActive }) : '',
  ].filter(Boolean).join(' · ');
  // основные условия — те же поля, что на fa-fa и других биржах: откуда и куда с радиусом, кузов, вес, объём, дата
  const basic = (
    <>
        <div className="field">
          <span className="field-label">{t('Место погрузки')}</span>
          <div className="sfield">
            <CitySelect value={f.from || null} onChange={(v) => set('from', v)} placeholder={t('Любой город')} />
            {radiusSelect('radius', f.radius || '50', !f.from && !f.via)}
          </div>
        </div>
        {f.via || viaOpen ? (
          <div className="field">
            <span className="field-label">{t('Промежуточный пункт')}</span>
            <div className="sfield">
              <CitySelect value={f.via || null} onChange={(v) => set('via', v)} placeholder={t('Любой город')} />
              <button className="icon-btn" onClick={() => { set('via', ''); setViaOpen(false); }} aria-label={t('Убрать')} title={t('Убрать')}><X size={17} /></button>
            </div>
          </div>
        ) : (
          <div className="row between">
            <button className="link" onClick={() => setViaOpen(true)}><Plus size={15} /> {t('Добавить промежуточный пункт')}</button>
            <button className="swap" onClick={() => setF(clean({ ...f, from: f.to || '', to: f.from || '' }))} aria-label={t('Поменять местами')}><ArrowLeftRight size={15} /></button>
          </div>
        )}
        <div className="field">
          <span className="field-label">{t('Место разгрузки')}</span>
          <div className="sfield">
            <CitySelect value={f.to || null} onChange={(v) => set('to', v)} placeholder={t('Любой город')} />
            {radiusSelect('rTo', f.rTo || f.radius || '50', !f.to && !f.via)}
          </div>
        </div>
        <Field label={t('Тип кузова')}><Select value={f.body || ''} onChange={(v) => set('body', v)} placeholder={t('Любой')} options={opts(meta.body, BODY_L)} /></Field>
        {/* вес и объём — одной строкой «от — до», как на привычных биржах: форма помещается на экран телефона */}
        <div className="grid2">
          {pairField('wMin', 'wMax', t('Вес, т'))}
          {pairField('vMin', 'vMax', t('Объём, м³'))}
        </div>
        <div className="grid2">
          <Field label={t('Дата погрузки')}><input type="date" value={f.dateFrom || ''} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label={t('Дней')}>
            <Select value={days} onChange={setDays}
              options={[{ value: '', label: t('и позже') }, ...[...new Set([...DAYS, ...(days ? [Number(days)] : [])])].sort((a, b) => a - b)
                .map((d) => ({ value: String(d), label: d ? `+ ${d}` : t('Только этот день') }))]} />
          </Field>
        </div>
        <label className="switch small" title={t('Размещены за последние 3 дня или подняты в топ')}>
          <input type="checkbox" checked={f.actual === '1'} onChange={(e) => set('actual', e.target.checked ? '1' : '')} /><span>{t('Только актуальные заявки')}</span>
        </label>
    </>
  );

  // классический вид на телефоне — форма fa-fa: без подписей над полями, всё выпадающими списками
  const steps = (list: number[], cur?: string) => [...new Set([...list, ...(cur ? [Number(cur)] : [])])].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  // «от» без значения — 0, «до» без значения — без ограничения («больше 100 т»), как на fa-fa
  const stepSelect = (k: string, list: number[], label: (n: string) => string, aria: string, none: string) => (
    <Select value={f[k] || ''} onChange={(v) => set(k, v)} label={aria} placeholder={none}
      options={steps(list, f[k]).filter((n) => n > 0).map((n) => ({ value: String(n), label: label(num(n)) }))} />
  );
  const dayOpts = (() => {
    const out: string[] = [];
    for (let i = 0; i <= 59; i++) out.push(todayStr(i));
    if (f.dateFrom && !out.includes(f.dateFrom)) out.unshift(f.dateFrom);
    return out;
  })();
  const faBasic = (
    <>
      <div className="sfield">
        <CitySelect value={f.from || null} onChange={(v) => set('from', v)} placeholder={t('Пункт погрузки')} />
        {radiusSelect('radius', f.radius || '50', !f.from && !f.via)}
      </div>
      {f.via || viaOpen ? (
        <div className="sfield">
          <CitySelect value={f.via || null} onChange={(v) => set('via', v)} placeholder={t('Промежуточный пункт')} />
          <button className="icon-btn" onClick={() => { set('via', ''); setViaOpen(false); }} aria-label={t('Убрать')} title={t('Убрать')}><X size={17} /></button>
        </div>
      ) : (
        <div className="fa-via">
          <button className="fa-swap" onClick={() => setF(clean({ ...f, from: f.to || '', to: f.from || '' }))} aria-label={t('Поменять местами')} title={t('Поменять местами')}><ArrowUpDown size={20} /></button>
          <button className="link" onClick={() => setViaOpen(true)}>{t('Добавить промежуточный пункт')}</button>
        </div>
      )}
      <div className="sfield">
        <CitySelect value={f.to || null} onChange={(v) => set('to', v)} placeholder={t('Пункт разгрузки')} />
        {radiusSelect('rTo', f.rTo || f.radius || '50', !f.to && !f.via)}
      </div>
      <div className="fa-sel">
        <Select value={f.body || ''} onChange={(v) => set('body', v)} placeholder={t('Любой кузов')} label={t('Тип кузова')} options={opts(meta.body, BODY_L)} />
        <div className="grid2">
          {stepSelect('wMin', W_LO, (n) => t('от {n} т', { n }), t('Вес, т'), t('от {n} т', { n: 0 }))}
          {stepSelect('wMax', W_HI, (n) => t('до {n} т', { n }), t('Вес, т'), `> ${num(100)} ${t('т')}`)}
        </div>
        <div className="grid2">
          {stepSelect('vMin', V_LO, (n) => t('от {n} м³', { n }), t('Объём, м³'), t('от {n} м³', { n: 0 }))}
          {stepSelect('vMax', V_HI, (n) => t('до {n} м³', { n }), t('Объём, м³'), `> ${num(130)} ${t('м³')}`)}
        </div>
        <div className="fa-dates">
          <Select value={f.dateFrom || ''} onChange={setDate} label={t('Дата погрузки')} placeholder={t('любая дата')}
            options={dayOpts.map((d) => ({ value: d, label: t('с {d}', { d: fmtDay(d) }) }))} />
          <span aria-hidden="true">+</span>
          <Select value={days} onChange={setDays} label={t('Дней')}
            options={[{ value: '', label: t('и позже') }, ...[...new Set([0, ...DAYS_FA, ...(days ? [Number(days)] : [])])].sort((a, b) => a - b)
              .map((d) => ({ value: String(d), label: d ? t('{n} дн.', { n: d }) : t('Только этот день') }))]} />
        </div>
        <Select value={f.actual === '1' ? '1' : ''} onChange={(v) => set('actual', v)} label={t('Только актуальные заявки')}
          options={[{ value: '', label: t('Все заявки') }, { value: '1', label: t('Только актуальные заявки') }]} />
      </div>
    </>
  );

  const filters = (
    <>
      <div className="fpanel-head">
        <b>{t('Фильтр')}{active > 0 && <span className="badge inline">{active}</span>}</b>
        <button className="link" onClick={() => setHint(true)}><HelpCircle size={15} /> {t('Как пользоваться')}</button>
        <button className="icon-btn fpanel-close" onClick={() => setPanel(false)} aria-label={t('Закрыть')}><X size={20} /></button>
        <button className="icon-btn fpanel-hide hide-s" onClick={faDesk ? () => setFaAdv(false) : toggleFilter} aria-label={t('Скрыть фильтр')} title={t('Скрыть фильтр')}><PanelLeftClose size={18} /></button>
      </div>
      <div className="fpanel-body filters">
        {!faDesk && basic}
        <button className="btn steel block hide-s" onClick={runSearch}><Search size={16} /> {kind === 'cargo' ? t('Найти груз') : t('Найти транспорт')}</button>

        <button className={`more-toggle ${more ? 'open' : ''}`} onClick={() => setMore(!more)} aria-expanded={more} aria-controls="more-filters">
          <span>{t('Расширенный поиск')}{extraActive > 0 && <span className="badge inline">{extraActive}</span>}</span>
          <span className="muted small">{kind === 'cargo' ? t('тип груза, ставка, оплата') : t('погрузка, ставка, оплата')}</span>
          <ChevronDown size={17} />
        </button>
        {more && (
          <div className="filters" id="more-filters">
            {kind === 'cargo' && <Field label={t('Тип груза')}><SearchSelect value={f.cargoType || ''} onChange={(v) => set('cargoType', v)} placeholder={t('Любой')} groups={cargoGroups(meta.cargo.filter((x) => x !== 'adr'))} /></Field>}
            <div className="field">
              <span className="field-label">{t('Способ погрузки')}</span>
              <Chips options={opts(meta.loading, LOADING_L)} value={f.loading ? f.loading.split(',') : []} onChange={(v: string[]) => set('loading', v.join(','))} />
            </div>
            <div className="grid2">
              {numField('rateMin', t('Ставка от, ₸'), true)}
              {numField('rateMax', t('Ставка до, ₸'), true)}
            </div>
            <Field label={t('Валюта')}><Select value={f.currency || ''} onChange={(v) => set('currency', v)} placeholder={t('Любая')} options={meta.currencies.map((c) => ({ value: c, label: c }))} /></Field>
            <div className="field">
              <span className="field-label">{t('Оплата')}</span>
              <Chips options={opts(meta.pay, PAY_L)} value={f.pay ? f.pay.split(',') : []} onChange={(v: string[]) => set('pay', v.join(','))} />
            </div>
            <div className="grid2">
              <Field label={t('Страна погрузки')}><Select value={f.fromCountry || ''} onChange={(v) => set('fromCountry', v)} placeholder={t('Любая')} options={opts(Object.keys(COUNTRY_L), COUNTRY_L)} /></Field>
              <Field label={t('Страна разгрузки')}><Select value={f.toCountry || ''} onChange={(v) => set('toCountry', v)} placeholder={t('Любая')} options={opts(Object.keys(COUNTRY_L), COUNTRY_L)} /></Field>
            </div>
            <div className="field checks">
              <span className="field-label">{t('Показывать только')}</span>
              {flag('noRed', t('без компаний с плохой репутацией'))}
              {kind === 'truck' && flag('direct', t('от владельцев машин'))}
              {flag('partners', t('от моих партнёров'))}
              {flag('fresh', t('новые за сутки'))}
              {flag('withRate', t('с указанной ставкой'))}
              {flag('intl', t('международные рейсы'))}
              {kind === 'cargo' && <label className="switch small"><input type="checkbox" checked={flags.includes('customs')} onChange={() => toggleFlag('customs')} /><span>{t(FLAG_L.customs)}</span></label>}
            </div>
          </div>
        )}
        <button className="btn soft block only-s" onClick={() => setSaveName(defaultName)}><Save size={16} /> {t('Сохранить поиск')}</button>
      </div>
      {rangeErrors.length > 0 && <div className="form-error fpanel-err" role="alert">{rangeErrors.join('. ')}</div>}
      <div className="fpanel-foot">
        {/* не «отключённая»: бледная кнопка читалась как недоступная; сброс пустого фильтра ничего не меняет */}
        <button className="btn ghost" onClick={() => setF({})}><X size={16} /> {t('Сбросить')}</button>
        <button className="btn soft hide-s" onClick={() => setSaveName(defaultName)}><Save size={16} /> {t('Сохранить поиск')}</button>
        <button className="btn steel only-s fpanel-show" onClick={runSearch}><Search size={16} /> {kind === 'cargo' ? t('Найти груз') : t('Найти транспорт')} · {data?.total ?? '…'}</button>
      </div>
    </>
  );

  return (
    <div className="stack">
      <div className="page-head">
        {faDesk ? <span /> : <Tabs items={[{ value: 'cargo', label: t('Найти груз') }, { value: 'truck', label: t('Найти транспорт') }]} value={kind} onChange={(v) => {
          // общие условия (маршрут, даты, вес, кузов, надёжность) переносим на другую вкладку
          const keep = new URLSearchParams();
          for (const k of SHARED) if (f[k]) keep.set(k, f[k]);
          const s = keep.toString();
          nav(`/search/${v}${s ? `?${s}` : ''}`);
        }} />}
        <div className="row">
          {hideFilter && !faDesk && (
            <button className="btn soft hide-s" onClick={toggleFilter} aria-expanded={false}>
              <SlidersHorizontal size={16} /> {t('Показать фильтр')}{active > 0 && <span className="badge inline">{active}</span>}
            </button>
          )}
          {collapsed && <button className="btn soft only-s" onClick={() => setPanel(true)}>
            <SlidersHorizontal size={16} /> {t('Фильтр')}{active > 0 && <span className="badge inline">{active}</span>}
          </button>}
          <div className="seg" role="group" aria-label={t('Вид')}>
            <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} aria-label={t('Список')} aria-pressed={view === 'list'} title={t('Список')}><List size={17} /></button>
            <button className={view === 'map' ? 'on' : ''} onClick={() => setView('map')} aria-label={t('Карта')} aria-pressed={view === 'map'} title={t('Карта')}><MapIcon size={17} /></button>
          </div>
        </div>
      </div>

      {meta.ai && <AiSearchBox onResult={aiSearch} />}

      {faDesk && (
        <div className="card fa-desk-search">
          <div className="fa-bar">{kind === 'cargo' ? t('Поиск грузов') : t('Поиск транспорта')}</div>
          <div className="fa-search fa-grid">{faBasic}</div>
          {rangeErrors.length > 0 && <div className="form-error" role="alert">{rangeErrors.join('. ')}</div>}
          <div className="fa-desk-foot">
            <button className="link" onClick={() => setFaAdv(!faAdv)} aria-expanded={faAdv}><SlidersHorizontal size={15} /> {t('Расширенный поиск')}{extraActive > 0 && <span className="badge inline">{extraActive}</span>}</button>
            <button className="btn steel fa-go" onClick={runSearch}>{kind === 'cargo' ? t('Искать груз') : t('Искать транспорт')}</button>
            <span className="row">
              <button className="link" onClick={() => setSaveName(defaultName)}><Save size={15} /> {t('Сохранить поиск')}</button>
              {active > 0 && <button className="link" onClick={() => setF({})}><X size={15} /> {t('Сбросить')}</button>}
            </span>
          </div>
        </div>
      )}

      {/* на телефоне — форма целиком, как на привычных биржах (fa-fa и др.): откуда и куда с радиусом, кузов, вес, объём, дата
          и большая кнопка; после поиска она сворачивается в строку с итогом условий, а выдача сразу на экране */}
      {collapsed ? (
        <button type="button" className="card msearch-line only-s" onClick={() => setCollapsed(false)} aria-expanded={false}>
          <Search size={17} />
          {!hasTerms(f) ? <span className="grow muted msearch-ph">{t('Откуда — куда')}</span> : (
            <span className="grow msearch-sum">
              <b>{onlyCustoms && !f.from && !f.to ? t('Грузы с таможней') : `${f.from ? cityName(f.from) : t('Любой город')} → ${f.to ? cityName(f.to) : t('Любой город')}`}</b>
              {summary && <small>{summary}</small>}
            </span>
          )}
          <span className="link small">{t('Изменить')}</span>
        </button>
      ) : (
      <div className={`card msearch filters only-s ${classic ? 'fa-search' : ''}`}>
        {classic ? faBasic : basic}
        {rangeErrors.length > 0 && <div className="form-error" role="alert">{rangeErrors.join('. ')}</div>}
        <button className="btn steel block big" onClick={runSearch}><Search size={18} /> {classic ? (kind === 'cargo' ? t('Искать груз') : t('Искать транспорт')) : kind === 'cargo' ? t('Найти груз') : t('Найти транспорт')}</button>
        <div className="row between msearch-foot">
          <button className="link" onClick={() => setPanel(true)}><SlidersHorizontal size={15} /> {t('Расширенный поиск')}{extraActive > 0 && <span className="badge inline">{extraActive}</span>}</button>
          {active > 0 && <button className="link" onClick={() => setF({})}><X size={15} /> {t('Сбросить')}</button>}
        </div>
      </div>
      )}

      {/* на телефоне, когда поиск уже идёт и форма свёрнута, сохранённые поиски не теснят выдачу — они под строкой маршрута */}
      {(mySaved.length > 0 || quick.length > 0 || undo) && !(narrow && collapsed && hasTerms(f) && !editQuick && !undo) && (() => {
        // чипы в несколько строк: одно нажатие — поиск; видно первые 6, остальное — «Ещё N».
        // Колокольчик и удаление — в режиме «Изменить», чтобы на каждом чипе не было мелких кнопок.
        const savedChips = mySaved.filter((s) => undo?.key !== `s${s.id}`).map((s) => editQuick ? (
            <span className={`saved-chip ${match?.id === s.id ? 'on' : ''}`} key={`s${s.id}`}>
              <button
                className={s.notify ? 'bell on' : 'bell'}
                title={s.notify ? t('Уведомления включены — нажмите, чтобы выключить') : t('Сообщать о новых объявлениях по этому поиску')}
                aria-label={s.notify ? t('Выключить уведомления') : t('Включить уведомления')}
                aria-pressed={s.notify}
                onClick={async () => (await act(() => api(`/searches/${s.id}`, 'PATCH', { notify: !s.notify }), s.notify ? t('Уведомления по поиску выключены') : t('Сообщим о новых объявлениях по этому поиску'))) && saved.reload()}
              >
                {s.notify ? <Bell size={13} /> : <BellOff size={13} />}
                <span className="bell-label">{s.notify ? t('Уведомления вкл.') : t('Уведомления выкл.')}</span>
              </button>
              {tgOn && (
                <button
                  className={s.tg ? 'bell on' : 'bell'}
                  title={s.tg ? t('Telegram включён — нажмите, чтобы выключить') : t('Присылать новые объявления в Telegram')}
                  aria-label={s.tg ? t('Выключить рассылку в Telegram') : t('Включить рассылку в Telegram')}
                  aria-pressed={!!s.tg}
                  onClick={() => toggleTg(s)}
                >
                  <Send size={13} />
                </button>
              )}
              <button className="saved-go" onClick={() => { setF(clean(s.params)); remember(s.params); }}>{s.name}</button>
              <button aria-label={t('Удалить поиск «{name}»', { name: s.name })} onClick={() => removeLater(`s${s.id}`, s.name, async () => { if (await act(() => api(`/searches/${s.id}`, 'DELETE'))) saved.reload(); })}><X size={13} /></button>
            </span>
          ) : (
            <button type="button" className={`quick-chip ${match?.id === s.id ? 'on' : ''}`} key={`s${s.id}`} onClick={() => { setF(clean(s.params)); remember(s.params); }}
              title={s.notify ? t('Уведомления включены') : undefined}>
              {s.notify && <Bell size={13} className="qc-bell" />}{s.tg && <Send size={13} className="qc-bell" aria-label={t('Рассылка в Telegram включена')} />}<span>{s.name}</span>
            </button>
          ));
        const recentChips = quick.filter((r) => undo?.key !== `r${new URLSearchParams(r).toString()}`).map((r) => {
          const label = describe(r);
          const key = new URLSearchParams(r).toString();
          return editQuick ? (
            <span className={`saved-chip recent ${sameQuery(r, f) ? 'on' : ''}`} key={`r${key}`}>
              <button className="saved-go" onClick={() => { setF(r); remember(r); }} title={t('Недавний поиск')}><History size={13} /> {label}</button>
              <button aria-label={t('Убрать')} title={t('Убрать')} onClick={() => removeLater(`r${key}`, label, () => forget(r))}><X size={13} /></button>
            </span>
          ) : (
            <button type="button" className={`quick-chip recent ${sameQuery(r, f) ? 'on' : ''}`} key={`r${key}`} onClick={() => { setF(r); remember(r); }} title={t('Недавний поиск')}>
              <History size={13} /><span>{label}</span>
            </button>
          );
        });
        // без маршрута в поиске (или с раскрытой формой на телефоне) «Мои поиски» — списком: колокольчик, название,
        // условия мелко и «+N» новых с прошлого открытия; когда идёт поиск — компактными чипами, чтобы не теснить выдачу
        if (!editQuick && (!hasTerms(f) || (narrow && !collapsed))) {
          const open = (s: (typeof mySaved)[number]) => {
            // открыли поиск — «+N» гаснет сразу, сервер запоминает время (старый сервер ответит ошибкой — не страшно)
            if (s.newCount) { s.newCount = 0; api(`/searches/${s.id}/seen`, 'POST').catch(() => {}); }
            setF(clean(s.params));
            remember(s.params);
            // на телефоне — сразу к выдаче, как после «Найти»
            if (narrow) setCollapsed(true);
          };
          const conditions = (x: Filter) => {
            const rest = Object.keys(x).filter((k) => counts(k, x) && !['from', 'to', 'via', 'radius', 'rTo'].includes(k));
            const named = [x.body ? t(BODY_L[x.body] || x.body) : '', x.cargoType ? t(CARGO_L[x.cargoType] || x.cargoType) : ''].filter(Boolean);
            const more = rest.filter((k) => k !== 'body' && k !== 'cargoType').length;
            return [...named, more ? t('ещё условий: {n}', { n: more }) : ''].filter(Boolean).join(' · ');
          };
          const rows = mySaved.filter((s) => undo?.key !== `s${s.id}`);
          const LIM = 5;
          const shown = allQuick || rows.length <= LIM + 1 ? rows : rows.slice(0, LIM);
          return (
            <div className="quick-search">
              <div className="quick-head">
                <h2 className="saved-title">{mySaved.length ? t('Мои поиски') : t('Недавние поиски')}</h2>
                <button type="button" className="link small" onClick={() => setEditQuick(true)}>{t('Изменить')}</button>
              </div>
              {shown.length > 0 && (
                <div className="card saved-list">
                  {shown.map((s) => (
                    <button type="button" key={s.id} className={`saved-row ${match?.id === s.id ? 'on' : ''}`} onClick={() => open(s)}>
                      {s.notify ? <Bell size={18} className="sr-ic on" aria-label={t('Уведомления включены')} /> : <Bookmark size={18} className="sr-ic" aria-hidden="true" />}
                      <span className="sr-main">
                        <b>{s.name}</b>
                        {conditions(s.params) && <small>{conditions(s.params)}</small>}
                      </span>
                      {s.tg && <Send size={15} className="sr-ic on" aria-label={t('Рассылка в Telegram включена')} />}
                      {!!s.newCount && <span className="sr-new" aria-label={t('Новых: {n}', { n: s.newCount })}>+{s.newCount}</span>}
                      <ChevronRight size={18} className="sr-chev" aria-hidden="true" />
                    </button>
                  ))}
                  {rows.length > LIM + 1 && (
                    <button type="button" className="saved-more" onClick={() => setAllQuick(!allQuick)} aria-expanded={allQuick}>
                      {allQuick ? t('Свернуть') : t('Ещё {n}', { n: rows.length - LIM })}
                    </button>
                  )}
                </div>
              )}
              {recentChips.length > 0 && (
                <>
                  {mySaved.length > 0 && <span className="muted small saved-recent">{t('Недавние поиски')}</span>}
                  <div className="saved">{recentChips.slice(0, 4)}</div>
                </>
              )}
              {undo && (
                <span className="saved-undo" role="status">
                  {t('Удалено')} · <button type="button" className="link" onClick={cancelRemove}>{t('Вернуть')}</button>
                </span>
              )}
            </div>
          );
        }
        const chips = [...savedChips, ...recentChips];
        const LIMIT = 6;
        const hidden = chips.length - LIMIT;
        const shownChips = editQuick || allQuick || hidden <= 1 ? chips : chips.slice(0, LIMIT);
        return (
          <div className="quick-search">
            <div className="quick-head">
              <span className="muted small">{t('Быстрый поиск')}</span>
              <button type="button" className="link small" onClick={() => setEditQuick(!editQuick)}>{editQuick ? t('Готово') : t('Изменить')}</button>
            </div>
            <div className="saved">
              {shownChips}
              {!editQuick && hidden > 1 && (
                <button type="button" className="quick-chip more" onClick={() => setAllQuick(!allQuick)} aria-expanded={allQuick}>
                  {allQuick ? t('Свернуть') : t('Ещё {n}', { n: hidden })}
                </button>
              )}
              {undo && (
                <span className="saved-undo" role="status">
                  {t('Удалено')} · <button type="button" className="link" onClick={cancelRemove}>{t('Вернуть')}</button>
                </span>
              )}
            </div>
            {editQuick && mySaved.length > 0 && <p className="muted small quick-note">{t('Колокольчик — сообщать о новых объявлениях по этому поиску.')}{tgOn && <> {t('Самолётик — присылать каждое новое объявление в Telegram.')}</>}</p>}
          </div>
        );
      })()}

      <div className={`search-layout ${(faDesk ? !faAdv : hideFilter) ? 'no-filter' : ''}`}>
        <aside className={`filter-panel card fpanel ${panel ? 'open' : ''}`} aria-label={t('Фильтр')}>
          {filters}
        </aside>
        <section className={`results ${view === 'map' && wide ? 'with-map' : ''}`}>
          <div className="results-head">
            <b>{foundLabel}</b>
            {data && data.total > data.items.length && <span className="muted small">{t('показаны первые {n}', { n: data.items.length })}</span>}
            <label className="switch small live-toggle" title={t('Список обновляется сам раз в минуту')}>
              <input type="checkbox" checked={live} onChange={(e) => toggleLive(e.target.checked)} /><span>{t('Обновлять')}</span>
            </label>
            {/* порядок списка — над самим списком, а не в глубине расширенного поиска */}
            <div className="results-sort">
              <Select value={f.sort || 'new'} label={t('Сортировка')} onChange={(v) => set('sort', v === 'new' ? '' : v)}
                options={[
                  { value: 'new', label: t('Сначала новые') }, { value: 'rate_desc', label: t('Ставка: по убыванию') }, { value: 'rate_asc', label: t('Ставка: по возрастанию') },
                  { value: 'rate_km', label: t('Выгоднее за километр') }, { value: 'date_asc', label: t('Ближайшая дата') }, { value: 'weight_desc', label: t('Больше вес') }, { value: 'distance_asc', label: t('Короче маршрут') },
                ]} />
            </div>
            {/* включённый чип — светлый с галочкой, а не большая синяя кнопка */}
            {broker && kind === 'cargo' && (
              <div className="quick-filters">
                <button className={`chip-btn ${flags.includes('customs') ? 'on' : ''}`} aria-pressed={flags.includes('customs')} onClick={() => toggleFlag('customs')}>
                  {flags.includes('customs') && <Check size={15} />} {t(FLAG_L.customs)}
                </button>
              </div>
            )}
          </div>
          {hasTerms(f) && saved.data && (
            <label className={`card notify-card ${match?.notify ? 'on' : ''}`}>
              {match?.notify ? <BellRing size={18} /> : <Bell size={18} />}
              <span className="notify-text">{kind === 'cargo' ? t('Сообщать о новых грузах по этому поиску') : t('Сообщать о новых машинах по этому поиску')}</span>
              <span className="switch"><input type="checkbox" checked={!!match?.notify} onChange={(e) => notify(e.target.checked)} /></span>
            </label>
          )}
          {view === 'map' && (
            <div className="card map-card search-map">
              <div className="map-click" onClick={onMapPick} onKeyDown={onMapPick}>
                <MapView routes={mapFull ? map.routes : []} markers={mapFull ? map.markers : map.fit} height={narrow ? 320 : wide ? 560 : 420} fitKey={map.fitKey} />
              </div>
              {data?.total !== 0 && <div className="map-legend">
                <span><i className="lg-dot a" /> {t('Погрузка')}</span>
                <span><i className="lg-dot b" /> {t('Только разгрузка')}</span>
                <span><i className={`lg-line ${kind}`} /> {kind === 'cargo' ? t('Маршрут груза') : t('Маршрут транспорта')}</span>
                {data && data.total > map.shown && <span className="muted">{t('на карте первые {n}', { n: map.shown })}</span>}
              </div>}
              {selGroup ? (
                <div className="map-sel" aria-live="polite">
                  <div className="row between">
                    <b>{cityName(selGroup.id)}</b>
                    <button className="icon-btn" onClick={() => setSel(null)} aria-label={t('Закрыть')}><X size={18} /></button>
                  </div>
                  {cityRows(t('Погрузка здесь'), selGroup.from, 'from')}
                  {cityRows(t('Разгрузка здесь'), selGroup.to, 'to')}
                </div>
              ) : data?.total === 0 ? null : (
                <p className="map-tip muted small">{t('Нажмите на точку на карте — покажем объявления этого города.')}</p>
              )}
            </div>
          )}
          {res.loading && !data ? <Loading /> : res.error && !data ? <LoadError error={res.error} onRetry={res.reload} /> : (
            <div className="list">
              {narrow || faDesk
                ? data && data.items.length > 0 && <div className="card lrows">{data.items.map((l) => <ListingRow key={l.id} l={l} onChange={res.reload} />)}</div>
                : data?.items.map((l) => <ListingCard key={l.id} l={l} onChange={res.reload} hideKind />)}
              {data && data.items.length < Math.min(data.total, PAGE_MAX) && (
                <button className="btn soft" disabled={res.loading} onClick={() => setShown({ query, limit: Math.min(limit + PAGE, PAGE_MAX) })}>{t('Показать ещё')}</button>
              )}
              {data?.total === 0 && (
                <div className="card">
                  <Empty title={t('Ничего не найдено')} text={rangeErrors.length ? `${rangeErrors.join('. ')}.` : hasCity ? t('Попробуйте увеличить радиус, убрать часть условий или сохранить поиск — и вернуться позже.') : t('Попробуйте убрать часть условий или сохранить поиск — и вернуться позже.')}>
                    <button className="btn soft" onClick={() => setF({})}>{t('Сбросить фильтр')}</button>
                  </Empty>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {hint && (
        <Modal title={t('Как пользоваться фильтром')} onClose={() => setHint(false)}>
          <ul className="hint-list">
            <li><b>{t('Место погрузки и разгрузки')}.</b> {t('Начните с них — остальные поля необязательны. Пустое поле означает «любой город».')}</li>
            <li><b>{t('Радиус')}.</b> {t('Добавляет соседние города: «+100 км» от Караганды найдёт и Темиртау.')}</li>
            <li><b>{t('Промежуточный пункт')}.</b> {t('Найдёт грузы на любом отрезке пути: из первого города во второй, из второго в третий или сразу до конца.')}</li>
            <li><b>{t('Только актуальные заявки')}.</b> {t('Размещены за последние 3 дня или подняты в топ')}.</li>
            <li><b>{kind === 'truck' ? t('Транспорт по пути') : t('Грузы по пути')}.</b> {kind === 'truck' ? t('Машина найдётся, даже если ваши города — промежуточные точки её маршрута.') : t('Чтобы найти догруз, разместите транспорт — подходящие грузы появятся в рекомендациях.')}</li>
            <li><b>{t('Вес, объём, кузов, погрузка')}.</b> {t('Сужают выдачу под вашу машину или груз.')}</li>
            <li><b>{t('Сортировка')}.</b> {t('«Выгоднее за километр» ставит наверх объявления с лучшей ставкой за км; сортировка по ставке работает в одной валюте (по умолчанию — тенге).')}</li>
            <li><b>{t('Сохранить поиск')}.</b> {t('Сохраняет все условия — потом они применяются одним нажатием.')}</li>
            <li><b>{t('Колокольчик')}.</b> {t('Включите его у сохранённого поиска — и платформа сама сообщит о новом подходящем объявлении, даже на телефон.')}</li>
            {tgOn && <li><b>Telegram.</b> {t('Каждое новое объявление по сохранённому поиску придёт в Telegram отдельным сообщением с телефоном. Включается в «Изменить» у поиска.')}</li>}
          </ul>
        </Modal>
      )}
      {saveName !== null && (
        <Modal title={t('Сохранить поиск')} onClose={() => setSaveName(null)}>
          <Field label={t('Название')}><input autoFocus value={saveName} onChange={(e) => setSaveName(e.target.value)} maxLength={80} /></Field>
          <label className="switch"><input type="checkbox" checked={notifyNew} onChange={(e) => setNotifyNew(e.target.checked)} /><span>{t('Сообщать о новых объявлениях по этому поиску')}</span></label>
          <p className="muted small">{t('Уведомление придёт в уведомления Ovi и сообщением на телефон, если разрешить их в разделе «Уведомления».')} <Link to="/notifications">{t('Открыть уведомления')}</Link></p>
          {tgOn && <label className="switch"><input type="checkbox" checked={tgNew} onChange={(e) => setTgNew(e.target.checked)} /><span>{t('Присылать в Telegram каждое новое объявление с телефоном')}</span></label>}
          <p className="muted small">{t('Условий в фильтре: {n}', { n: num(active) })}</p>
          <div className="row end">
            <button className="btn ghost" onClick={() => setSaveName(null)}>{t('Отмена')}</button>
            <button className="btn primary" disabled={!saveName.trim()} onClick={async () => {
              let r: TgState | undefined;
              if (await act(async () => { r = await api<TgState>('/searches', 'POST', { kind, name: saveName, params: clean(f), notify: notifyNew, ...(tgOn && tgNew ? { tg: true } : {}) }); }, t('Поиск сохранён'))) {
                saved.reload();
                setSaveName(null);
                afterTg(r);
              }
            }}>{t('Сохранить')}</button>
          </div>
        </Modal>
      )}
      {tgConnect && (
        <Modal title={t('Подключите Telegram')} onClose={() => setTgConnect(null)}>
          <p>{t('Откройте бота Ovi в Telegram и нажмите «Поделиться номером». После этого новые объявления по поиску будут приходить в чат — каждое с телефоном.')}</p>
          <p className="muted small">{t('Нужен тот же номер, с которым вы входите в Ovi. Выключить рассылку — командой /stop в боте или здесь, у поиска.')}</p>
          <div className="row end">
            <button className="btn ghost" onClick={() => setTgConnect(null)}>{t('Позже')}</button>
            <a className="btn primary" href={tgConnect} target="_blank" rel="noopener noreferrer" onClick={() => setTgConnect(null)}><Send size={16} /> {t('Открыть Telegram')}</a>
          </div>
        </Modal>
      )}
    </div>
  );
}
