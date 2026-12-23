// Боковое меню телефона — как на привычных биржах (fa-fa и др.): кнопка «≡» слева в шапке открывает список всех разделов.
// Нижнее меню остаётся для самых частых разделов; здесь — всё остальное, в том же порядке, в каком ищут работу:
// поиск и история поиска, разместить, мои объявления, проверка компаний, справочники, инструменты.
import { ReactNode, useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  Ban, Bookmark, Briefcase, Building, Building2, Calculator, ChevronDown, FileCheck2, History, Inbox, LifeBuoy, LogOut, Mail, Megaphone, MessageSquare, Settings, Package, PhoneCall,
  PlusSquare, Route as RouteIcon, Search, ShieldCheck, Truck, X, Star } from 'lucide-react';
import { api, BODY_L, ROLE_L, t, useApp } from './core';
import { LangSwitch } from './ui';
import { track } from './analytics';

type Item = { to: string; icon: ReactNode; label: string; n?: number };

// недавние поиски хранит страница поиска (Search.tsx) под этим префиксом — показываем их здесь же
const recentOf = (kind: string): Record<string, string>[] => {
  try {
    const v = JSON.parse(localStorage.getItem(`jolda.draft.search.${kind}`) || '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];
  } catch {
    return [];
  }
};

export function SideMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { me, meta, cityName, act, setMe } = useApp();
  const loc = useLocation();
  const panel = useRef<HTMLDivElement>(null);
  const [history, setHistory] = useState(false);
  // переход по пункту закрывает меню
  useEffect(() => { onClose(); }, [loc.pathname, loc.search]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    document.documentElement.classList.add('side-open'); // фон под меню не прокручивается
    panel.current?.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', esc);
      document.documentElement.classList.remove('side-open');
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open || !me) return null;

  const role = me.user.role;
  const teamDriver = me.user.companyRole === 'driver';
  const customer = role === 'customer';
  const carrierSide = role === 'carrier' || role === 'driver';
  const recent = [
    ...recentOf('cargo').map((f) => ({ kind: 'cargo', f })),
    ...recentOf('truck').map((f) => ({ kind: 'truck', f })),
  ].slice(0, 6);
  const name = (f: Record<string, string>) => `${f.from ? cityName(f.from) : t('Любой город')} → ${f.to ? cityName(f.to) : t('Любой город')}`;
  // под маршрутом мелко — остальные условия: «Тент · 0–22 т»; иначе два поиска по одному маршруту не различить
  const rest = (f: Record<string, string>) => [
    f.body ? t(BODY_L[f.body] || f.body) : '',
    f.wMin || f.wMax ? `${f.wMin || 0}–${f.wMax || '…'} ${t('т')}` : '',
    f.vMin || f.vMax ? `${f.vMin || 0}–${f.vMax || '…'} ${t('м³')}` : '',
  ].filter(Boolean).join(' · ');

  const broker = role === 'broker';
  // водитель из команды: первым — его рейс (на сайте это главная)
  const search: Item[] = teamDriver ? [{ to: '/', icon: <Truck size={20} />, label: t('Мой рейс') }] : broker
    ? [{ to: '/search/cargo?flags=customs&intl=1', icon: <FileCheck2 size={20} />, label: t('Грузы, где нужен брокер') }, { to: '/search/cargo', icon: <Search size={20} />, label: t('Найти груз') }, { to: '/search/truck', icon: <Search size={20} />, label: t('Найти транспорт') }]
    : customer
    ? [{ to: '/search/truck', icon: <Search size={20} />, label: t('Найти транспорт') }, { to: '/search/cargo', icon: <Search size={20} />, label: t('Найти груз') }]
    : [{ to: '/search/cargo', icon: <Search size={20} />, label: t('Найти груз') }, { to: '/search/truck', icon: <Search size={20} />, label: t('Найти транспорт') }];
  const post: Item[] = teamDriver ? [] : [
    ...(carrierSide ? [] : [{ to: '/my/cargo/new', icon: <PlusSquare size={20} />, label: t('Разместить груз') }]),
    { to: '/my/cargo/new?parcel=1', icon: <Mail size={20} />, label: t('Отправить посылку') },
    ...(customer || broker ? [] : [{ to: '/my/truck/new', icon: <PlusSquare size={20} />, label: t('Разместить транспорт') }]),
    ...(carrierSide ? [] : [{ to: '/my/cargo', icon: <Package size={20} />, label: t('Мои грузы') }]),
    ...(broker ? [{ to: '/services?cat=mine', icon: <Megaphone size={20} />, label: t('Моя карточка услуг') }] : []),
    ...(customer || broker ? [] : [{ to: '/my/truck', icon: <Truck size={20} />, label: t('Мои машины') }]),
    { to: '/marked', icon: <Bookmark size={20} />, label: t('Отмеченные') },
  ];
  const work: Item[] = [
    // в классическом виде нижнего меню нет — сообщения и отклики открываются отсюда
    ...(teamDriver ? [] : [{ to: '/cabinet/messages', icon: <MessageSquare size={20} />, label: t('Сообщения'), n: me.counters.unread }]),
    ...(teamDriver ? [] : [{ to: '/cabinet/responses', icon: <Inbox size={20} />, label: t('Отклики'), n: me.counters.responses }]),
    { to: '/cabinet/trips', icon: <RouteIcon size={20} />, label: teamDriver ? t('Все рейсы') : t('Рейсы'), n: me.counters.trips },
    { to: '/jobs', icon: <Briefcase size={20} />, label: t('Работа') },
  ];
  const check: Item[] = [
    { to: '/cabinet/catalog', icon: <ShieldCheck size={20} />, label: t('Проверка компаний') },
    ...(teamDriver ? [] : [{ to: '/reviews', icon: <Star size={20} />, label: t('Отзывы') }]),
    ...(teamDriver ? [] : [{ to: '/cabinet/blacklist', icon: <Ban size={20} />, label: t('Чёрный список') }]),
    { to: '/helplist', icon: <PhoneCall size={20} />, label: t('Полезные телефоны') },
  ];
  const tools: Item[] = [
    { to: '/tools', icon: <Calculator size={20} />, label: t('Инструменты') },
    ...(teamDriver ? [] : [{ to: '/services', icon: <Megaphone size={20} />, label: t('Услуги: перегон, сопровождение, брокеры') }]),
    ...(meta.stats.shippers > 0 || me.user.isAdmin ? [{ to: '/shippers', icon: <Building size={20} />, label: t('Заказчики') }] : []),
    { to: '/cabinet', icon: <Building2 size={20} />, label: t('Кабинет') },
    { to: '/cabinet/settings', icon: <Settings size={20} />, label: t('Настройки') },
    { to: '/help', icon: <LifeBuoy size={20} />, label: t('Помощь') },
  ];
  // пункт со ссылкой с параметрами (?kind=…, ?parcel=1) подсвечивается, только когда совпадает и адрес, и параметры
  const isOn = (to: string) => {
    const [path, q] = to.split('?');
    return loc.pathname === path && (q ? loc.search === `?${q}` : !loc.search || (path.startsWith('/search') && !search.some((x) => x.to === loc.pathname + loc.search)));
  };
  const group = (items: Item[]) => items.length > 0 && (
    <div className="side-group">
      {items.map((x) => (
        <NavLink key={x.to} to={x.to} className={() => `side-item ${isOn(x.to) ? 'on' : ''}`} aria-current={isOn(x.to) ? 'page' : undefined}>
          {x.icon}<span className="grow">{x.label}</span>{!!x.n && <span className="badge inline">{x.n}</span>}
        </NavLink>
      ))}
    </div>
  );

  return (
    <div className="side-wrap">
      <div className="side-backdrop" onClick={onClose} aria-hidden="true" />
      <nav className="side" ref={panel} aria-label={t('Меню')} role="dialog" aria-modal="true">
        <div className="side-head">
          <Link to="/cabinet" className="side-me">
            <b>{me.user.name}</b>
            <span>{me.company.name} · {t(ROLE_L[role] || role)}</span>
          </Link>
          <button type="button" className="icon-btn side-close" onClick={onClose} aria-label={t('Закрыть')}><X size={22} /></button>
        </div>
        <div className="side-body">
          {group(search)}
          {recent.length > 0 && !teamDriver && (
            <div className="side-group">
              <button type="button" className="side-item" onClick={() => setHistory(!history)} aria-expanded={history}>
                <History size={20} /><span className="grow">{t('История поиска')}</span><ChevronDown size={18} className={history ? 'flip' : ''} />
              </button>
              {history && recent.map((r, i) => (
                <Link key={i} to={`/search/${r.kind}?${new URLSearchParams(r.f)}`} className="side-sub">
                  <span>{name(r.f)}</span>
                  <small>{[r.kind === 'cargo' ? t('Грузы') : t('Транспорт'), rest(r.f)].filter(Boolean).join(' · ')}</small>
                </Link>
              ))}
            </div>
          )}
          {group(post)}
          {group(work)}
          {group(check)}
          {group(tools)}
          <div className="side-foot">
            <LangSwitch />
            <button type="button" className="btn ghost danger" onClick={() => confirm(t('Выйти из аккаунта?')) && act(async () => { await api('/auth/logout', 'POST', {}); setMe(null); })}>
              <LogOut size={16} /> {t('Выйти из аккаунта')}
            </button>
          </div>
        </div>
      </nav>
    </div>
  );
}

/** Переключатель — только в настройках (из шапки и «≡» убран 20.12.2026). Вид сайта: «Классический» — как на fa-fa (на телефоне сразу поиск и «≡», на компьютере синее меню и выдача строками), «Современный» — с главной и нижним меню. */
export function ViewSwitch() {
  const { me, setMe, act } = useApp();
  const cur = uiOf(me?.user.settings);
  const pick = (ui: 'classic' | 'modern') => ui !== cur && act(async () => {
    setMe(await api('/me', 'PATCH', { settings: { ui } }));
    track('View Switched', { to: ui });
  });
  return (
    <div className="view-switch" role="group" aria-label={t('Вид сайта')}>
      <div className="lang">
        <button type="button" className={cur === 'classic' ? 'on' : ''} aria-pressed={cur === 'classic'} onClick={() => pick('classic')}>{t('Классический')}</button>
        <button type="button" className={cur === 'modern' ? 'on' : ''} aria-pressed={cur === 'modern'} onClick={() => pick('modern')}>{t('Современный')}</button>
      </div>
    </div>
  );
}

/** Выбранный вид; по умолчанию — классический (к нему привыкли пользователи fa-fa). */
export const uiOf = (s?: Record<string, any>): 'classic' | 'modern' => (s?.ui === 'modern' ? 'modern' : 'classic');
