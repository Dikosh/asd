// Карточка объявления и общие части для грузов и транспорта.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight, Ban, Bookmark, BookmarkCheck, Check, EyeOff, Eye, ExternalLink, FileCheck2, Flag, Globe2, Handshake, MessageCircle, MoreHorizontal, Phone, Share2, StickyNote,
  TriangleAlert, X, Zap,
  ShieldCheck,
} from 'lucide-react';
import { api, BODY_L, CARGO_L, Company, FLAG_L, fmtDates, fmtWhen, KIND_L, licenseLabel, Listing, LOADING_L, money, num, PAY_L, RELOC_VEHICLE_L, ROLE_L, t, useApp, waLink } from './core';
import { CompanyBadge, Field, Modal, Select } from './ui';

/** Маршрут точками сверху вниз: погрузка — синий кружок, выгрузка — красная точка, промежуточные — серые. */
export function RouteDots({ points }: { points: string[] }) {
  const { cityName } = useApp();
  return (
    <ol className="rdots">
      {points.map((p, i) => (
        <li key={i} className={i === 0 ? 'first' : i === points.length - 1 ? 'last' : 'via'}>{cityName(p)}</li>
      ))}
    </ol>
  );
}

export function RouteTitle({ points }: { points: string[] }) {
  const { cityName } = useApp();
  return (
    <span className="route">
      {points.map((p, i) => (
        <span key={i} className={i > 0 && i < points.length - 1 ? 'via' : ''}>
          {i > 0 && <ArrowRight size={15} />}
          {cityName(p)}
        </span>
      ))}
    </span>
  );
}

export function SpecChips({ l, hideCustoms }: { l: Pick<Listing, 'kind' | 'cargoType' | 'bodyType' | 'weight' | 'volume' | 'loading' | 'brand'> & Partial<Pick<Listing, 'adrClass' | 'flags' | 'vehicleKind' | 'licenses'>>; hideCustoms?: boolean }) {
  return (
    <div className="chips">
      {l.kind === 'relocation' && l.vehicleKind && <span className="chip">{t(RELOC_VEHICLE_L[l.vehicleKind])}</span>}
      {l.kind !== 'cargo' && l.brand && <span className="chip">{l.brand}</span>}
      {l.kind === 'relocation' && l.licenses && l.licenses.length > 0 && <span className="chip">{t('Права: {list}', { list: l.licenses.map(licenseLabel).join(', ') })}</span>}
      {l.cargoType && <span className="chip">{t(CARGO_L[l.cargoType])}</span>}
      {l.bodyType && <span className="chip">{t(BODY_L[l.bodyType])}</span>}
      {l.weight != null && <span className="chip">{num(l.weight)} {t('т')}</span>}
      {l.volume != null && <span className="chip">{num(l.volume)} {t('м³')}</span>}
      {l.adrClass != null && <span className="chip adr"><TriangleAlert size={12} /> ADR {l.adrClass}</span>}
      {/* «Нужен таможенный брокер» брокеру уже показан меткой вверху карточки — второй раз не повторяем */}
      {l.flags?.filter((x) => !(hideCustoms && x === 'customs')).map((x) => <span className="chip" key={x}>{t(FLAG_L[x])}</span>)}
      {l.loading.map((x) => (
        <span className="chip" key={x}>{t(LOADING_L[x])}</span>
      ))}
    </div>
  );
}

export function RateBlock({ l }: { l: Listing }) {
  return (
    <div className="rate">
      <b>{money(l.rate, l.currency)}</b>
      {l.rate && l.trucks > 1 && <small>{t('за одну машину')}</small>}
      {l.rate && l.distanceKm > 0 && l.currency === 'KZT' && <small>{num(Math.round(l.rate / l.distanceKm))} ₸/{t('км')}</small>}
    </div>
  );
}

export function NoteModal({ l, onClose, onSaved }: { l: Listing; onClose: () => void; onSaved: () => void }) {
  const { act } = useApp();
  const [note, setNote] = useState(l.mark.note);
  return (
    <Modal title={t('Заметка к объявлению')} onClose={onClose}>
      <p className="muted">{t('Заметку видите только вы. Объявление попадёт в «Отмеченные».')}</p>
      <textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} autoFocus maxLength={500} placeholder={t('Например: перезвонить после 15:00')} />
      <div className="row end">
        <button className="btn ghost" onClick={onClose}>{t('Отмена')}</button>
        <button
          className="btn primary"
          onClick={async () => {
            if (await act(() => api(`/listings/${l.id}/mark`, 'POST', { note, marked: true }), t('Заметка сохранена'))) {
              onSaved();
              onClose();
            }
          }}
        >
          {t('Сохранить')}
        </button>
      </div>
    </Modal>
  );
}

const REASONS: Record<string, string> = {
  fraud: 'Похоже на мошенничество', outdated: 'Объявление устарело', wrong_info: 'Неверные данные', duplicate: 'Повтор объявления', rude: 'Грубость или угрозы', other: 'Другое',
};
/** Жалоба модератору на объявление или компанию. */
export function ComplaintModal({ listingId, companyId, onClose }: { listingId?: number; companyId?: number; onClose: () => void }) {
  const { act } = useApp();
  const [reason, setReason] = useState('');
  const [text, setText] = useState('');
  return (
    <Modal title={t('Пожаловаться')} onClose={onClose}>
      <p className="muted small">{t('Жалобу увидит только модератор. Он проверит объявление и компанию и примет меры.')}</p>
      <Field label={t('Что не так')}><Select value={reason} onChange={setReason} options={[{ value: '', label: t('Выберите причину') }, ...Object.keys(REASONS).map((k) => ({ value: k, label: t(REASONS[k]) }))]} /></Field>
      <Field label={t('Подробности (необязательно)')}><textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} /></Field>
      <div className="row end">
        <button className="btn ghost" onClick={onClose}>{t('Отмена')}</button>
        <button className="btn danger" disabled={!reason} onClick={async () => (await act(() => api('/complaints', 'POST', { listingId, companyId, reason, text }), t('Жалоба отправлена модератору'))) && onClose()}>{t('Отправить жалобу')}</button>
      </div>
    </Modal>
  );
}

/** Поделиться объявлением: системное меню на телефоне, иначе — ссылка в буфер обмена. */
export function useShare() {
  const { toast, routeName } = useApp();
  return async (l: Listing) => {
    const url = `${location.origin}/listing/${l.id}`;
    const title = `${t(KIND_L[l.kind])}: ${routeName(l.points)}${l.rate ? ` · ${money(l.rate, l.currency)}` : ''}`;
    try {
      if (navigator.share) await navigator.share({ title, text: title, url });
      else {
        await navigator.clipboard.writeText(`${title}\n${url}`);
        toast(t('Ссылка скопирована'));
      }
    } catch {
      /* пользователь закрыл окно «Поделиться» */
    }
  };
}

export type MenuItem = { label: string; icon: React.ReactNode; onClick: () => void; danger?: boolean };
/** Кнопка с меню: у верхнего края раскрывается вниз, на телефоне — лист снизу экрана, стрелки и Esc работают. */
export function MenuButton({ label, text, items, children }: { label: string; text?: string; items: MenuItem[]; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [below, setBelow] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close(true);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  // у верхнего края экрана меню раскрывается вниз, иначе оно уходит под шапку
  useLayoutEffect(() => {
    if (!open || !btn.current || !menu.current) return;
    const r = btn.current.getBoundingClientRect();
    setBelow(r.top - menu.current.offsetHeight - 6 < 66 && window.innerHeight - r.bottom > r.top);
    menu.current.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [open]);
  const onKey = (e: React.KeyboardEvent) => {
    const all = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') || []).filter((x) => x.getClientRects().length > 0);
    if (!all.length) return;
    const i = all.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      all[(n + all.length) % all.length].focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Tab') setOpen(false);
  };
  return (
    <div className={`menu-wrap ${open ? 'open' : ''}`} ref={box}>
      <button
        ref={btn}
        type="button"
        className={`btn soft ${text ? '' : 'menu-icon'}`}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
      >
        <MoreHorizontal size={17} />{text && <span className="hide-s">{text}</span>}
      </button>
      {open && (
        <>
          <div className="menu-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />
          <div className={`menu actions-menu ${below ? 'below' : ''}`} role="menu" aria-label={label} ref={menu} onKeyDown={onKey}>
            {items.map((x) => (
              <button key={x.label} type="button" role="menuitem" className={x.danger ? 'danger' : ''} onClick={() => { setOpen(false); x.onClick(); }}>{x.icon} {x.label}</button>
            ))}
            <button type="button" role="menuitem" className="menu-cancel" onClick={() => close(true)}><X size={16} /> {t('Закрыть')}</button>
          </div>
        </>
      )}
      {children}
    </div>
  );
}

/** Меню «Действия»: открыть, отметить, заметка, поделиться, скрыть, пожаловаться. */
function ActionsMenu({ l, onChange }: { l: Listing; onChange: () => void }) {
  const { act } = useApp();
  const nav = useNavigate();
  const share = useShare();
  const [modal, setModal] = useState<'note' | 'complaint' | null>(null);
  const mark = async (body: object, ok: string) => {
    if (await act(() => api(`/listings/${l.id}/mark`, 'POST', body), ok)) onChange();
  };
  const blockCompany = async () => {
    if (!confirm(t('Скрыть все объявления компании «{name}»? Вернуть можно в кабинете, в чёрном списке.', { name: l.company.name }))) return;
    if (await act(() => api(`/companies/${l.company.id}/block`, 'POST', { on: true }), t('Объявления компании скрыты'))) onChange();
  };
  const items: MenuItem[] = [
    { label: t('Открыть'), icon: <ExternalLink size={16} />, onClick: () => nav(`/listing/${l.id}`) },
    { label: l.mark.marked ? t('Снять отметку') : t('Отметить'), icon: l.mark.marked ? <BookmarkCheck size={16} /> : <Bookmark size={16} />, onClick: () => mark({ marked: !l.mark.marked }, l.mark.marked ? t('Отметка снята') : t('Добавлено в «Отмеченные»')) },
    { label: t('Заметка'), icon: <StickyNote size={16} />, onClick: () => setModal('note') },
    { label: t('Поделиться'), icon: <Share2 size={16} />, onClick: () => share(l) },
    ...(!l.mine ? [
      { label: l.mark.hidden ? t('Вернуть в выдачу') : t('Скрыть'), icon: l.mark.hidden ? <Eye size={16} /> : <EyeOff size={16} />, onClick: () => mark({ hidden: !l.mark.hidden }, l.mark.hidden ? t('Объявление возвращено') : t('Объявление скрыто')) },
      { label: t('Скрыть все от этой компании'), icon: <Ban size={16} />, onClick: blockCompany },
      { label: t('Пожаловаться'), icon: <Flag size={16} />, onClick: () => setModal('complaint'), danger: true },
    ] : []),
  ];
  return (
    <MenuButton label={t('Действия')} items={items}>
      {modal === 'note' && <NoteModal l={l} onClose={() => setModal(null)} onSaved={onChange} />}
      {modal === 'complaint' && <ComplaintModal listingId={l.id} onClose={() => setModal(null)} />}
    </MenuButton>
  );
}

/** Готовое сообщение в WhatsApp по объявлению: о какой заявке речь, главное о ней и ссылка — собеседник сразу понимает, кто и зачем пишет. */
export const waListing = (l: Pick<Listing, 'id' | 'kind' | 'points'> & Partial<Listing>, routeName: (p: string[]) => string) => [
  t('Здравствуйте! Я по поводу заявки №{n} на Ovi.', { n: l.id }),
  `${t(KIND_L[l.kind])}: ${routeName(l.points)}`,
  [
    l.dateFrom && l.dateTo ? fmtDates(l.dateFrom, l.dateTo) : '',
    l.cargoType ? t(CARGO_L[l.cargoType] || l.cargoType) : '',
    l.weight ? `${num(l.weight)} ${t('т')}` : '',
    l.volume ? `${num(l.volume)} ${t('м³')}` : '',
    l.rate ? money(l.rate, l.currency) : '',
  ].filter(Boolean).join(' · '),
  `${location.origin}/listing/${l.id}`,
].filter(Boolean).join('\n');

/** Позвонить и написать в WhatsApp. Без full на телефоне остаются только значки — у них есть aria-label. */
export function ContactButtons({ phone, text, full }: { phone: string; text?: string; full?: boolean }) {
  const hide = full ? '' : 'hide-s';
  return (
    <>
      <a className="btn soft" href={`tel:${phone}`} aria-label={t('Позвонить')} title={t('Позвонить')}><Phone size={16} /> <span className={hide}>{t('Позвонить')}</span></a>
      <a className="btn soft wa" href={waLink(phone, text)} target="_blank" rel="noreferrer" aria-label={t('Написать в WhatsApp')} title={t('Написать в WhatsApp')}>
        <MessageCircle size={16} /> <span className={hide}>WhatsApp</span>
      </a>
      {/* проверка номера: рейтинг, отзывы и чёрный список того, кто размещает (как значок рядом с телефоном на fa-fa) */}
      <Link className="btn soft" to={`/cabinet/catalog?q=${encodeURIComponent(phone)}`} aria-label={t('Проверить номер')} title={t('Проверить номер')}><ShieldCheck size={16} /> <span className="hide-s">{t('Проверить')}</span></Link>
    </>
  );
}

/** Отклик для окна подтверждения: достаточно компании и цены. */
export interface ResponseBrief {
  id: number; price: number | null; currency: string; message?: string; user?: { name: string }; company: Company;
  trucks?: number; vehicle?: { brand: string; plate: string } | null; turnkey?: boolean;
}
/**
 * Подтверждение «Принять отклик» / «Отклонить отклик»: показывает компанию, цену и репутацию.
 * onConfirm выполняет запрос; пока он идёт, кнопки заблокированы (повторное нажатие не отправит второй запрос).
 * listingRate — ставка объявления: по ней создаётся рейс, если в отклике цена не указана.
 */
export function AcceptResponseModal({ r, mode = 'accept', listingRate, onConfirm, onClose }: {
  r: ResponseBrief; mode?: 'accept' | 'decline' | 'broker'; listingRate?: { rate: number | null; currency: string };
  onConfirm: () => Promise<unknown> | unknown; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  // broker — выбор таможенного брокера по грузу: рейс не создаётся, остальным брокерам приходит отказ
  const broker = mode === 'broker';
  const accept = mode !== 'decline';
  const c = r.company;
  const go = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal title={broker ? t('Выбрать брокера?') : accept ? t('Принять отклик?') : t('Отклонить отклик?')} onClose={() => !busy && onClose()}>
      <div className="confirm-who">
        <CompanyBadge c={c} link={false} />
        <span className="muted small">{t(ROLE_L[c.kind] || c.kind)}{r.user?.name ? ` · ${r.user.name}` : ''}</span>
      </div>
      <div className="company-stats confirm-stats">
        <div className="wide">
          {/* у брокера своя цена за оформление: ставка за перевозку к нему не относится */}
          <b>{r.price ? money(r.price, r.currency) : !broker && listingRate?.rate ? money(listingRate.rate, listingRate.currency) : broker ? t('Без предложения цены') : t('Договорная')}</b>
          <span>{r.price ? t('цена в отклике') : !broker && listingRate?.rate ? t('ставка объявления') : t('цена')}</span>
        </div>
        <div><b>{c.rating?.toFixed(1) ?? '—'}</b><span>{t('рейтинг')}</span></div>
        <div><b>{c.trips}</b><span>{t('рейсов')}</span></div>
        <div><b>{c.reviews}</b><span>{t('отзывов')}</span></div>
      </div>
      {c.indicator === 'red' && <div className="form-error">{t('Осторожно: у компании много плохих отзывов или записи в чёрном списке.')}</div>}
      {r.message && <p className="confirm-msg">{r.message}</p>}
      {r.vehicle && <div className="kv"><span>{t('Машина')}</span><b>{r.vehicle.brand}{r.vehicle.plate ? `, ${r.vehicle.plate}` : ''}</b></div>}
      {accept && r.turnkey && <div className="info-line">{t('Цена включает растаможку: таможню по этому грузу оформит эта же компания, отдельный брокер не нужен. Отклики других брокеров получат отказ.')}</div>}
      <p className="muted small">
        {broker
          ? t('Брокер оформит таможню по этому грузу. Остальным брокерам по этому грузу придёт отказ. Перевозчика ищете как обычно.')
          : accept
          ? (r.trucks || 1) > 1
            ? t('Будет создано рейсов: {n} — по одному на каждую машину. Перевозчик подтвердит каждый рейс: укажет машину и водителя.', { n: r.trucks! })
            : t('Будет создан рейс с этой компанией. Перевозчик подтвердит его: укажет машину и водителя.')
          : t('Компания получит уведомление, что отклик отклонён.')}
      </p>
      <div className="row end wrap">
        <button className="btn ghost" onClick={onClose} disabled={busy} autoFocus={!accept}>{t('Отмена')}</button>
        <button className={`btn ${accept ? 'primary' : 'danger'}`} onClick={go} disabled={busy} autoFocus={accept}>
          {accept ? <Check size={16} /> : <X size={16} />} {broker ? t('Выбрать брокера') : accept ? t('Принять и создать рейс') : t('Отклонить отклик')}
        </button>
      </div>
    </Modal>
  );
}

/** Можно ли откликнуться на объявление (не своё, активно, не в рейсе, нет ожидающего отклика).
 *  Брокер предлагает услуги только по грузу: отклик брокера на машину сервер всё равно отклоняет. */
export const canRespondTo = (l: Listing, broker = false) => !l.mine && !l.company.sample && l.status === 'active' && !l.full && l.myResponse?.status !== 'sent' && !(broker && l.kind !== 'cargo');

/** Характеристики одной строкой текста: «Зерно · Тент · 22 т · 92 м³ · Верхняя · Безнал с НДС». */
export function specLine(l: Listing) {
  return [
    l.kind === 'relocation' && l.vehicleKind ? t(RELOC_VEHICLE_L[l.vehicleKind]) : '',
    l.kind !== 'cargo' ? l.brand : '',
    l.kind === 'relocation' && l.licenses?.length ? t('Права: {list}', { list: l.licenses.map(licenseLabel).join(', ') }) : '',
    l.cargoType ? t(CARGO_L[l.cargoType]) : '',
    l.bodyType ? t(BODY_L[l.bodyType]) : '',
    l.weight != null ? `${num(l.weight)} ${t('т')}` : '',
    l.volume != null ? `${num(l.volume)} ${t('м³')}` : '',
    ...l.loading.map((x) => t(LOADING_L[x])),
    ...l.payTerms.map((p) => t(PAY_L[p])),
  ].filter(Boolean).join(' · ');
}

/**
 * Строка выдачи на телефоне — плотный список, привычный по другим биржам грузов Казахстана:
 * слева даты, в середине маршрут, кузов с погрузкой и что везут, справа «т / м³» и ставка.
 * Нажатие раскрывает строку на месте: расстояние, описание, компания, звонок и отклик — без перехода на другую страницу.
 */
/** Короткая дата «19.12» — для узкой колонки дат в строке выдачи. */
const dm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
};
export function ListingRow({ l, onChange }: { l: Listing; onChange: () => void }) {
  const { routeName, me } = useApp();
  const [open, setOpen] = useState(false);
  // «Показать контакты» раскрывает строку — сразу телефон, как на fa-fa. Берётся из карточки объявления, в тот же суточный счёт контактов
  const [card, setCard] = useState<Listing | null>(null);
  const [failed, setFailed] = useState<'' | 'net' | 'gone'>('');
  useEffect(() => {
    if (!open || card || failed || l.mine || l.user.phone || l.company.sample) return;
    let off = false;
    api<Listing>(`/listings/${l.id}`).then((x) => !off && setCard(x)).catch((e) => !off && setFailed([403, 404, 410].includes(e?.status) ? 'gone' : 'net'));
    return () => { off = true; };
  }, [open, failed]); // eslint-disable-line react-hooks/exhaustive-deps
  const who = card ? card.user : l.user;
  const broker = me?.company.kind === 'broker';
  const respond = canRespondTo(l, broker);
  const customs = !!l.flags?.includes('customs') && !!l.international;
  const body = l.kind === 'relocation' && l.vehicleKind ? t(RELOC_VEHICLE_L[l.vehicleKind]) : l.bodyType ? t(BODY_L[l.bodyType]) : l.kind !== 'cargo' ? l.brand : '';
  const loading = l.loading.map((x) => t(LOADING_L[x]).toLowerCase()).join(', ');
  const what = l.kind === 'cargo' && l.cargoType ? t(CARGO_L[l.cargoType]) : '';
  const size = [l.weight != null ? `${num(l.weight)} ${t('т')}` : '', l.volume != null ? `${num(l.volume)} ${t('м³')}` : ''].filter(Boolean).join(' / ');
  const pay = l.payTerms.length ? t(PAY_L[l.payTerms[0]]) : '';
  const perKm = l.rate && l.distanceKm > 0 && l.currency === 'KZT' ? `${num(Math.round(l.rate / l.distanceKm))} ₸/${t('км')}` : '';
  // важные метки видны и в свёрнутой строке: им доверяют или из-за них отказываются
  const flags = [
    l.company.indicator === 'red' && <span key="red" className="tag red">{l.company.banned ? t('Заблокирована') : t('Плохая репутация')}</span>,
    l.boosted && <span key="top" className="tag top"><Zap size={12} /> {t('В топе')}</span>,
    customs && broker && <span key="customs" className="tag customs"><FileCheck2 size={12} /> {t(FLAG_L.customs)}</span>,
    l.international && <span key="intl" className="tag intl"><Globe2 size={12} /> {t('Международный')}</span>,
    l.myResponse?.status === 'sent' && <span key="sent" className="tag sent">{t('Вы откликнулись')}</span>,
    l.tripId && <span key="trip" className="tag trip">{t('В рейсе')}</span>,
    l.mark.marked && <span key="marked" className="tag marked"><BookmarkCheck size={12} /> {t('Отмечено')}</span>,
  ].filter(Boolean);
  const more = [
    l.distanceKm > 0 ? `${num(l.distanceKm)} ${t('км')}` : '',
    perKm,
    l.detourKm ? t('крюк ~{n} км', { n: l.detourKm }) : '',
    l.kind !== 'truck' && l.trucks > 1 ? (l.booked > 0 ? t('Машин: {a} из {b}', { a: l.booked, b: l.trucks }) : t('Нужно машин: {n}', { n: l.trucks })) : '',
    l.adrClass != null ? `ADR ${l.adrClass}` : '',
    ...(l.flags || []).filter((x) => x !== 'customs' || (customs && !broker)).map((x) => t(FLAG_L[x])),
    ...l.payTerms.slice(1).map((p) => t(PAY_L[p])),
  ].filter(Boolean);
  return (
    <article className={`lrow ${open ? 'open' : ''} ${l.boosted ? 'boosted' : ''}`}>
      {/* одно нажатие — сразу объявление (20.12.2026); контакты, не уходя со списка, — отдельной кнопкой на компьютере */}
      <Link to={`/listing/${l.id}`} className="lrow-main" aria-label={`${routeName(l.points)}, ${money(l.rate, l.currency)}`}>
        <span className="lrow-date">
          <b>{dm(l.dateFrom)}</b>
          {l.dateTo && l.dateTo !== l.dateFrom && <span>–{dm(l.dateTo)}</span>}
        </span>
        <span className="lrow-body">
          <b className="lrow-route"><RouteTitle points={l.points} /></b>
          {(body || loading) && <span className="lrow-spec">{body && <b>{body}</b>}{loading && <> ({loading})</>}</span>}
          {what && <i className="lrow-what">{what}</i>}
          {flags.length > 0 && <span className="lrow-flags">{flags}</span>}
        </span>
        <span className="lrow-side">
          {size && <b className="lrow-size">{size}</b>}
          <span className={`lrow-rate ${l.rate ? '' : 'muted'}`}>{money(l.rate, l.currency)}</span>
          {l.rate != null && pay && <small>{pay}</small>}
        </span>
      </Link>
      {/* классический вид на компьютере — отдельная колонка, как на fa-fa */}
      {!l.mine && <button type="button" className="lrow-cta" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? t('Скрыть контакты') : t('Показать контакты')}</button>}
      {open && (
        <div className="lrow-more">
          {more.length > 0 && <p className="lrow-facts">{more.join(' · ')}</p>}
          <p className="lrow-facts muted">{t('Добавлено')}: {fmtWhen(l.createdAt)}</p>
          {l.description && <p className="desc">{l.description}</p>}
          {l.mark.note && <p className="note"><StickyNote size={14} /> {l.mark.note}</p>}
          {l.mine
            ? <div className="lcard-who muted small"><Eye size={14} /> {t('просмотров: {n}', { n: l.views })}</div>
            : <div className="lcard-who"><CompanyBadge c={l.company} link={false} warn={false} />{ROLE_L[l.company.kind] && !l.company.sample && <span className="muted small">· {t(ROLE_L[l.company.kind])}</span>}</div>}
          {!l.mine && who.phone && (
            <p className="lrow-phone">{who.name && <span className="muted">{who.name}:</span>} <a href={`tel:${who.phone}`}>{who.phone}</a></p>
          )}
          {!l.mine && card?.contactLimit && <p className="form-error small">{t('Сегодня вы открыли слишком много контактов. Телефон появится завтра, а откликнуться и написать в чат можно уже сейчас.')}</p>}
          {/* нажали «Показать контакты» — всегда ответ: телефон, почему его нет или «Повторить» */}
          {!l.mine && !who.phone && !card?.contactLimit && (
            l.company.sample ? <p className="muted small">{t('Это пример — контактов у него нет.')}</p>
              : failed === 'gone' ? <p className="muted small">{t('Объявление закрыто — контакты скрыты.')}</p>
              : failed ? <p className="form-error small">{t('Не удалось загрузить контакты.')} <button type="button" className="link" onClick={() => setFailed('')}>{t('Повторить')}</button></p>
              : card ? <p className="muted small">{t('Телефон скрыт владельцем — свяжитесь через отклик и чат.')}</p>
              : <p className="muted small">{t('Загружаем контакты…')}</p>
          )}
          <div className="lrow-actions">
            {!l.mine && who.phone && <ContactButtons phone={who.phone} text={waListing(l, routeName)} full />}
            <ActionsMenu l={l} onChange={onChange} />
            {respond
              ? <Link to={`/listing/${l.id}#respond`} className="btn primary grow">{broker ? t('Предложить услуги') : t('Откликнуться')}</Link>
              : <Link to={`/listing/${l.id}`} className="btn soft grow">{t('Открыть')}</Link>}
          </div>
          {respond && <Link to={`/listing/${l.id}`} className="link small lrow-open">{t('Открыть объявление')} <ArrowRight size={14} /></Link>}
        </div>
      )}
    </article>
  );
}

/**
 * Компактная карточка: маршрут и цена в одну строку, сводка и характеристики — по строке текста, одни метки,
 * компания с рейтингом и ролью — одной строкой. На телефон помещается 2,5–3 карточки.
 * hideKind — список уже ограничен одним видом (поиск грузов, мои машины): метку вида не повторяем.
 */
export function ListingCard({ l, onChange, footer, hideKind }: { l: Listing; onChange: () => void; footer?: React.ReactNode; hideKind?: boolean }) {
  const { routeName, me } = useApp();
  const nav = useNavigate();
  const broker = me?.company.kind === 'broker';
  // «Нужен таможенный брокер» — только у международного груза (старые внутренние объявления с отметкой её не показывают)
  const customs = !!l.flags?.includes('customs') && !!l.international;
  const respond = canRespondTo(l, broker);
  // карточка нажимается целиком; кнопки, меню и окна внутри неё работают как раньше
  const openCard = (e: React.MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if ((e.target as Element).closest?.('a, button, input, textarea, select, label, .menu-wrap, .overlay')) return;
    if (window.getSelection()?.toString()) return;
    nav(`/listing/${l.id}`);
  };
  const perKm = l.rate && l.distanceKm > 0 && l.currency === 'KZT' ? `${num(Math.round(l.rate / l.distanceKm))} ₸/${t('км')}` : '';
  // под ценой мелко: ставка за км и расстояние
  const sub = [perKm, l.distanceKm > 0 ? `${num(l.distanceKm)} ${t('км')}` : ''].filter(Boolean).join(' · ');
  // главное о грузе — метками: даты, кузов, вес, объём, что везут, крюк; оплата и погрузка — на странице объявления
  const chips = [
    fmtDates(l.dateFrom, l.dateTo),
    l.kind === 'relocation' && l.vehicleKind ? t(RELOC_VEHICLE_L[l.vehicleKind]) : '',
    l.kind !== 'cargo' ? l.brand : '',
    l.bodyType ? t(BODY_L[l.bodyType]) : '',
    l.weight != null ? `${num(l.weight)} ${t('т')}` : '',
    l.volume != null ? `${num(l.volume)} ${t('м³')}` : '',
    l.cargoType ? t(CARGO_L[l.cargoType]) : '',
    l.kind === 'relocation' && l.licenses?.length ? t('Права: {list}', { list: l.licenses.map(licenseLabel).join(', ') }) : '',
    l.detourKm ? t('крюк ~{n} км', { n: l.detourKm }) : '',
  ].filter(Boolean);
  const docs = (l.flags || []).filter((x) => x !== 'customs' || (customs && !broker));
  const tags = [
    // плохая репутация — первой меткой, а не в строке компании: там она вытесняла название
    l.company.indicator === 'red' && <span key="red" className="tag red">{l.company.banned ? t('Заблокирована') : t('Плохая репутация')}</span>,
    !hideKind && <span key="kind" className={`tag ${l.kind}`}>{t(KIND_L[l.kind])}</span>,
    l.boosted && <span key="top" className="tag top"><Zap size={12} /> {t('В топе')}</span>,
    customs && broker && <span key="customs" className="tag customs"><FileCheck2 size={12} /> {t(FLAG_L.customs)}</span>,
    l.international && <span key="intl" className="tag intl"><Globe2 size={12} /> {t('Международный')}</span>,
    l.match && <span key="match" className="tag match">{t('Совпадение {n}%', { n: l.match.score })}</span>,
    l.partner && <span key="partner" className="tag partner"><Handshake size={12} /> {t('Партнёр')}</span>,
    l.mark.marked && <span key="marked" className="tag marked"><BookmarkCheck size={12} /> {t('Отмечено')}</span>,
    l.myResponse?.status === 'sent' && <span key="sent" className="tag sent">{t('Вы откликнулись')}</span>,
    l.tripId && <span key="trip" className="tag trip">{t('В рейсе')}</span>,
    l.kind !== 'truck' && l.trucks > 1 && <span key="trucks" className="tag">{l.booked > 0 ? t('Машин: {a} из {b}', { a: l.booked, b: l.trucks }) : t('Нужно машин: {n}', { n: l.trucks })}</span>,
    l.adrClass != null && <span key="adr" className="tag adr"><TriangleAlert size={12} /> ADR {l.adrClass}</span>,
    ...docs.map((x) => <span key={`f-${x}`} className="tag">{t(FLAG_L[x])}</span>),
  ].filter(Boolean);
  return (
    <article className={`card lcard tappable lcard-${l.kind} ${l.boosted ? 'boosted' : ''}`} onClick={openCard}>
      {tags.length > 0 && <div className="lcard-tags">{tags}</div>}
      {/* маршрут точками слева, цена и ставка за км справа; на узком экране цена уходит под маршрут */}
      <div className="lcard-head">
        <Link to={`/listing/${l.id}`} className="lcard-title" aria-label={routeName(l.points)}><RouteDots points={l.points} /></Link>
        <div className="lcard-price">
          <b className={l.rate ? '' : 'muted'}>{money(l.rate, l.currency)}</b>
          {!!l.rate && l.trucks > 1 && <small>{t('за одну машину')}</small>}
          {sub && <small>{sub}</small>}
        </div>
      </div>
      {chips.length > 0 && <div className="lcard-chips">{chips.map((c, i) => <span key={i} className="mchip">{c}</span>)}</div>}
      {l.description && <p className="desc lcard-desc">{l.description}</p>}
      {l.mark.note && <p className="note"><StickyNote size={14} /> {l.mark.note}</p>}
      <div className="lcard-foot">
        {/* кто разместил: заказчик, логист, перевозчик — водителю важно, с кем он договаривается; карточка целиком ведёт в объявление, компания там же — ссылкой */}
        {/* на своих объявлениях вместо своей компании — просмотры */}
        {l.mine
          ? <div className="lcard-who muted small"><Eye size={14} /> {t('просмотров: {n}', { n: l.views })}</div>
          : <div className="lcard-who"><CompanyBadge c={l.company} link={false} warn={false} />{ROLE_L[l.company.kind] && <span className="muted small">· {t(ROLE_L[l.company.kind])}</span>}</div>}
        <div className={`row ${footer ? '' : 'lcard-actions'}`}>
          {footer ?? (
            <>
              {!l.mine && l.user.phone && <ContactButtons phone={l.user.phone} text={waListing(l, routeName)} />}
              <ActionsMenu l={l} onChange={onChange} />
              {respond
                ? <Link to={`/listing/${l.id}#respond`} className="btn soft pill lcard-go">{broker ? t('Предложить услуги') : t('Откликнуться')}</Link>
                : <Link to={`/listing/${l.id}`} className="btn soft pill lcard-go">{t('Открыть')}</Link>}
            </>
          )}
        </div>
      </div>
    </article>
  );
}
