// Вход по номеру телефона и регистрация одной формой; для гостей — витрина свежих объявлений.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, BadgeCheck, FileCheck2, Lock, MapPinned, MessageCircle, Phone, Send, Users } from 'lucide-react';
import { api, ApiError, BODY_L, CARGO_L, fmtDates, getLang, Me, money, num, KIND_L, ROLE_HINT, ROLE_L, t, useApp, useLoad, waLink } from '../core';
import { Field, LangSwitch, Logo, Select } from '../ui';
import { track } from '../analytics';

const CODES = [
  { value: '+7', label: '🇰🇿 +7' }, { value: '+998', label: '🇺🇿 +998' }, { value: '+996', label: '🇰🇬 +996' }, { value: '+992', label: '🇹🇯 +992' },
  { value: '+993', label: '🇹🇲 +993' }, { value: '+86', label: '🇨🇳 +86' }, { value: '+375', label: '🇧🇾 +375' }, { value: '+994', label: '🇦🇿 +994' },
  { value: '+995', label: '🇬🇪 +995' }, { value: '+90', label: '🇹🇷 +90' },
];
// сколько цифр номера после кода страны и пример — кнопка и подсказка по стране, а не казахстанские для всех
const PHONE_LEN: Record<string, [number, string]> = {
  '+7': [10, '701 123 45 67'], '+998': [9, '90 123 45 67'], '+996': [9, '700 123 456'], '+992': [9, '90 123 4567'], '+993': [8, '65 12 34 56'],
  '+86': [11, '131 2345 6789'], '+375': [9, '29 123 45 67'], '+994': [9, '50 123 45 67'], '+995': [9, '555 12 34 56'], '+90': [10, '532 123 45 67'],
};
interface Invite { name: string; companyName: string; companyForm: string; role: string }
interface PublicListing { id: number; kind: 'cargo' | 'truck' | 'relocation'; points: string[]; bodyType: string | null; cargoType: string | null; weight: number | null; dateFrom: string; dateTo: string; rate: number | null; currency: string; distanceKm: number }

export default function AuthPage() {
  const { meta, setMe, act, routeName, toast } = useApp();
  const [step, setStep] = useState<'phone' | 'code' | 'wa' | 'reg'>('phone');
  const [prefix, setPrefix] = useState('+7');
  const [number, setNumber] = useState('');
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState('');
  // код входа приходит по SMS или в Telegram (бот); tgUrl — ссылка на чат с ботом, tgSent — код уже там (номер привязан)
  const [via, setVia] = useState<'sms' | 'telegram'>('sms');
  const [tgUrl, setTgUrl] = useState('');
  const [tgSent, setTgSent] = useState(false);
  // вход через WhatsApp: ссылка с готовым сообщением, число для нового устройства и получил ли сервер сообщение
  const [waUrl, setWaUrl] = useState('');
  const [waPick, setWaPick] = useState('');
  const [waSent, setWaSent] = useState(false);
  const [regToken, setRegToken] = useState('');
  const [invite, setInvite] = useState<Invite | null>(null);
  const [join, setJoin] = useState(true);
  const [accept, setAccept] = useState(false);
  const [reg, setReg] = useState({ name: '', email: '', companyName: '', companyForm: '', role: 'customer' });
  const [busy, setBusy] = useState(false);
  // повторная отправка кода — не чаще раза в минуту
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((n) => n - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);
  const phoneInput = useRef<HTMLInputElement>(null);
  const feed = useLoad(() => api<PublicListing[]>('/public/listings').catch(() => []));
  // гость пришёл по ссылке на объявление (её переслали в WhatsApp или Telegram): показываем, что там, — после входа оно откроется само
  const sharedId = /^\/listing\/(\d+)$/.exec(useLocation().pathname)?.[1];
  // «закрыто» — только когда сервер так и ответил (404); перегрузка или нет связи — другое сообщение
  const sharedLoad = useLoad(() => (sharedId ? api<PublicListing>(`/public/listings/${sharedId}`).catch((e) => (e instanceof ApiError && e.status === 404 ? null : 'failed' as const)) : Promise.resolve(null)), [sharedId]);
  const shared = { data: sharedLoad.data === 'failed' ? null : sharedLoad.data, failed: sharedLoad.data === 'failed' };
  // пришёл по ссылке на груз — скорее всего, он перевозчик; на машину — заказчик (роль по умолчанию)
  useEffect(() => { if (shared.data?.kind === 'cargo') setReg((r) => ({ ...r, role: 'carrier' })); }, [shared.data?.kind]);
  const toLogin = () => { phoneInput.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); phoneInput.current?.focus({ preventScroll: true }); };
  // «+7 701…», «8 701…» и «701…» при коде +7 — один и тот же номер
  const local = (() => {
    const d = number.replace(/\D/g, '');
    return prefix === '+7' && d.length === 11 && (d[0] === '7' || d[0] === '8') ? d.slice(1) : d;
  })();
  const phone = prefix + local;
  const [phoneLen, phoneEx] = PHONE_LEN[prefix] || [10, '701 123 45 67'];
  const phoneOk = local.length === phoneLen;
  // кнопки входа не бледнеют: при нажатии с неполным номером говорим, чего не хватает
  const needPhone = t('Введите номер полностью: {n} цифр, например {ex}', { n: phoneLen, ex: phoneEx });
  const [phoneTried, setPhoneTried] = useState(false);
  const withPhone = (fn: () => unknown) => () => {
    if (phoneOk) return fn();
    setPhoneTried(true);
    toast(needPhone, 'error');
    phoneInput.current?.focus();
  };
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    await act(fn);
    setBusy(false);
  };
  const joining = !!invite && join;
  // водителю своя компания не нужна: сервер заведёт запись на его имя без формы ИП/ТОО
  const isDriver = reg.role === 'driver';
  // чего не хватает для регистрации — показываем словами, а не только серой кнопкой
  const regMissing = [
    reg.name.trim().length < 2 && t('ФИО'),
    !joining && !isDriver && !reg.companyForm && t('форма компании (ТОО или ИП)'),
    !joining && !isDriver && reg.companyName.trim().length < 2 && t('наименование компании'),
    !accept && t('согласие с правилами'),
  ].filter(Boolean) as string[];

  const canSms = meta.login?.sms ?? true;
  const canTelegram = !!meta.login?.telegram;
  const canWhatsapp = !!meta.login?.whatsapp;
  const smsButton = canSms || (!canTelegram && !canWhatsapp);
  const requestCode = (how: 'sms' | 'telegram' = via) =>
    run(async () => {
      track('Login Started', { method: how });
      const r = await api('/auth/request-code', 'POST', how === 'telegram' ? { phone, via: 'telegram' } : { phone });
      setVia(how);
      setTgUrl(r.telegramUrl || '');
      setTgSent(!!r.sent);
      setDevCode(r.devCode || '');
      setCode('');
      setWait(60);
      setStep('code');
    });
  /** Номер подтверждён: либо вход, либо регистрация. */
  const confirmed = (r: { registered: boolean; regToken: string; invite: Invite | null }) => {
    if (r.registered) return setMe(r as unknown as Me);
    setRegToken(r.regToken);
    setInvite(r.invite);
    setJoin(!!r.invite);
    if (r.invite?.name) setReg((x) => ({ ...x, name: r.invite!.name }));
    setStep('reg');
  };
  const verify = () => run(async () => confirmed(await api('/auth/verify', 'POST', { phone, code })));
  const requestWhatsapp = () =>
    run(async () => {
      track('Login Started', { method: 'whatsapp' });
      const r = await api('/auth/request-code', 'POST', { phone, via: 'whatsapp', lang: getLang() });
      setWait(60);
      // без ссылки — у номера постоянный код (проверяющий магазина приложений): он вводится как обычный
      if (!r.whatsappUrl) {
        setVia('sms');
        setDevCode('');
        setCode('');
        return setStep('code');
      }
      setWaUrl(r.whatsappUrl);
      setWaPick(r.pick || '');
      setWaSent(false);
      setStep('wa');
    });
  // пока человек в WhatsApp, спрашиваем сервер, подтверждён ли вход; вернулся на страницу — спрашиваем сразу
  useEffect(() => {
    if (step !== 'wa') return;
    let off = false;
    let asking = false;
    const ask = async () => {
      if (off || asking || document.hidden) return;
      asking = true;
      try {
        const r = await api('/auth/whatsapp', 'POST', { phone });
        if (off) return;
        if (r.wait) setWaSent(!!r.sent);
        else {
          off = true;
          confirmed(r);
        }
      } catch (e) {
        // связь пропала или сервер занят — спросим ещё раз; вход отклонён или истёк — начинаем заново
        if (!off && e instanceof ApiError && e.code.startsWith('wa_')) {
          off = true;
          toast(e.message, 'error');
          setStep('phone');
        }
      } finally {
        asking = false;
      }
    };
    const id = setInterval(ask, 3000);
    document.addEventListener('visibilitychange', ask);
    return () => {
      off = true;
      clearInterval(id);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [step, waUrl]);
  const register = () =>
    run(async () => {
      try {
        setMe(await api<Me>('/auth/register', 'POST', joining ? { regToken, name: reg.name, email: reg.email, joinInvite: true, accept } : { regToken, ...reg, ...(isDriver ? { companyName: reg.name.trim(), companyForm: '' } : {}), accept }));
      } catch (e) {
        // подтверждение номера устарело (долго заполняли) — назад к номеру; введённые имя и компания остаются
        if (e instanceof ApiError && e.code === 'code_expired') setStep('phone');
        throw e;
      }
    });
  const demo = (role: string) => run(async () => setMe(await api<Me>('/auth/demo', 'POST', { role })));

  const features = [
    { icon: <MapPinned size={22} />, title: t('GPS-рейсы'), text: t('Заказчик видит машину на карте и этап пути, получатель — по ссылке без регистрации.') },
    { icon: <BadgeCheck size={22} />, title: t('Проверенные компании'), text: t('БИН, документы, рейтинг по отзывам и чёрный список — до начала сделки.') },
    { icon: <Users size={22} />, title: t('Все участники в одном месте'), text: t('Заказчик, перевозчик, логист, брокер и водитель работают в одной системе.') },
    { icon: <FileCheck2 size={22} />, title: t('Сделка под контролем'), text: t('Отклик, чат, рейс, статус и отзыв — в одной цепочке, ничего не теряется.') },
  ];

  return (
    <div className="auth">
      <section className="auth-hero">
        <div className="auth-hero-top">
          <Logo />
          <LangSwitch />
        </div>
        <h1>{t('Биржа грузоперевозок: грузы, транспорт и логистика в одном месте')}</h1>
        <p className="lead">{t('Казахстан и международные перевозки. Размещайте объявления, откликайтесь, договаривайтесь в чате и ведите рейс с GPS.')}</p>
      </section>
      <section className="auth-more">
        <ul className="features">
          {features.map((f) => (
            <li key={f.title}>
              <span className="feature-icon">{f.icon}</span>
              <div><b>{f.title}</b><p>{f.text}</p></div>
            </li>
          ))}
        </ul>
        {sharedId && !sharedLoad.loading && (
          <div className="feed shared">
            <b>{t('Объявление по вашей ссылке')}</b>
            {shared.data ? (
              <button className="feed-item" onClick={toLogin}>
                <span className={`tag ${shared.data.kind}`}>{t(KIND_L[shared.data.kind])}</span>
                <span className="feed-route">{routeName(shared.data.points)}</span>
                <span className="feed-meta">
                  {[shared.data.cargoType && t(CARGO_L[shared.data.cargoType]), shared.data.bodyType && t(BODY_L[shared.data.bodyType]), shared.data.weight && `${shared.data.weight} ${t('т')}`,
                    shared.data.distanceKm && `${num(shared.data.distanceKm)} ${t('км')}`, fmtDates(shared.data.dateFrom, shared.data.dateTo)].filter(Boolean).join(' · ')}
                </span>
                <span className="feed-rate">{money(shared.data.rate, shared.data.currency)} <Lock size={12} /></span>
              </button>
            ) : shared.failed ? <span className="muted small">{t('Не удалось загрузить объявление — обновите страницу через минуту.')}</span>
            : <span className="muted small">{t('Это объявление уже закрыто. Войдите — в поиске есть похожие.')}</span>}
            {shared.data && <span className="muted small">{t('Войдите, чтобы увидеть контакты и откликнуться')}</span>}
          </div>
        )}
        {feed.data && feed.data.length > 0 && (
          <div className="feed">
            <b>{t('Свежие объявления')}</b>
            {feed.data.slice(0, 5).map((l) => (
              <button key={l.id} className="feed-item" onClick={() => { toast(t('Войдите, чтобы увидеть контакты и откликнуться')); phoneInput.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); phoneInput.current?.focus({ preventScroll: true }); }}>
                <span className={`tag ${l.kind}`}>{t(KIND_L[l.kind])}</span>
                <span className="feed-route">{routeName([l.points[0], l.points[l.points.length - 1]])}</span>
                <span className="feed-meta">
                  {[l.cargoType && t(CARGO_L[l.cargoType]), l.bodyType && t(BODY_L[l.bodyType]), l.weight && `${l.weight} ${t('т')}`, fmtDates(l.dateFrom, l.dateTo)].filter(Boolean).join(' · ')}
                </span>
                <span className="feed-rate">{money(l.rate, l.currency)} <Lock size={12} /></span>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="auth-panel">
        <form className="card auth-card" onSubmit={(e) => { e.preventDefault(); step === 'phone' ? withPhone(() => (smsButton ? requestCode('sms') : canTelegram ? requestCode('telegram') : requestWhatsapp()))() : step === 'code' ? verify() : step === 'reg' && register(); }}>
          {step === 'phone' && (
            <>
              <h2>{t('Вход и регистрация')}</h2>
              <p className="muted">{t('Введите номер — пришлём код. Если аккаунта нет, создадим его за минуту.')}</p>
              <Field label={t('Номер телефона')}>
                <div className="phone-row">
                  <Select value={prefix} onChange={setPrefix} options={CODES} label={t('Код страны')} />
                  <input ref={phoneInput} type="tel" inputMode="tel" autoFocus placeholder={phoneEx} value={number} onChange={(e) => setNumber(e.target.value)} autoComplete="tel-national" />
                </div>
              </Field>
              {smsButton && <button className="btn primary block" disabled={busy}>{t('Получить код')}</button>}
              {canTelegram && (
                <button type={canSms ? 'button' : 'submit'} className={`btn ${canSms ? 'soft' : 'primary'} block`} disabled={busy} onClick={canSms ? withPhone(() => requestCode('telegram')) : undefined}>
                  <Send size={16} /> {t('Получить код в Telegram')}
                </button>
              )}
              {canWhatsapp && (
                <button type={smsButton || canTelegram ? 'button' : 'submit'} className={`btn ${smsButton || canTelegram ? 'soft' : 'primary'} block`} disabled={busy} onClick={smsButton || canTelegram ? withPhone(requestWhatsapp) : undefined}>
                  <MessageCircle size={16} /> {t('Войти через WhatsApp')}
                </button>
              )}
              {!phoneOk && (phoneTried || number.replace(/\D/g, '').length > 0) && <p className={phoneTried ? 'field-error' : 'muted small'}>{needPhone}</p>}
            </>
          )}
          {step === 'code' && (
            <>
              <h2>{via === 'telegram' ? t('Код из Telegram') : t('Код из SMS')}</h2>
              {via !== 'telegram' && <p className="muted">{t('Отправили код на {phone}', { phone })}</p>}
              {via === 'telegram' && (
                <>
                  <p className="muted">
                    {tgSent
                      ? t('Код отправлен в Telegram, в чат с ботом @{bot}. Скопируйте его там и введите здесь.', { bot: meta.login?.telegram || '' })
                      : t('Нажмите «Открыть Telegram», запустите бота @{bot} и нажмите «Поделиться номером». Бот пришлёт код — введите его здесь.', { bot: meta.login?.telegram || '' })}
                  </p>
                  {tgUrl && <a className="btn soft block" href={tgUrl} target="_blank" rel="noopener noreferrer"><Send size={16} /> {t('Открыть Telegram')}</a>}
                </>
              )}
              {devCode && <div className="demo-note">{t('Демо-режим: SMS не отправляется, ваш код')} <b>{devCode}</b></div>}
              <Field label={t('Код')}>
                <input className="code-input" inputMode="numeric" autoFocus maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoComplete="one-time-code" />
              </Field>
              <button className="btn primary block" disabled={busy || code.length < 6}>{t('Продолжить')}</button>
              <button type="button" className="btn ghost block" disabled={busy || wait > 0} onClick={() => requestCode()}>{wait > 0 ? t('Отправить код ещё раз через {n} с', { n: wait }) : t('Отправить код ещё раз')}</button>
              <button type="button" className="btn ghost block" onClick={() => setStep('phone')}>{t('Изменить номер')}</button>
            </>
          )}
          {step === 'wa' && (
            <>
              <h2>{t('Вход через WhatsApp')}</h2>
              <ol className="wa-steps">
                <li>{t('Нажмите «Открыть WhatsApp» и отправьте готовое сообщение с номера {phone}.', { phone })}</li>
                {waPick && <li>{t('Вам ответят в чате. Напишите туда число:')} <b className="wa-pick">{waPick}</b></li>}
                <li>{t('Вернитесь сюда — вход откроется сам.')}</li>
              </ol>
              {waPick && <p className="muted small">{t('Пишите в чат только число с этого экрана. Если число вам назвал кто-то другой — это мошенники.')}</p>}
              <a className="btn primary block" href={waUrl} target="_blank" rel="noopener noreferrer"><MessageCircle size={16} /> {t('Открыть WhatsApp')}</a>
              <p className="muted small" aria-live="polite">{waSent ? t('Сообщение получено. Ждём число в чате…') : t('Ждём ваше сообщение…')}</p>
              <button type="button" className="btn ghost block" disabled={busy || wait > 0} onClick={requestWhatsapp}>{wait > 0 ? t('Начать заново через {n} с', { n: wait }) : t('Начать заново')}</button>
              <button type="button" className="btn ghost block" onClick={() => setStep('phone')}>{t('Изменить номер')}</button>
            </>
          )}
          {/* человеку, которому не пришёл код, больше некуда обратиться: форма обращения — только после входа */}
          {step !== 'reg' && (meta.support.phone || meta.support.telegram) && (
            <div className="stack-s">
              <span className="muted small">{t('Не получается войти? Напишите в поддержку')}</span>
              <div className="row wrap">
                {meta.support.phone && <a className="btn soft" href={`tel:${meta.support.phone}`}><Phone size={16} /> {meta.support.phone}</a>}
                {meta.support.phone && <a className="btn soft wa" href={waLink(meta.support.phone)} target="_blank" rel="noreferrer"><MessageCircle size={16} /> WhatsApp</a>}
                {meta.support.telegram && <a className="btn soft" href={meta.support.telegram} target="_blank" rel="noreferrer"><Send size={16} /> Telegram</a>}
              </div>
            </div>
          )}
          {step === 'reg' && (
            <>
              <h2>{t('Регистрация')}</h2>
              {invite ? (
                <div className="invite-box">
                  <b>{t('Вас пригласили в компанию «{name}»', { name: `${invite.companyForm ? `${invite.companyForm} ` : ''}${invite.companyName}` })}</b>
                  {/* выбор из двух — вкладками того же вида, что везде */}
                  <div className="tabs">
                    <button type="button" className={join ? 'on' : ''} aria-pressed={join} onClick={() => setJoin(true)}>{t('Присоединиться')}</button>
                    <button type="button" className={!join ? 'on' : ''} aria-pressed={!join} onClick={() => setJoin(false)}>{t('Создать свою компанию')}</button>
                  </div>
                </div>
              ) : (
                <p className="muted">{t('Номер {phone} подтверждён. Осталось немного — расскажите о себе.', { phone })}</p>
              )}
              <Field label={t('ФИО')}>
                <input autoFocus required minLength={2} maxLength={100} value={reg.name} onChange={(e) => setReg({ ...reg, name: e.target.value })} autoComplete="name" />
              </Field>
              <Field label={t('Почта (необязательно)')}>
                <input type="email" maxLength={120} value={reg.email} onChange={(e) => setReg({ ...reg, email: e.target.value })} autoComplete="email" />
              </Field>
              {!joining && (
                <>
                  <div className="field">
                    <span className="field-label">{t('Кто вы')}</span>
                    <div className="role-grid">
                      {meta.roles.map((r) => (
                        <button type="button" key={r} className={`role ${reg.role === r ? 'on' : ''}`} aria-pressed={reg.role === r} onClick={() => setReg({ ...reg, role: r })}>
                          <b>{t(ROLE_L[r])}</b>
                          <span>{t(ROLE_HINT[r])}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  {isDriver ? (
                    <p className="muted small">{t('Компания водителю не нужна. Работаете у перевозчика? Попросите его добавить ваш номер в «Команду» — рейсы компании появятся у вас сами.')}</p>
                  ) : (
                    <Field label={t('Наименование компании')} hint={t('Работаете один? Выберите ИП и впишите свою фамилию.')}>
                      <div className="phone-row">
                        <Select value={reg.companyForm} onChange={(v) => setReg({ ...reg, companyForm: v })} placeholder={t('Форма')} options={[{ value: 'ТОО', label: t('ТОО') }, { value: 'ИП', label: t('ИП') }]} />
                        <input required minLength={2} maxLength={120} value={reg.companyName} onChange={(e) => setReg({ ...reg, companyName: e.target.value })} placeholder={t('Без кавычек и формы')} autoComplete="organization" />
                      </div>
                    </Field>
                  )}
                </>
              )}
              <label className="switch small consent">
                <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
                <span>{t('Принимаю правила платформы и согласен на обработку персональных данных')}. <Link to="/rules" target="_blank">{t('Читать правила')}</Link> · <Link to="/privacy" target="_blank">{t('Политика конфиденциальности')}</Link></span>
              </label>
              <button className="btn primary block" disabled={busy || regMissing.length > 0}>{joining ? t('Присоединиться') : t('Зарегистрироваться')}</button>
              {regMissing.length > 0 && <p className="muted small">{t('Осталось заполнить')}: {regMissing.join(', ')}</p>}
              <button type="button" className="btn ghost block" onClick={() => setStep('phone')}>{t('Изменить номер')}</button>
            </>
          )}
        </form>

        {meta.demo && step === 'phone' && (
          <div className="card demo-card">
            <b>{t('Демо-доступ')}</b>
            <p className="muted small">{t('Посмотрите платформу глазами любого участника — с готовыми данными.')}</p>
            <div className="chips-select">
              {[...meta.roles, 'admin'].map((r) => (
                <button key={r} className="chip-btn" disabled={busy} onClick={() => demo(r)}>
                  {r === 'admin' ? t('Админ (арбитраж)') : t(ROLE_L[r])}
                </button>
              ))}
            </div>
          </div>
        )}
        <Link to="/rules" className="link center-link">{t('Правила платформы')} <ArrowRight size={14} /></Link>
        <Link to="/privacy" className="link center-link">{t('Политика конфиденциальности')} <ArrowRight size={14} /></Link>
      </section>
    </div>
  );
}
