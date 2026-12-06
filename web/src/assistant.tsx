// Помощник-чат на сайте (сервер — server/assistant.js): панель справа на компьютере, во весь экран на телефоне.
// Помощник сам ищет и показывает, а всё, что меняет данные, приходит карточкой — выполняется только кнопкой «Подтвердить».
import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUp, Bell, BellOff, Check, ChevronRight, Sparkles, Trash2, X } from 'lucide-react';
import { api, ApiError, BODY_L, CARGO_L, fmtDates, KIND_L, Listing, money, num, t, useApp } from './core';
import { RouteTitle, SpecChips } from './listing';
import { useAiCall, VoiceButton } from './ai';

type Filter = Record<string, string>;
type Action = { id: string; tool: string; card: any; status: 'pending' | 'running' | 'done' | 'cancelled' | 'failed' | 'expired'; result: any };
type Done = { tool: string; ok: boolean; result?: any; error?: string; message?: string; vars?: Record<string, string | number> };
type Screen = { screen: string; id?: number; kind?: 'cargo' | 'truck' };
export type ChatMsg = {
  id: number; role: 'user' | 'assistant'; text: string; createdAt?: string;
  search?: { kind: 'cargo' | 'truck'; filter: Filter; total: number; items: Listing[] };
  links?: Screen[]; action?: Action; done?: Done;
};

const qs = (f: Filter) => new URLSearchParams(f).toString();
/** Куда ведёт кнопка экрана из ответа помощника. */
function screenTo(s: Screen, mineKind: string) {
  const k = s.kind || '';
  switch (s.screen) {
    case 'search': case 'searches': return `/search/${k || 'cargo'}`;
    case 'post': return `/my/${k || mineKind}/new`;
    case 'my_listings': return `/my/${k || mineKind}`;
    case 'responses': return '/cabinet/responses';
    case 'trips': return '/cabinet/trips';
    case 'trip': return s.id ? `/trip/${s.id}` : '/cabinet/trips';
    case 'listing': return s.id ? `/listing/${s.id}` : `/my/${mineKind}`;
    case 'notifications': return '/notifications';
    case 'balance': case 'plan': return '/cabinet/balance';
    case 'settings': return '/cabinet/settings';
    case 'support': return '/help/support';
    case 'chats': return '/cabinet/messages';
    default: return '/';
  }
}
const SCREEN_L: Record<string, string> = {
  search: 'Открыть поиск', searches: 'Сохранённые поиски', post: 'Разместить объявление', my_listings: 'Мои объявления', responses: 'Отклики', trips: 'Рейсы',
  trip: 'Открыть рейс', listing: 'Открыть объявление', notifications: 'Уведомления', balance: 'Баланс и тариф', plan: 'Баланс и тариф', settings: 'Настройки',
  support: 'Поддержка', chats: 'Сообщения',
};
const DONE_L: Record<string, string> = {
  create_listing: 'Объявление размещено', save_search: 'Поиск сохранён', toggle_search_alerts: 'Уведомления по поиску изменены', delete_search: 'Поиск удалён',
  set_listing_status: 'Статус объявления изменён', boost_listing: 'Объявление поднято в топ', respond_to_listing: 'Отклик отправлен',
};
const STATUS_L: Record<string, string> = { active: 'Вернуть в поиск', closed: 'Закрыть объявление', archived: 'Убрать в архив' };
const STATUS_BTN: Record<string, string> = { active: 'Вернуть', closed: 'Закрыть', archived: 'В архив' };

/** Подсказки для пустого чата — под роль человека. */
function suggestions(role: string) {
  if (role === 'customer') return ['Найди машину тент из Алматы в Астану на завтра', 'Размести груз: 20 т из Шымкента в Алматы на послезавтра', 'Сколько стоит рейс Алматы — Астана?', 'Покажи отклики на мои грузы'];
  if (role === 'carrier' || role === 'driver') return ['Найди груз из Алматы на завтра под тент 20 т', 'Сохрани поиск Костанай → Алматы и присылай уведомления', 'Какая ставка Шымкент — Алматы?', 'Размести машину: свободна в Астане завтра, тент 20 т'];
  if (role === 'broker') return ['Найди грузы из Китая в Алматы', 'Покажи мои отклики', 'Покажи мои рейсы', 'Сколько стоит рейс Хоргос — Алматы?'];
  return ['Найди груз из Алматы в Астану на завтра', 'Найди машину рефрижератор из Шымкента', 'Сохрани поиск Алматы → Ташкент и присылай уведомления', 'Покажи мои объявления'];
}

export default function AssistantPanel({ onClose }: { onClose: () => void }) {
  const { me, meta, toast } = useApp();
  const { call, consentModal } = useAiCall();
  const nav = useNavigate();
  const [msgs, setMsgs] = useState<ChatMsg[] | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const role = me!.user.role;
  const mineKind = role === 'carrier' || role === 'driver' ? 'truck' : 'cargo';

  const load = async () => {
    try {
      setMsgs((await api<{ messages: ChatMsg[] }>('/assistant')).messages);
      setError('');
    } catch (e) {
      setError((e as Error).message);
      setMsgs((m) => m || []);
    }
  };
  useEffect(() => {
    load();
    input.current?.focus();
    const esc = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, []);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' });
  }, [msgs?.length, sending]);

  const send = async (raw: string) => {
    const q = raw.trim();
    if (!q || sending) return;
    setSending(true);
    setText('');
    const temp: ChatMsg = { id: -Date.now(), role: 'user', text: q };
    setMsgs((m) => [...(m || []), temp]);
    try {
      const r = await call<{ messages: ChatMsg[] }>('/assistant/message', { text: q });
      if (!r) {
        setMsgs((m) => (m || []).filter((x) => x.id !== temp.id));
        setText(q);
      } else setMsgs((m) => [...(m || []).filter((x) => x.id !== temp.id), ...r.messages]);
    } catch (e) {
      setMsgs((m) => (m || []).filter((x) => x.id !== temp.id));
      setText(q);
      toast((e as Error).message, 'error');
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(text);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(text);
    }
  };
  const decide = async (a: Action, yes: boolean) => {
    setMsgs((m) => (m || []).map((x) => (x.action?.id === a.id ? { ...x, action: { ...a, status: yes ? 'running' : 'cancelled' } } : x)));
    try {
      await api(`/assistant/actions/${a.id}/${yes ? 'confirm' : 'cancel'}`, 'POST');
    } catch (e) {
      // отказ правил площадки (нет денег, лимит) придёт и сообщением в чат — тост только при сбое связи
      if (!(e instanceof ApiError) || e.status === 0) toast((e as Error).message, 'error');
    }
    await load();
  };
  const clear = async () => {
    try {
      await api('/assistant', 'DELETE');
      setMsgs([]);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  // на телефоне панель во весь экран: переход по ссылке её закрывает
  const go = (to: string) => {
    nav(to);
    if (window.innerWidth < 900) onClose();
  };

  return (
    <aside className="ast-panel" role="dialog" aria-label={t('Помощник')}>
      <header className="ast-head">
        <Sparkles size={19} className="ast-logo" />
        <b className="grow">{t('Помощник')}</b>
        {!!msgs?.length && (
          <button type="button" className="icon-btn" onClick={clear} aria-label={t('Очистить')} title={t('Очистить')}><Trash2 size={18} /></button>
        )}
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('Закрыть')} title={t('Закрыть')}><X size={20} /></button>
      </header>
      <div className="ast-list" ref={list} aria-live="polite">
        {msgs === null ? (
          <div className="loading" role="status"><span className="sr-only">{t('Загрузка')}</span></div>
        ) : msgs.length === 0 ? (
          <div className="ast-empty">
            <p className="ast-hello">{t('Напишите или скажите, что нужно: найти груз или машину, разместить объявление, сохранить поиск с уведомлениями.')}</p>
            <p className="muted small">{t('Всё, что меняет данные, помощник сначала покажет карточкой — выполнится только после вашего «Подтвердить».')}</p>
            {error && <p className="err small">{error}</p>}
            <div className="ast-sugg">
              {suggestions(role).map((s) => (
                <button key={s} type="button" className="chip-btn" onClick={() => send(t(s))}>{t(s)}</button>
              ))}
            </div>
          </div>
        ) : (
          msgs.map((m) => <Bubble key={m.id} m={m} mineKind={mineKind} go={go} decide={decide} />)
        )}
        {sending && <div className="ast-bubble bot ast-typing" aria-label={t('Помощник печатает')}><i /><i /><i /></div>}
      </div>
      <form className="ast-input" onSubmit={submit}>
        <textarea
          ref={input}
          rows={1}
          value={text}
          maxLength={1000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          placeholder={t('Напишите, что нужно сделать')}
          aria-label={t('Сообщение помощнику')}
        />
        {meta.voice && !text.trim() ? (
          <VoiceButton call={call} onText={(s) => send(s)} disabled={sending} />
        ) : (
          <button type="submit" className="btn primary ast-send" disabled={sending || !text.trim()} aria-label={t('Отправить')} title={t('Отправить')}><ArrowUp size={19} /></button>
        )}
      </form>
      {consentModal}
    </aside>
  );
}

function Bubble({ m, mineKind, go, decide }: { m: ChatMsg; mineKind: string; go: (to: string) => void; decide: (a: Action, yes: boolean) => void }) {
  if (m.role === 'user') return <div className="ast-bubble me">{m.text}</div>;
  return (
    <div className="ast-turn">
      {m.text && <div className="ast-bubble bot">{m.text}</div>}
      {m.search && m.search.items.length > 0 && (
        <div className="ast-cards">
          {m.search.items.map((l) => <MiniListing key={l.id} l={l} go={go} />)}
          {m.search.total > m.search.items.length && (
            <button type="button" className="btn soft small" onClick={() => go(`/search/${m.search!.kind}?${qs(m.search!.filter)}`)}>
              {t('Показать все ({n})', { n: m.search.total })} <ChevronRight size={15} />
            </button>
          )}
        </div>
      )}
      {m.action && <ActionCard a={m.action} go={go} decide={decide} />}
      {m.done && <DoneLine d={m.done} go={go} />}
      {!!m.links?.length && (
        <div className="row wrap ast-links">
          {m.links.map((s, i) => (
            <button key={i} type="button" className="btn soft small" onClick={() => go(screenTo(s, mineKind))}>{t(SCREEN_L[s.screen] || 'Открыть')} <ChevronRight size={15} /></button>
          ))}
        </div>
      )}
    </div>
  );
}

function MiniListing({ l, go }: { l: Listing; go: (to: string) => void }) {
  return (
    <button type="button" className="ast-mini" onClick={() => go(`/listing/${l.id}`)}>
      <RouteTitle points={l.points} />
      <span className="muted small">
        {[fmtDates(l.dateFrom, l.dateTo), l.bodyType ? t(BODY_L[l.bodyType]) : '', l.weight != null ? `${num(l.weight)} ${t('т')}` : ''].filter(Boolean).join(' · ')}
      </span>
      <b className="small">{money(l.rate, l.currency)}</b>
    </button>
  );
}

function ActionCard({ a, go, decide }: { a: Action; go: (to: string) => void; decide: (a: Action, yes: boolean) => void }) {
  const { cityName } = useApp();
  const c = a.card || {};
  let title = '';
  let verb = t('Подтвердить');
  let danger = false;
  let body: React.ReactNode = null;
  const searchLine = (s: any) => (
    <>
      <b>{s.name}</b>
      <span className="muted small">
        {[t(KIND_L[s.kind]), s.params.from || s.params.to ? `${s.params.from ? cityName(s.params.from) : t('Любой город')} → ${s.params.to ? cityName(s.params.to) : t('Любой город')}` : '', s.params.body ? t(BODY_L[s.params.body]) : '', s.params.cargoType ? t(CARGO_L[s.params.cargoType]) : '']
          .filter(Boolean).join(' · ')}
      </span>
    </>
  );
  const listingLine = (l: any) => (
    <>
      <RouteTitle points={l.points} />
      <span className="muted small">{fmtDates(l.dateFrom, l.dateTo)}{l.id ? ` · №${l.id}` : ''}</span>
    </>
  );
  switch (a.tool) {
    case 'create_listing': {
      const l = c.listing;
      title = l.kind === 'truck' ? t('Новое объявление: транспорт') : t('Новое объявление: груз');
      verb = t('Разместить');
      body = (
        <>
          {listingLine(l)}
          <SpecChips l={{ kind: l.kind, cargoType: l.cargoType, bodyType: l.bodyType, weight: l.weight, volume: l.volume, loading: l.loading || [], brand: l.brand, adrClass: l.adrClass }} />
          <b>{money(l.rate, l.currency)}</b>
          {l.description && <span className="small">{l.description}</span>}
        </>
      );
      break;
    }
    case 'save_search':
      title = t('Сохранить поиск');
      verb = t('Сохранить');
      body = <>{searchLine(c.search)}<span className="small row">{c.search.notify ? <><Bell size={14} /> {t('Присылать уведомления о новых объявлениях')}</> : <><BellOff size={14} /> {t('Без уведомлений')}</>}</span></>;
      break;
    case 'toggle_search_alerts':
      title = c.search.notify ? t('Включить уведомления') : t('Выключить уведомления');
      verb = c.search.notify ? t('Включить') : t('Выключить');
      body = searchLine(c.search);
      break;
    case 'delete_search':
      title = t('Удалить сохранённый поиск');
      verb = t('Удалить');
      danger = true;
      body = searchLine(c.search);
      break;
    case 'set_listing_status':
      title = t(STATUS_L[c.status] || 'Изменить статус');
      verb = t(STATUS_BTN[c.status] || 'Подтвердить');
      body = listingLine(c.listing);
      break;
    case 'boost_listing':
      title = t('Поднять в топ на сутки');
      verb = c.price > 0 ? t('Поднять за {sum}', { sum: money(c.price) }) : t('Поднять');
      body = <>{listingLine(c.listing)}<span className="small">{c.price > 0 ? t('Спишется {sum} с баланса компании', { sum: money(c.price) }) : t('Входит в тариф Pro')}</span></>;
      break;
    case 'respond_to_listing':
      title = t('Отклик на объявление');
      verb = t('Откликнуться');
      body = (
        <>
          {listingLine(c.listing)}
          <span className="small ast-quote">{c.response.message}</span>
          {c.response.price && <b className="small">{t('Ваша цена')}: {money(c.response.price, c.response.currency)}</b>}
        </>
      );
      break;
  }
  const state: Record<string, string> = { running: 'Выполняется…', done: 'Выполнено', cancelled: 'Отменено', failed: 'Не получилось', expired: 'Время на подтверждение вышло — попросите помощника ещё раз' };
  return (
    <div className={`ast-action ${a.status}`}>
      <span className="ast-action-title">{title}</span>
      <div className="ast-action-body">{body}</div>
      {a.status === 'pending' ? (
        <div className="row wrap">
          <button type="button" className={`btn ${danger ? 'danger' : 'primary'}`} onClick={() => decide(a, true)}><Check size={16} /> {verb}</button>
          <button type="button" className="btn ghost" onClick={() => decide(a, false)}>{t('Отмена')}</button>
        </div>
      ) : (
        <span className={`small ast-action-state ${a.status}`}>{t(state[a.status] || a.status)}</span>
      )}
    </div>
  );
}

function DoneLine({ d, go }: { d: Done; go: (to: string) => void }) {
  if (!d.ok) {
    return (
      <div className="ast-bubble bot ast-err">
        {d.message ? t(d.message, d.vars) : t('Не получилось')}
        {d.error === 'balance' && <button type="button" className="btn soft small" onClick={() => go('/cabinet/balance')}>{t('Пополнить баланс')}</button>}
      </div>
    );
  }
  const id = d.result?.id;
  return (
    <div className="ast-bubble bot ast-ok">
      <Check size={16} /> {t(DONE_L[d.tool] || 'Готово')}
      {d.tool === 'create_listing' && id && <button type="button" className="btn soft small" onClick={() => go(`/listing/${id}`)}>{t('Открыть объявление')}</button>}
      {d.tool === 'respond_to_listing' && <button type="button" className="btn soft small" onClick={() => go('/cabinet/responses')}>{t('Отклики')}</button>}
    </div>
  );
}
