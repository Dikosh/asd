import { Component, lazy, ReactNode, StrictMode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, BrowserRouter, Navigate, NavLink, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { Bell, Bookmark, Briefcase, Building, Building2, Calculator, Megaphone, ChevronDown, Home as HomeIcon, Inbox, LifeBuoy, MessageSquare, Package, Route as RouteIcon, Search as SearchIcon, Truck, UserRound, Ban, Sparkles, Menu as MenuIcon, PhoneCall, Star, FileCheck2 } from 'lucide-react';
import './styles.css';
import { api, AppCtx, City, claimDrafts, clearDrafts, connectEvents, Ctx, getLang, Lang, loadLang, Me, Meta, placeName, storeLang, t, Trip, useApp, useEvent, visibleMeta } from './core';
import { registerWorker } from './push';
import { SideMenu, uiOf } from './sidemenu';
import { Empty, Loading, Logo, LangSwitch, Modal, StarPick } from './ui';
import AuthPage from './pages/Auth';
import HomePage from './pages/Home';
import MyListings, { ListingForm } from './pages/MyListings';
import SearchPage from './pages/Search';
import ListingPage from './pages/ListingPage';
import Cabinet from './pages/Cabinet';
import TripPage, { DrivePage, PublicTrack, sharesFromThisDevice, TripBeacon } from './pages/TripPage';
import NotificationsPage from './pages/Notifications';
import { analyticsUser, initAnalytics, trackScreen } from './analytics';
// редкие страницы грузятся отдельными файлами, когда их открыли: первый экран на слабой связи легче
const MarkedPage = lazy(() => import('./pages/Marked'));
const CompanyPage = lazy(() => import('./pages/CompanyPage'));
const JobsPage = lazy(() => import('./pages/Jobs'));
const RelocationPage = lazy(() => import('./pages/Relocation'));
const RelocationForm = lazy(() => import('./pages/Relocation').then((m) => ({ default: m.RelocationForm })));
const ServicesPage = lazy(() => import('./pages/Services'));
const ShippersPage = lazy(() => import('./pages/Shippers'));
const HelplistPage = lazy(() => import('./pages/Helplist'));
const ToolsPage = lazy(() => import('./pages/Tools'));
const HelpPage = lazy(() => import('./pages/Help'));
const DeleteAccountPage = lazy(() => import('./pages/Help').then((m) => ({ default: m.DeleteAccountPage })));
const PrivacyPage = lazy(() => import('./pages/Help').then((m) => ({ default: m.PrivacyPage })));
const PublicHelp = lazy(() => import('./pages/Help').then((m) => ({ default: m.PublicHelp })));
const RulesPage = lazy(() => import('./pages/Help').then((m) => ({ default: m.RulesPage })));
const TripDoc = lazy(() => import('./pages/TripDoc'));
const ReviewsPage = lazy(() => import('./pages/Reviews'));
// помощник-чат (server/assistant.js) грузится, когда его открыли
const AssistantPanel = lazy(() => import('./assistant'));

/** Платформа требует отзыв после завершения рейса: три дня можно отложить, потом без отзыва работа блокируется. */
const REVIEW_GRACE_MS = 72 * 3600_000;
function ReviewGate() {
  const { me, reloadMe, act, routeName } = useApp();
  const [rating, setRating] = useState(0);
  const [text, setText] = useState('');
  const [later, setLater] = useState<number[]>([]);
  // окно можно закрыть всегда — искать и смотреть никто не мешает; после трёх дней без отзыва сервер не даёт размещать
  // объявления и откликаться, а окно возвращается при следующем заходе на сайт
  const p = me?.pendingReviews.find((r) => !later.includes(r.tripId));
  const loc = useLocation();
  // на странице того же рейса отзыв оставляют в его карточке; на остальных страницах окно показывается всегда
  if (!p || loc.pathname.startsWith(`/trip/${p.tripId}`) || loc.pathname.startsWith('/d/') || loc.pathname.startsWith('/t/')) return null;
  const canDefer = Date.now() - Date.parse(p.finishedAt) < REVIEW_GRACE_MS;
  return (
    <Modal title={t('Как прошёл рейс?')} onClose={() => setLater((x) => [...x, p.tripId])}>
      {/* о каком рейсе речь — окно может появиться поверх другого, ещё идущего рейса */}
      <p className="muted small">{t('Рейс №{n}', { n: p.tripId })}{p.points?.length ? ` · ${routeName(p.points)}` : ''}</p>
      <p><b>{t('Оцените компанию «{name}»', { name: p.companyName })}</b></p>
      <StarPick value={rating} onChange={setRating} />
      <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Комментарий — по желанию')} maxLength={1000} />
      <button
        className="btn primary block"
        disabled={!rating}
        onClick={async () => {
          if (await act(() => api(`/trips/${p.tripId}/review`, 'POST', { rating, text }), t('Спасибо за отзыв!'))) {
            setRating(0);
            setText('');
            await reloadMe();
          }
        }}
      >
        {t('Отправить отзыв')}
      </button>
      <button className="btn ghost block" onClick={() => setLater((x) => [...x, p.tripId])}>{t('Позже')}</button>
      <p className="muted small center">{canDefer ? t('Можно отложить: без отзыва работа заблокируется через три дня после рейса.') : t('Без отзыва нельзя размещать объявления и откликаться.')}</p>
    </Modal>
  );
}

/** Передача GPS-позиции: только для рейсов, включённых на этом устройстве (телефон в машине, а не компьютер в офисе). */
function GpsBeacon() {
  const { me } = useApp();
  const [trips, setTrips] = useState<Trip[]>([]);
  const [, bump] = useState(0);
  const load = useCallback(() => api<Trip[]>('/trips').then(setTrips).catch(() => {}), []);
  useEffect(() => { load(); }, [load, me?.counters.trips]);
  useEvent('trip', load);
  useEffect(() => {
    const on = () => bump((x) => x + 1);
    window.addEventListener('gps-device', on);
    return () => window.removeEventListener('gps-device', on);
  }, []);
  const mine = trips.filter((x) => x.status === 'active' && x.shareGps && x.myRole === 'carrier' && sharesFromThisDevice(x.id));
  return <>{mine.map((x) => <TripBeacon key={x.id} tripId={x.id} />)}</>;
}

/** ТТН и путевой лист убраны (20.12.2026) — старые ссылки ведут на заявку на перевозку. */
function ToTripDoc() {
  return <Navigate to={`/trip/${useParams().id}/doc`} replace />;
}

function Layout() {
  const { me, reloadMe, meta } = useApp();
  const { toast } = useApp();
  useEvent('message read response trip logout', () => { reloadMe(); });
  const { routeName } = useApp();
  useEvent('notify', (n) => {
    reloadMe();
    toast(t(n.title, Object.fromEntries(Object.entries(n.vars || {}).map(([k, v]) => [k, Array.isArray(v) ? routeName(v as string[]) : (v as string)]))));
  });
  useEffect(() => { registerWorker(); }, []);
  const loc = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0); // в новых браузерах возвращает Promise — эффект не должен его возвращать
  }, [loc.pathname]);
  const role = me!.user.role;
  const mineKind = role === 'carrier' || role === 'driver' ? 'truck' : 'cargo';
  // водитель из команды не размещает объявления и не ищет грузы — у него рейсы, работа и помощь
  const teamDriver = me!.user.companyRole === 'driver';
  // нижнее меню телефона — по роли и с теми же названиями, что в приложении (jolda_app/lib/features/shell/tabs.dart);
  // кабинет у ролей без «Ещё» открывается значком профиля в шапке
  type Tab = { to: string; icon: ReactNode; label: string; end?: boolean; match?: string; n?: number };
  const home: Tab = { to: '/', icon: <HomeIcon size={20} />, label: t('Главная'), end: true };
  const messagesTab: Tab = { to: '/cabinet/messages', icon: <MessageSquare size={20} />, label: t('Сообщения'), n: me!.counters.unread };
  const tripsTab: Tab = { to: '/cabinet/trips', icon: <RouteIcon size={20} />, label: t('Рейсы'), n: me!.counters.trips, match: '/trip/' };
  const moreTab: Tab = { to: '/cabinet', icon: <UserRound size={20} />, label: t('Кабинет'), match: '/cabinet' };
  const findCargo: Tab = { to: '/search/cargo', icon: <SearchIcon size={20} />, label: t('Найти груз'), match: '/search' };
  const tabs: Tab[] = teamDriver ? [
    { ...home, label: t('Мой рейс') },
    // «Все рейсы», чтобы не путать с «Мой рейс» на главной
    { to: '/cabinet/trips', icon: <RouteIcon size={20} />, label: t('Все рейсы'), n: me!.counters.trips, match: '/trip/' },
    { to: '/jobs', icon: <Briefcase size={20} />, label: t('Работа') },
    { to: '/help', icon: <LifeBuoy size={20} />, label: t('Помощь') },
    moreTab,
  ] : role === 'customer' ? [home, { to: '/my/cargo', match: '/my', icon: <Package size={20} />, label: t('Мои грузы') }, { to: '/search/truck', match: '/search', icon: <Truck size={20} />, label: t('Транспорт') }, messagesTab, tripsTab]
    : role === 'carrier' ? [home, findCargo, { to: '/my/truck', match: '/my', icon: <Truck size={20} />, label: t('Машины') }, messagesTab, tripsTab]
    : role === 'logist' ? [home, { ...findCargo, label: t('Поиск') }, { to: '/my/cargo', match: '/my', icon: <Package size={20} />, label: t('Объявления') }, messagesTab, tripsTab]
    : role === 'broker' ? [home, findCargo, { to: '/cabinet/responses', icon: <Inbox size={20} />, label: t('Отклики'), n: me!.counters.responses }, messagesTab, moreTab]
    : role === 'driver' ? [home, findCargo, messagesTab, { ...tripsTab, label: t('Мои рейсы') }, moreTab]
    : [home, { to: `/my/${mineKind}`, match: '/my', icon: <Package size={20} />, label: t('Объявления') }, findCargo, messagesTab, tripsTab];
  const tabOn = (n: Tab, isActive: boolean) => {
    if (n.to === '/cabinet') return isActive && !tabs.some((x) => x !== n && x.to.startsWith('/cabinet/') && loc.pathname.startsWith(x.to));
    return isActive || (!!n.match && loc.pathname.startsWith(n.match));
  };
  const messagesInTabs = tabs.includes(messagesTab);
  // классический вид (как fa-fa): на телефоне сразу поиск, нижнего меню нет — всё в «≡»
  const classic = uiOf(me!.user.settings) === 'classic';
  const phone = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches;
  useEffect(() => {
    document.documentElement.classList.toggle('classic', classic);
  }, [classic]);
  const classicHome = classic && phone && !teamDriver;
  // классический вид на компьютере — меню fa-fa.kz: синяя полоса с главными разделами, остальное в «Ещё»
  const faDesk = classic && !phone && !teamDriver;
  const faItems: Tab[] = [
    { to: '/cabinet', icon: null, label: t('Кабинет'), end: true },
    { to: '/my/cargo', icon: null, label: `+ ${t('Мои грузы')}` },
    // таможенный брокер транспорт не размещает: пункта «Мои машины» у него нет
    ...(role === 'broker' ? [] : [{ to: '/my/truck', icon: null, label: `+ ${t('Мои машины')}` }]),
    { to: '/search/cargo', icon: null, label: t('Найти груз') },
    { to: '/search/truck', icon: null, label: t('Найти транспорт') },
    { to: '/marked', icon: null, label: t('Отмеченные') },
  ];
  const faMore = [
    { to: '/', icon: <HomeIcon size={17} />, label: t('Главная') },
    { to: '/cabinet/trips', icon: <RouteIcon size={17} />, label: t('Рейсы') },
    { to: '/jobs', icon: <Briefcase size={17} />, label: t('Работа') },
  ];
  // верхнее меню компьютера — те же разделы и названия, что внизу на телефоне; сообщения и кабинет — значками справа.
  // Второй вид поиска открывается переключателем «Найти груз / Найти транспорт» на странице поиска
  const nav: Tab[] = [
    ...tabs.filter((x) => x !== messagesTab && x !== moreTab),
    ...(tabs.some((x) => x.to === '/jobs') ? [] : [{ to: '/jobs', icon: <Briefcase size={20} />, label: t('Работа') }]),
  ];
  // остальные разделы собраны в одно меню, чтобы шапка не переполнялась на любом языке
  const more = [
    ...(role === 'broker' ? [
      { to: '/search/cargo?flags=customs&intl=1', icon: <FileCheck2 size={17} />, label: t('Грузы, где нужен брокер') },
      { to: '/services?cat=mine', icon: <Megaphone size={17} />, label: t('Моя карточка услуг') },
    ] : []),
    { to: '/services', icon: <Megaphone size={17} />, label: t('Услуги: перегон, сопровождение, брокеры') },
    // раздел «Заказчики» появляется, когда администратор добавит первую компанию
    ...(meta.stats.shippers > 0 || me!.user.isAdmin ? [{ to: '/shippers', icon: <Building size={17} />, label: t('Заказчики') }] : []),
    { to: '/tools', icon: <Calculator size={17} />, label: t('Инструменты') },
    { to: '/cabinet/catalog', icon: <Building2 size={17} />, label: t('Проверка компаний') },
    { to: '/marked', icon: <Bookmark size={17} />, label: t('Отмеченные') },
    { to: '/reviews', icon: <Star size={17} />, label: t('Отзывы') },
    { to: '/helplist', icon: <PhoneCall size={17} />, label: t('Полезные телефоны') },
    { to: '/help', icon: <LifeBuoy size={17} />, label: t('Помощь') },
    // водителю из команды объявления и ставки закрыты, поэтому разделов с ними в меню нет
  ].filter((m) => !teamDriver || !['/marked', '/reviews', '/services'].includes(m.to));
  // пункт с параметрами («Грузы, где нужен брокер») подсвечивается, только когда совпали и они
  const menuOn = (to: string) => ({ isActive }: { isActive: boolean }) => (isActive && (!to.includes('?') || to.endsWith(loc.search || '?')) ? 'active' : '');
  const [menu, setMenu] = useState(false);
  const [side, setSide] = useState(false); // боковое меню телефона
  const [chat, setChat] = useState(false);
  const menuBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setMenu(false);
  }, [loc.pathname]);
  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => !menuBox.current?.contains(e.target as Node) && setMenu(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [menu]);
  return (
    <div className={`app ${chat ? 'chat-open' : ''} ${faDesk ? 'fa-desk' : ''}`}>
      <header className="topbar">
        <div className="topbar-in">
          {/* «≡» — все разделы в боковом меню, как на привычных биржах; на компьютере их показывает верхнее меню */}
          <button type="button" className="icon-btn side-btn only-s" onClick={() => setSide(true)} aria-label={t('Меню')} aria-expanded={side}>
            <MenuIcon size={24} />
          </button>
          <NavLink to="/" aria-label="Ovi"><Logo /></NavLink>
          {faDesk && <span className="fa-tag">{t('Биржа грузоперевозок')}</span>}
          {!faDesk && <nav className="topnav">
            {nav.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (isActive || (n.match && loc.pathname.startsWith(n.match)) ? 'on' : '')}>
                {n.label}
              </NavLink>
            ))}
            <div className="menu-wrap" ref={menuBox}>
              <button className={`nav-more ${more.some((m) => loc.pathname.startsWith(m.to)) ? 'on' : ''}`} onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu}>
                {t('Ещё')} <ChevronDown size={15} />
              </button>
              {menu && (
                <div className="menu down" role="menu">
                  {more.map((m) => (
                    <NavLink key={m.to} to={m.to} role="menuitem" className={menuOn(m.to)}>{m.icon} {m.label}</NavLink>
                  ))}
                </div>
              )}
            </div>
          </nav>}
          <div className="topbar-right">
            <span className="hide-s lang-top"><LangSwitch /></span>
            {meta.chat && !teamDriver && (
              <button type="button" className={`ast-btn ${chat ? 'on' : ''}`} onClick={() => setChat(!chat)} aria-expanded={chat} aria-label={t('Помощник')} title={t('Помощник')}>
                <Sparkles size={18} />
                <span className="hide-s">{t('Помощник')}</span>
              </button>
            )}
            <NavLink to="/notifications" className="icon-btn" aria-label={t('Уведомления')} title={t('Уведомления')}>
              <Bell size={20} />
              {me!.counters.notifications > 0 && <span className="badge">{me!.counters.notifications}</span>}
            </NavLink>
            {/* на телефоне сообщения — во вкладке нижнего меню, второй значок со счётчиком не нужен */}
            {!teamDriver && (
              <NavLink to="/cabinet/messages" className={`icon-btn ${messagesInTabs && !classic ? 'hide-s' : ''}`} aria-label={t('Сообщения')} title={t('Сообщения')}>
                <MessageSquare size={20} />
                {me!.counters.unread > 0 && <span className="badge">{me!.counters.unread}</span>}
              </NavLink>
            )}
            {/* одно событие — один счётчик: новый отклик уже виден в уведомлениях и в «Откликах» кабинета */}
            <NavLink to="/cabinet" end className="user-chip" aria-label={t('Кабинет')} title={t('Кабинет')}>
              <UserRound size={18} />
              <span className="hide-s">{me!.user.name.split(' ')[0]}</span>
            </NavLink>
          </div>
        </div>
        {faDesk && (
          <nav className="fa-menu" aria-label={t('Меню')}>
            {faItems.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (isActive ? 'on' : '')}>{n.label}</NavLink>
            ))}
            <div className="menu-wrap" ref={menuBox}>
              <button className={`nav-more ${[...faMore, ...more].some((m) => m.to !== '/' && m.to !== '/marked' && loc.pathname.startsWith(m.to)) ? 'on' : ''}`} onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu}>
                {t('Ещё')} <ChevronDown size={15} />
              </button>
              {menu && (
                <div className="menu down" role="menu">
                  {[...faMore, ...more.filter((m) => m.to !== '/marked')].map((m) => (
                    <NavLink key={m.to} to={m.to} end={m.to === '/'} role="menuitem" className={menuOn(m.to)}>{m.icon} {m.label}</NavLink>
                  ))}
                </div>
              )}
            </div>
          </nav>
        )}
      </header>
      <SideMenu open={side} onClose={() => setSide(false)} />
      <main className="content">
        {me!.company.banned && (
          <Link to="/help/support" className="banner bad ban-banner">
            <Ban size={20} />
            <div><b>{t('Компания заблокирована модератором')}</b><span>{me!.company.banReason ? `${t('Причина')}: ${me!.company.banReason}. ` : ''}{t('Размещать объявления и откликаться нельзя. Не согласны — напишите в поддержку.')}</span></div>
          </Link>
        )}
        <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={classicHome ? <Navigate to={role === 'customer' ? '/search/truck' : '/search/cargo'} replace /> : <HomePage />} />
          <Route path="/my/:kind" element={<MyListings />} />
          <Route path="/my/:kind/new" element={<ListingForm />} />
          <Route path="/my/:kind/:id/edit" element={<ListingForm />} />
          <Route path="/search/:kind" element={<SearchPage />} />
          <Route path="/listing/:id" element={<ListingPage />} />
          <Route path="/marked" element={<MarkedPage />} />
          <Route path="/reviews" element={<ReviewsPage />} />
          <Route path="/jobs" element={<JobsPage />} />
          <Route path="/relocation" element={<RelocationPage />} />
          <Route path="/services" element={<ServicesPage />} />
          <Route path="/shippers" element={<ShippersPage />} />
          <Route path="/helplist" element={<HelplistPage />} />
          <Route path="/relocation/new" element={<RelocationForm />} />
          <Route path="/relocation/:id/edit" element={<RelocationForm />} />
          <Route path="/cabinet" element={<Cabinet />} />
          <Route path="/cabinet/:tab" element={<Cabinet />} />
          <Route path="/cabinet/:tab/:id" element={<Cabinet />} />
          <Route path="/tools" element={<ToolsPage />} />
          <Route path="/tools/:tab" element={<ToolsPage />} />
          {/* раздел «Цены» убран (20.12.2026) — старые ссылки ведут на главную */}
          <Route path="/prices" element={<Navigate to="/" replace />} />
          <Route path="/help" element={<HelpPage />} />
          <Route path="/help/:tab" element={<HelpPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/trip/:id" element={<TripPage />} />
          <Route path="/trip/:id/doc" element={<TripDoc />} />
          <Route path="/trip/:id/ttn" element={<ToTripDoc />} />
          <Route path="/trip/:id/waybill" element={<ToTripDoc />} />
          <Route path="/company/:id" element={<CompanyPage />} />
          {/* несуществующий адрес — честная страница «не найдено», а не молчаливый переход на главную */}
          <Route path="*" element={<div className="card"><Empty title={t('Страница не найдена')} text={t('Возможно, ссылка устарела или в ней опечатка.')}><Link to="/" className="btn soft">{t('На главную')}</Link></Empty></div>} />
        </Routes>
        </Suspense>
      </main>
      {!classic && <nav className="bottomnav">
        {tabs.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (tabOn(n, isActive) ? 'on' : '')}
            aria-label={n.n ? `${n.label}: ${n.n}` : undefined}>
            {n.icon}
            <span>{n.label}</span>
            {!!n.n && <span className="badge" aria-hidden="true">{n.n > 99 ? '99+' : n.n}</span>}
          </NavLink>
        ))}
      </nav>}
      {chat && <Suspense fallback={null}><AssistantPanel onClose={() => setChat(false)} /></Suspense>}
      <ReviewGate />
      <GpsBeacon />
    </div>
  );
}

/** Просмотр экрана — в аналитику шаблоном адреса (web/src/analytics.ts). */
function ScreenTracker() {
  const loc = useLocation();
  useEffect(() => trackScreen(loc.pathname), [loc.pathname]);
  return null;
}

function App() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [cities, setCities] = useState<City[]>([]);
  const [me, setMeState] = useState<Me | null | undefined>(undefined);
  const [lang, setLangState] = useState<Lang>(getLang());
  const [dictVer, setDictVer] = useState(0);
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: string }[]>([]);
  const [fatal, setFatal] = useState('');
  const seq = useRef(0);

  useEffect(() => {
    storeLang(lang);
    // словарь выбранного языка грузится вместе с данными; не загрузился — сайт откроется по-русски
    Promise.all([api<Meta>('/meta'), api<Me | null>('/me'), api<any[][]>('/places'), loadLang(lang).catch(() => {})])
      .then(([m, u, rows]) => {
        setCities(rows.map(([id, ru, kz, en, country, lat, lon, region, zh]) => ({ id, ru, kz, en, zh: zh || en, country, lat, lon, region })));
        initAnalytics(m.amplitude, m.amplitudeEnv);
        setMeta(visibleMeta(m));
        setMeState(u);
      })
      .catch((e) => setFatal(e.message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const logged = !!me;
  useEffect(() => {
    connectEvents(logged);
    return () => connectEvents(false);
  }, [logged]);
  // вышел (сам, с другого устройства или аккаунт удалён) — черновики объявлений на этом компьютере стираются
  const wasLogged = useRef(false);
  useEffect(() => {
    if (wasLogged.current && me === null) clearDrafts();
    if (me) claimDrafts(me.user.id);
    if (me !== undefined) wasLogged.current = !!me;
  }, [me]);
  // аналитика: кто вошёл и его свойства для разрезов (роль, вид, язык); вышел — анонимное устройство
  const meKey = me ? `${me.user.id}:${me.user.role}:${me.user.companyRole}:${me.company.verified}:${me.company.pro}:${me.user.settings?.ui}` : String(me);
  useEffect(() => {
    if (me !== undefined) analyticsUser(me, lang);
  }, [meKey, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  // Уведомления сервер пишет на языке из настроек человека. Язык, выбранный до входа, он не знает,
  // поэтому после входа (и при каждой смене языка) сообщаем его серверу.
  const myId = me?.user.id;
  useEffect(() => {
    if (me && me.user.settings?.lang !== lang) api<Me>('/me', 'PATCH', { settings: { lang } }).then((u) => setMeState((cur) => (cur ? u : cur))).catch(() => {});
  }, [myId, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  const ctx = useMemo<AppCtx | null>(() => {
    if (!meta || me === undefined) return null;
    const byId = new Map(cities.map((c) => [c.id, c]));
    const cityName = (id: string | null | undefined) => {
      const c = id ? byId.get(id) : undefined;
      return c ? placeName(c) : '—';
    };
    const toast = (text: string, kind: 'ok' | 'error' = 'ok') => {
      const id = ++seq.current;
      // одинаковые подряд не копим, на экране не больше трёх
      // новое сообщение вытесняет прежние: старая ошибка не висит рядом со свежим «Сохранено»
      setToasts((x) => [...x.filter((y) => y.text !== text && y.kind === kind && kind === 'error'), { id, text, kind }].slice(-2));
      // ошибку дольше видно: её надо успеть прочитать и понять, что делать
      setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), kind === 'error' ? 7000 : 3800);
    };
    return {
      me, meta, lang, cities,
      setLang: (l) => {
        // словарь нового языка догружается; не удалось (сайт обновился, старого файла уже нет) — страница перезагружается с ним
        loadLang(l).then(() => {
          storeLang(l);
          setLangState(l);
          // язык тот же, а словарь догрузился только сейчас (при запуске не удалось) — перерисовать всё равно нужно
          setDictVer((n) => n + 1);
        }, () => {
          storeLang(l);
          location.reload();
        });
      },
      setMe: setMeState,
      reloadMe: async () => setMeState(await api<Me | null>('/me')),
      city: (id) => (id ? byId.get(id) : undefined),
      cityName,
      routeName: (points) => points.map(cityName).join(' → '),
      toast,
      act: async (fn, okText) => {
        try {
          await fn();
          if (okText) toast(okText);
          return true;
        } catch (e: any) {
          toast(t(e.message), 'error');
          return false;
        }
      },
    };
  }, [meta, me, lang, cities, dictVer]);

  if (fatal) return <div className="splash"><Logo /><p>{t('Не удалось связаться с сервером')}: {fatal}</p></div>;
  if (!ctx) return <div className="splash"><Logo /><Loading /></div>;
  return (
    <Ctx.Provider value={ctx}>
      <div key={lang} className="root">
        <ScreenTracker />
        <Suspense fallback={<div className="splash"><Logo /><Loading /></div>}>
        <Routes>
          <Route path="/t/:token" element={<PublicTrack />} />
          <Route path="/d/:token" element={<DrivePage />} />
          <Route path="/rules" element={<RulesPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/delete-account" element={<DeleteAccountPage />} />
          {/* справка открывается и без входа: вопросы, безопасность и правила нужны до регистрации */}
          {!ctx.me && <Route path="/help" element={<PublicHelp />} />}
          {!ctx.me && <Route path="/help/:tab" element={<PublicHelp />} />}
          <Route path="*" element={ctx.me ? <Layout /> : <AuthPage />} />
        </Routes>
        </Suspense>
      </div>
      <div className="toasts" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} className={`toast ${x.kind}`} role={x.kind === 'error' ? 'alert' : undefined} onClick={() => setToasts((y) => y.filter((z) => z.id !== x.id))}>{x.text}</div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

/** Ошибка в одном экране не должна превращать весь сайт в белую страницу: показываем понятный экран и путь назад. */
class Safety extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown) {
    console.error('[screen]', e);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="splash">
        <Logo />
        <p>{t('Что-то пошло не так. Обновите страницу — если не поможет, напишите в поддержку.')}</p>
        <div className="row wrap">
          <button className="btn primary" onClick={() => location.reload()}>{t('Обновить страницу')}</button>
          <a className="btn ghost" href="/">{t('На главную')}</a>
        </div>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Safety>
        <App />
      </Safety>
    </BrowserRouter>
  </StrictMode>,
);
