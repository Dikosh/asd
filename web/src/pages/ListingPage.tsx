// Подробная карточка объявления: маршрут на карте, отклик, отклики владельцу, подходящие встречные объявления.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Bookmark, BookmarkCheck, Check, ChevronRight, Clock, Eye, FileCheck2, Flag, Globe2, MapPin, MessageSquare, Send, Share2, ShieldAlert, StickyNote, TrendingUp, Truck, X } from 'lucide-react';
import { api, Company, CUR, fmtDates, fmtWhen, Listing, ListingTrip, money, num, PAY_L, ROLE_L, KIND_L, stageLabel, t, useApp, useEvent, useLoad } from '../core';
import { CompanyBadge, Empty, Field, Loading, LoadError, MapView, Select } from '../ui';
import { AcceptResponseModal, canRespondTo, ComplaintModal, ContactButtons, ListingCard, NoteModal, RateBlock, RouteTitle, SpecChips, useShare, waListing } from '../listing';

type Resp = {
  id: number; message: string; price: number | null; currency: string; status: string; createdAt: string; chatId: number | null; user: { id: number; name: string; phone: string }; company: Company;
  trucks: number; vehicle: { brand: string; plate: string; bodyType: string | null; weight: number | null } | null;
  /** перевозчик берёт и растаможку: одна цена за перевозку и таможенное оформление */
  turnkey?: boolean;
};
type Vehicle = { id: number; brand: string; plate: string };
type Detail = Listing & {
  /** растаможка по грузу уже выбрана: брокер или перевозчик «под ключ» */
  customsChosen?: boolean;
  market: { low: number; median: number; high: number; sample: number; basis: 'direction' | 'similar'; perKm?: number } | null;
  matches: Listing[];
  trips: ListingTrip[];
  responses?: Resp[];
  chatId?: number | null;
  responsesLeft?: number;
};
const RESP_L: Record<string, string> = { sent: 'Ожидает ответа', accepted: 'Принят', declined: 'Отклонён', withdrawn: 'Отозван' };

/** Ставка за километр в валюте объявления: мелкие суммы (доллары, рубли) — с копейками. */
const perKmOwn = (rate: number, km: number) => {
  const v = rate / km;
  return v < 10 ? Math.round(v * 100) / 100 : Math.round(v);
};

export default function ListingPage() {
  const id = Number(useParams().id);
  const { city, act, meta, cityName, routeName, me } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const { data: l, loading, error, gone, reload } = useLoad(() => api<Detail>(`/listings/${id}`), [id]);
  useEvent('response trip', reload);
  const [msg, setMsg] = useState('');
  const [price, setPrice] = useState('');
  const priceOk = /^\d*$/.test(price.replace(/\s/g, ''));
  const [currency, setCurrency] = useState('KZT');
  const [trucks, setTrucks] = useState(1);
  const [vehicleId, setVehicleId] = useState('');
  const [turnkey, setTurnkey] = useState(false);
  const [note, setNote] = useState(false);
  const [complain, setComplain] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false); // защита от двойного нажатия: второй запрос не уходит, пока идёт первый
  const [ask, setAsk] = useState<{ r: Resp; mode: 'accept' | 'decline' | 'broker' } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const [formSeen, setFormSeen] = useState(false);
  const [navH, setNavH] = useState(60);
  const share = useShare();
  const broker = me?.company.kind === 'broker';
  const canRespond = !!l && canRespondTo(l, broker);
  // перевозчик может сразу указать машину из своего парка
  const offersTruck = !!l && l.kind === 'cargo' && !broker && canRespond;
  const vehicles = useLoad(() => (offersTruck ? api<Vehicle[]>('/vehicles').catch(() => []) : Promise.resolve([] as Vehicle[])), [offersTruck]);
  // валюта отклика по умолчанию — валюта объявления
  useEffect(() => {
    if (l) setCurrency(l.currency);
  }, [l?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const map = useMemo(() => {
    if (!l) return null;
    const pts = l.points.map((p) => [city(p)!.lat, city(p)!.lon] as [number, number]);
    return {
      routes: [{ pts }],
      markers: pts.map((pos, i) => ({ pos, kind: (i === 0 ? 'a' : i === pts.length - 1 ? 'b' : 'stop') as 'a' | 'b' | 'stop', label: cityName(l.points[i]) })),
    };
  }, [l]); // eslint-disable-line react-hooks/exhaustive-deps

  const toForm = (smooth = true) => {
    form.current?.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
    form.current?.querySelector('textarea')?.focus({ preventScroll: true });
  };
  // кнопка «Откликнуться» внизу экрана телефона видна, пока форма отклика не попала на экран
  useEffect(() => {
    const el = form.current;
    if (!el || !('IntersectionObserver' in window)) return;
    const h = (document.querySelector('.bottomnav') as HTMLElement | null)?.offsetHeight || 0;
    setNavH(h);
    // нижнее меню закрывает край экрана: форма «видна», только когда поднялась над ним
    const io = new IntersectionObserver(([e]) => setFormSeen(e.isIntersecting), { threshold: 0.25, rootMargin: `0px 0px -${h + 24}px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [l?.id, canRespond]);
  // из карточки в поиске приходят по ссылке /listing/<id>#respond — сразу показываем форму
  useEffect(() => {
    if (!l || loc.hash !== '#respond' || !canRespond) return;
    const tm = setTimeout(() => toForm(false), 60);
    return () => clearTimeout(tm);
  }, [l?.id, loc.hash]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) return <Loading />;
  if (error && !gone) return <LoadError error={error} onRetry={reload} />;
  if (error || !l) return <div className="card"><Empty title={t('Объявление не найдено')}><Link to="/" className="btn soft">{t('На главную')}</Link></Empty></div>;

  // ставка объявления в ₸/км считается на сервере — с пересчётом валюты по курсу Нацбанка
  const perKm = l.market?.perKm ?? null;
  const customs = l.flags.includes('customs') && !!l.international;
  const unknown = l.company.trips === 0;
  const prepay = l.payTerms.includes('prepay');
  const free = Math.max(0, l.trucks - l.booked);
  const reloc = l.kind === 'relocation';
  const myTrips = l.trips.filter((x) => x.status === 'active' || x.status === 'completed');
  // пустое сообщение не мешает откликнуться: отправляем понятный текст по умолчанию
  const defaultMsg = broker
    ? t('Здравствуйте! Готовы помочь с таможенным оформлением этой перевозки.')
    : l.kind === 'relocation' ? t('Здравствуйте! Готов перегнать вашу машину. Давайте обсудим детали.')
    : l.kind === 'cargo' ? t('Здравствуйте! Готовы перевезти ваш груз. Давайте обсудим детали.') : t('Здравствуйте! Есть груз для вашей машины. Давайте обсудим детали.');

  /** Один запрос за раз: пока он идёт, кнопки заблокированы. */
  const once = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const respond = () => once(async () => {
    if (!priceOk) return; // «350.000» ушло бы как 350 ₸ — ошибка уже показана под полем
    let chatId: number | null = null;
    const ok = await act(async () => {
      const sum = price.replace(/\s/g, '');
      chatId = (await api<{ chatId: number | null }>(`/listings/${l.id}/responses`, 'POST', {
        message: msg.trim() || defaultMsg, price: sum ? Number(sum) : null, currency,
        trucks: offersTruck ? Math.min(trucks, free) : 1, vehicleId: offersTruck && vehicleId && trucks === 1 ? Number(vehicleId) : null,
        turnkey: offersTruck && customs && !l.customsChosen && turnkey,
      })).chatId;
    }, t('Отклик отправлен'));
    if (!ok) return;
    setMsg('');
    setPrice('');
    if (chatId) nav(`/cabinet/messages/${chatId}`);
    else reload();
  });
  const decide = (rid: number, action: string, okText: string) => once(async () => {
    let tripId: number | null = null;
    const ok = await act(async () => { tripId = (await api(`/responses/${rid}/${action}`, 'POST')).tripId; }, okText);
    setAsk(null);
    if (ok && tripId) nav(`/trip/${tripId}`);
    else reload(); // после ошибки тоже обновляем: отклик могли уже обработать
  });
  const showBar = canRespond && l.responsesLeft !== 0 && !formSeen;

  return (
    <div className={`stack detail-page ${showBar ? 'has-bar' : ''}`}>
      {/* открыли по ссылке из мессенджера — «назад» ведёт в поиск, а не из сайта */}
      <button className="link back" onClick={() => ((window.history.state?.idx ?? 0) > 0 ? nav(-1) : nav(`/search/${l.kind === 'truck' ? 'truck' : 'cargo'}`))}><ArrowLeft size={16} /> {t('Назад')}</button>
      <div className="detail-layout reflow">
        <div className="stack">
          <div className="card d-main">
            <div className="lcard-top">
              <div>
                <div className="lcard-tags">
                  <span className={`tag ${l.kind}`}>{t(KIND_L[l.kind])}</span>
                  {l.status !== 'active' && <span className="tag">{l.status === 'closed' ? t('Закрыто') : l.status === 'removed' ? t('Снято модератором') : t('В архиве')}</span>}
                  {l.international && <span className="tag intl"><Globe2 size={12} /> {t('Международный')}</span>}
                  {l.tripId && <span className="tag trip">{t('В рейсе')}</span>}
                </div>
                <h1 className="detail-title"><RouteTitle points={l.points} /></h1>
                <div className="muted">{num(l.distanceKm)} {t('км')} · {fmtDates(l.dateFrom, l.dateTo)} · №{l.id}</div>
              </div>
              <RateBlock l={l} />
            </div>
            <SpecChips l={l} />
            {(l.loadAddress || l.unloadAddress || l.loadTime) && (
              <div className="addr">
                {l.loadAddress && <div className="kv"><span><MapPin size={14} /> {reloc ? t('Где забрать машину') : t('Адрес погрузки')}</span><b>{l.loadAddress}</b></div>}
                {l.unloadAddress && <div className="kv"><span><MapPin size={14} /> {reloc ? t('Куда доставить машину') : t('Адрес выгрузки')}</span><b>{l.unloadAddress}</b></div>}
                {l.loadTime && <div className="kv"><span><Clock size={14} /> {reloc ? t('Когда забрать') : t('Время погрузки')}</span><b>{l.loadTime}</b></div>}
              </div>
            )}
            {l.kind !== 'truck' && l.trucks > 1 && (
              <div className="kv"><span><Truck size={14} /> {reloc ? t('Машин на перегон') : t('Нужно машин')}</span><b>{l.trucks}{l.booked > 0 ? ` · ${t('найдено: {n}', { n: l.booked })}` : ''}</b></div>
            )}
            {l.payTerms.length > 0 && <div className="kv"><span>{t('Условия оплаты')}</span><b>{l.payTerms.map((p) => t(PAY_L[p])).join(', ')}</b></div>}
            {l.description && <p className="desc full">{l.description}</p>}
            {l.mark.note && <p className="note"><StickyNote size={14} /> {l.mark.note}</p>}
            {l.market && perKm && (
              <div className={`market ${perKm < l.market.low ? 'low' : perKm > l.market.high ? 'high' : ''}`}>
                <TrendingUp size={18} />
                <div>
                  <b>
                    {/* ставка в валюте объявления (как её указал автор), рядом — в тенге: рынок считается в тенге */}
                    {l.currency !== 'KZT' && l.rate && l.distanceKm
                      ? t('Ставка {a} {c}/км ≈ {n} ₸/км', { a: num(perKmOwn(l.rate, l.distanceKm)), c: CUR[l.currency] || l.currency, n: num(perKm) })
                      : t('Ставка {n} ₸/км', { n: num(perKm) })}
                    {' — '}{perKm < l.market.low ? t('ниже рынка') : perKm > l.market.high ? t('выше рынка') : t('в рынке')}
                  </b>
                  <span>
                    {t('{m} ₸/км · {a}–{b} ₸/км', { m: num(l.market.median), a: num(l.market.low), b: num(l.market.high) })}
                    {' · '}{l.market.basis === 'direction' ? t('по этому направлению, ставок: {n}', { n: l.market.sample }) : t('по похожим рейсам такой же дальности, ставок: {n}', { n: l.market.sample })}
                  </span>
                </div>
              </div>
            )}
            {!l.mine && (unknown || prepay) && (
              <Link to="/help/safety" className="banner warn slim prepay-warn">
                <ShieldAlert size={20} />
                <div>
                  <b>{t('Не переводите предоплату незнакомой компании')}</b>
                  <span>
                    {unknown
                      ? t('Эта компания ещё не завершила ни одного рейса на Ovi.')
                      : t('В условиях оплаты указана предоплата. Сначала проверьте компанию: отзывы и чёрный список.')}
                    {' '}<u>{t('Как проверить партнёра')}</u>
                  </span>
                </div>
              </Link>
            )}
            {/* брокеру подсказка «найдите брокера» не нужна — ему показываем, что здесь ждут его услуг */}
            {broker && customs && !l.mine && !l.customsChosen && (
              <div className="banner customs">
                <FileCheck2 size={20} />
                <div><b>{t('Для этой перевозки нужен таможенный брокер')}</b><span>{t('Предложите свои услуги: откликнитесь и укажите стоимость оформления.')}</span></div>
                {canRespond && <button className="btn primary" onClick={() => toForm()}>{t('Предложить услуги')}</button>}
              </div>
            )}
            {/* перевозчику на грузе с растаможкой — подсказка, что её можно взять самому */}
            {offersTruck && customs && !l.customsChosen && (
              <div className="banner customs">
                <FileCheck2 size={20} />
                <div><b>{t('Заказчику нужен таможенный брокер')}</b><span>{t('Можете взять растаможку сами: включите «Возьмём и растаможку» в отклике и укажите одну цену.')}</span></div>
              </div>
            )}
            {/* только если автор сам отметил «Нужен таможенный брокер»: международный маршрут сам по себе этого не значит */}
            {!broker && customs && !l.customsChosen && !offersTruck && (
              <Link to="/cabinet/catalog?kind=broker" className="banner customs">
                <FileCheck2 size={20} />
                <div><b>{t('Для этой перевозки нужен таможенный брокер')}</b><span>{t('Выберите брокера в каталоге компаний.')}</span></div>
                <ChevronRight size={18} />
              </Link>
            )}
          </div>
          {map && <div className="card map-card d-map"><MapView routes={map.routes} markers={map.markers} height={300} fitKey={String(l.id)} /></div>}

          {l.mine && (
            <section className="d-responses">
              <h2>{t('Отклики')} {l.responses!.length > 0 && <span className="muted">· {l.responses!.length}</span>}</h2>
              <div className="list">
                {l.responses!.map((r) => {
                  const isBroker = r.company.kind === 'broker';
                  return (
                    <div className="card resp" key={r.id}>
                      <div className="row between wrap">
                        <div className="row wrap">
                          <CompanyBadge c={r.company} />
                          <span className={`tag ${isBroker ? 'customs' : ''}`}>{t(ROLE_L[r.company.kind] || r.company.kind)}</span>
                        </div>
                        <span className={`status ${r.status}`}>{isBroker && r.status === 'accepted' ? t('Брокер выбран') : t(RESP_L[r.status])}</span>
                      </div>
                      <div className="muted small">
                        {r.company.rating != null ? t('рейтинг {n}', { n: r.company.rating.toFixed(1) }) : t('оценок пока нет')} · {t('рейсов: {n}', { n: r.company.trips })} · {t('отзывов: {n}', { n: r.company.reviews })}
                      </div>
                      {r.company.indicator === 'red' && <div className="form-error">{t('Осторожно: у компании много плохих отзывов или записи в чёрном списке.')}</div>}
                      <p>{r.message}</p>
                      {(r.trucks > 1 || r.vehicle || r.turnkey) && (
                        <div className="chips">
                          {r.turnkey && <span className="chip strong"><FileCheck2 size={12} /> {t('Перевозка + растаможка')}</span>}
                          {r.trucks > 1 && <span className="chip strong"><Truck size={12} /> {t('Машин: {n}', { n: r.trucks })}</span>}
                          {r.vehicle && <span className="chip">{r.vehicle.brand}{r.vehicle.plate ? ` · ${r.vehicle.plate}` : ''}</span>}
                        </div>
                      )}
                      {r.turnkey && <div className="info-line">{t('Компания возьмёт и перевозку, и таможенное оформление. Если примете отклик, она же станет вашим брокером по этому грузу.')}</div>}
                      {isBroker && <div className="info-line">{r.status === 'accepted' ? t('Вы выбрали этого брокера: он оформит таможню по грузу.') : t('Таможенный брокер: договоритесь об услугах в чате и выберите его — он оформит таможню по грузу.')}</div>}
                      <div className="row between wrap">
                        <div><b>{r.price ? money(r.price, r.currency) : t('Без предложения цены')}</b> <span className="muted small">· {r.user.name} · {fmtWhen(r.createdAt)}</span></div>
                        <div className="row wrap">
                          {r.user.phone && <ContactButtons phone={r.user.phone} text={waListing(l, routeName)} />}
                          {r.chatId && <Link to={`/cabinet/messages/${r.chatId}`} className="btn soft"><MessageSquare size={16} /> {t('Чат')}</Link>}
                          {r.status === 'sent' && (!l.full || isBroker) && (
                            <>
                              <button className="btn ghost" disabled={busy} onClick={() => setAsk({ r, mode: 'decline' })}><X size={16} /> {t('Отклонить')}</button>
                              {isBroker
                                ? <button className="btn primary" disabled={busy} onClick={() => setAsk({ r, mode: 'broker' })}><Check size={16} /> {t('Выбрать брокера')}</button>
                                : <button className="btn primary" disabled={busy} onClick={() => setAsk({ r, mode: 'accept' })}><Check size={16} /> {t('Принять')}</button>}
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
                {l.responses!.length === 0 && <div className="card"><Empty title={t('Откликов пока нет')} text={t('Мы сообщим, как только кто-нибудь откликнется.')} /></div>}
              </div>
            </section>
          )}

          {l.mine && l.matches.length > 0 && (
            <section className="d-matches">
              <h2>{l.kind === 'cargo' ? t('Подходящий транспорт') : t('Подходящие грузы')}</h2>
              <p className="muted small">{t('Подобрано по маршруту, датам и вместимости — можно откликнуться самому, не дожидаясь отклика.')}</p>
              <div className="list">{l.matches.map((m) => <ListingCard key={m.id} l={m} onChange={reload} />)}</div>
            </section>
          )}
        </div>

        <aside className="stack">
          <div className="card d-company">
            <div className="muted small">{t('Разместил')}{ROLE_L[l.company.kind] && !l.company.sample ? ` · ${t(ROLE_L[l.company.kind])}` : ''}</div>
            <CompanyBadge c={l.company} />
            <div className="company-stats">
              <div><b>{l.company.trips}</b><span>{t('рейсов')}</span></div>
              <div><b>{l.company.rating?.toFixed(1) ?? '—'}</b><span>{t('рейтинг')}</span></div>
              <div><b>{l.company.reviews}</b><span>{t('отзывов')}</span></div>
            </div>
            {l.company.indicator === 'red' && <div className="form-error">{t('Осторожно: у компании много плохих отзывов или записи в чёрном списке.')}</div>}
            <div className="muted small">{t('Контакт')}: {l.user.name}</div>
            {!l.mine && !l.company.sample && (l.user.phone ? <>
                <a href={`tel:${l.user.phone}`} className="d-phone">{l.user.phone}</a>
                <div className="row wrap">
                  <ContactButtons full phone={l.user.phone} text={waListing(l, routeName)} />
                </div>
              </>
              : l.contactLimit ? <p className="form-error">{t('Сегодня вы открыли слишком много контактов. Телефон появится завтра, а откликнуться и написать в чат можно уже сейчас.')}</p>
              : l.status !== 'active' ? <p className="muted small">{t('Объявление закрыто — контакты скрыты.')}</p>
              : <p className="muted small">{t('Телефон скрыт владельцем — свяжитесь через отклик и чат.')}</p>)}
          </div>

          {myTrips.length > 0 && (
            <div className="card stack-s">
              <b>{myTrips.length > 1 ? t('Рейсы по объявлению') : t('Рейс по объявлению')}</b>
              {myTrips.map((x) => (
                <Link key={x.id} to={`/trip/${x.id}`} className="trip-line">
                  <span>
                    <b>№{x.id}</b> · {l.mine && l.kind !== 'truck' ? x.carrierName : l.mine ? x.customerName : x.carrierName}
                    {x.plate ? ` · ${x.plate}` : ''}
                  </span>
                  <span className={`status ${x.status === 'completed' ? 'accepted' : 'sent'}`}>
                    {x.status === 'completed' ? t('Завершён') : !x.confirmed ? t('Ждёт подтверждения') : stageLabel(x.stage, l.kind)}
                  </span>
                </Link>
              ))}
            </div>
          )}
          {l.mine ? (
            <div className="card d-act">
              <b>{t('Это ваше объявление')}</b>
              <div className="muted small"><Eye size={14} /> {t('просмотров: {n}', { n: l.views })} · {t('откликов: {n}', { n: l.responsesCount })}</div>
              <button className="btn soft block" onClick={() => share(l)}><Share2 size={16} /> {t('Поделиться объявлением')}</button>
              {l.status === 'active' && (!l.tripId || (l.kind !== 'truck' && l.trucks > 1)) && <Link to={reloc ? `/relocation/${l.id}/edit` : `/my/${l.kind}/${l.id}/edit`} className="btn soft block">{t('Изменить')}</Link>}
              {l.kind !== 'truck' && l.trucks > 1 && l.status === 'active' && (
                <p className="muted small">{l.full ? t('Все машины найдены — объявление скрыто из поиска.') : t('Осталось найти машин: {n}', { n: free })}</p>
              )}
            </div>
          ) : (
            <div className="card d-act">
              {l.company.sample && (
                <p className="muted">{t('Это пример: так выглядит объявление на Ovi. Откликнуться на него нельзя — настоящие заявки и машины в поиске выше.')}</p>
              )}
              {l.myResponse && (
                <div className="my-resp">
                  <span className={`status ${l.myResponse.status}`}>{t('Ваш отклик')}: {t(RESP_L[l.myResponse.status])}</span>
                  <div className="row wrap">
                    {l.chatId && <Link to={`/cabinet/messages/${l.chatId}`} className="btn primary"><MessageSquare size={16} /> {t('Открыть чат')}</Link>}
                    {l.myResponse.status === 'sent' && <button className="btn ghost" disabled={busy} onClick={() => decide(l.myResponse!.id, 'withdraw', t('Отклик отозван'))}>{t('Отозвать отклик')}</button>}
                    {l.tripId && l.myResponse.status === 'accepted' && <Link to={`/trip/${l.tripId}`} className="btn soft">{t('Открыть рейс')}</Link>}
                  </div>
                </div>
              )}
              {canRespond && l.responsesLeft === 0 && (
                <p className="muted small">{t('Вы уже откликались на это объявление 3 раза — новый отклик отправить нельзя.')} {l.chatId ? '' : t('Свяжитесь с владельцем по телефону.')}</p>
              )}
              {canRespond && l.responsesLeft !== 0 && (
                <form className="stack-s" id="respond" ref={form} onSubmit={(e) => { e.preventDefault(); respond(); }}>
                  <b>{broker ? t('Предложить услуги брокера') : t('Откликнуться')}</b>
                  <Field label={t('Сообщение (необязательно)')} hint={msg.trim() ? undefined : t('Если оставить пустым, отправим: «{text}»', { text: defaultMsg })}>
                    <textarea rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} maxLength={1000}
                      placeholder={broker ? t('Какие услуги и сроки предлагаете') : l.kind === 'relocation' ? t('Ваш опыт, категории прав и когда готовы выехать') : l.kind === 'cargo' ? t('Какая машина, когда готовы встать на погрузку') : t('Какой груз, когда и откуда забирать')} />
                  </Field>
                  {offersTruck && free > 1 && (
                    <Field label={t('Сколько машин можете дать')} hint={t('Нужно ещё: {n}', { n: free })}>
                      <Select value={String(trucks)} onChange={(v) => setTrucks(Number(v))} options={Array.from({ length: free }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))} />
                    </Field>
                  )}
                  {offersTruck && trucks === 1 && (vehicles.data?.length ?? 0) > 0 && (
                    <Field label={t('Какая машина поедет (необязательно)')}>
                      <Select value={vehicleId} onChange={setVehicleId} placeholder={t('Не указывать')}
                        options={[...vehicles.data!.map((v) => ({ value: String(v.id), label: `${v.brand}${v.plate ? ` · ${v.plate}` : ''}` }))]} />
                    </Field>
                  )}
                  {offersTruck && customs && !l.customsChosen && (
                    <label className="switch customs-switch">
                      <input type="checkbox" checked={turnkey} onChange={(e) => setTurnkey(e.target.checked)} />
                      <span><b>{t('Возьмём и растаможку')}</b><span className="field-hint">{t('Цена — за перевозку и таможенное оформление вместе. Отдельный брокер заказчику не понадобится.')}</span></span>
                    </label>
                  )}
                  <div className="grid2 price-row">
                    <Field label={broker ? t('Стоимость ваших услуг (необязательно)') : free > 1 && trucks > 1 ? t('Цена за одну машину (необязательно)') : turnkey && customs && offersTruck && !l.customsChosen && !(free > 1 && trucks > 1) ? t('Цена за перевозку и растаможку (необязательно)') : t('Ваша цена (необязательно)')}>
                      <input inputMode="numeric" value={price} maxLength={10} onChange={(e) => setPrice(e.target.value.replace(/[^\d\s.,-]/g, ''))} aria-invalid={!priceOk} />
                      {!priceOk && <span className="field-error">{t('Сумма — целое число без копеек, например 350000')}</span>}
                    </Field>
                    <Field label={t('Валюта')}><Select value={currency} onChange={setCurrency} options={meta.currencies.map((c) => ({ value: c, label: c }))} /></Field>
                  </div>
                  <button className="btn primary block" disabled={busy || !priceOk}><Send size={16} /> {busy ? t('Отправляем…') : t('Отправить отклик')}</button>
                  <p className="muted small">{t('После отправки откроется чат с владельцем объявления.')}{l.responsesLeft != null && l.responsesLeft < 3 ? ` ${t('Осталось откликов на это объявление: {n}', { n: l.responsesLeft })}` : ''}</p>
                </form>
              )}
              {!canRespond && !l.myResponse && !l.company.sample && !(broker && l.kind !== 'cargo') && <p className="muted">{t('Объявление больше не принимает отклики.')}</p>}
              <div className="row wrap">
                <button className="btn soft" onClick={async () => (await act(() => api(`/listings/${l.id}/mark`, 'POST', { marked: !l.mark.marked }))) && reload()}>
                  {l.mark.marked ? <BookmarkCheck size={16} /> : <Bookmark size={16} />} {l.mark.marked ? t('Отмечено') : t('Отметить')}
                </button>
                <button className="btn soft" onClick={() => setNote(true)}><StickyNote size={16} /> {t('Заметка')}</button>
                <button className="btn soft" onClick={() => share(l)} aria-label={t('Поделиться')} title={t('Поделиться')}><Share2 size={16} /></button>
                <button className="btn ghost" onClick={() => setComplain(true)}><Flag size={16} /> {t('Пожаловаться')}</button>
              </div>
            </div>
          )}
        </aside>
      </div>

      {showBar && (
        <div className="respond-bar" style={{ bottom: navH + 8 }}>
          <RateBlock l={l} />
          <button className="btn primary" onClick={() => toForm()}><Send size={16} /> {broker ? t('Предложить услуги') : t('Откликнуться')}</button>
        </div>
      )}
      {note && <NoteModal l={l} onClose={() => setNote(false)} onSaved={reload} />}
      {complain && <ComplaintModal listingId={l.id} onClose={() => setComplain(false)} />}
      {ask && (
        <AcceptResponseModal
          r={ask.r}
          mode={ask.mode}
          listingRate={{ rate: l.rate, currency: l.currency }}
          onClose={() => setAsk(null)}
          onConfirm={() => (ask.mode === 'decline' ? decide(ask.r.id, 'decline', t('Отклик отклонён')) : decide(ask.r.id, 'accept', ask.mode === 'broker' ? t('Брокер выбран') : t('Рейс создан')))}
        />
      )}
    </div>
  );
}
