// ИИ-помощник на сайте: «заполнить объявление из текста или фото» и «поиск фразой» (сервер — server/ai.js).
// Помощник только раскладывает текст по полям: объявление человек проверяет и размещает сам обычной кнопкой.
import { useEffect, useRef, useState } from 'react';
import { Camera, Mic, Sparkles, Square } from 'lucide-react';
import { api, ApiError, getLang, prepareUpload, t, useApp } from './core';
import { Modal } from './ui';

export type AiListing = {
  fields: {
    points: string[]; from: string | null; to: string | null; via: string[]; dateFrom: string | null; dateTo: string | null;
    bodyType: string | null; cargoType: string | null; weight: number | null; volume: number | null; trucks: number | null;
    rate: number | null; currency: string | null; payTerms: string[]; loading: string[]; adrClass: number | null;
    loadAddress: string; unloadAddress: string; loadTime: string; brand: string; note: string;
  };
  filled: string[];
  uncertain: string[];
  unresolved: { field: string; name: string }[];
};
export type AiSearch = { kind: 'cargo' | 'truck'; filter: Record<string, string>; unresolved: { field: string; name: string }[] };

/** Названия полей для подсказки «проверьте особенно». */
export const AI_FIELD_L: Record<string, string> = {
  from: 'Откуда', to: 'Куда', via: 'Промежуточный пункт', dateFrom: 'Даты', dateTo: 'Даты', bodyType: 'Тип кузова', cargoType: 'Тип груза',
  weight: 'Вес', volume: 'Объём', trucks: 'Сколько машин нужно', rate: 'Ставка', currency: 'Валюта', payTerms: 'Условия оплаты', loading: 'Загрузка',
  adrClass: 'Класс ADR', loadAddress: 'Адрес погрузки', unloadAddress: 'Адрес выгрузки', loadTime: 'Время погрузки', brand: 'Марка транспорта', note: 'Описание',
};

/**
 * Вызов помощника с согласием: в первый раз показывается окно, что текст уходит на разбор в Anthropic (США),
 * и только после «Согласен» запрос уходит с consent: true. Дальше сервер помнит согласие (его можно отозвать в настройках).
 */
export function useAiCall() {
  const { me, setMe, meta } = useApp();
  const [ask, setAsk] = useState<null | ((ok: boolean) => void)>(null);
  // согласие, данное в этом окне: голос и следующий за ним разбор идут подряд, до обновления me
  const agreed = useRef(false);
  const call = async <T,>(url: string, body: Record<string, unknown>): Promise<T | null> => {
    // согласие, данное до изменения текста (meta.aiConsentFrom), спрашиваем снова
    const given = me?.user.settings?.aiConsent;
    let consent = agreed.current || consent0(given, meta.aiConsentFrom);
    if (!consent) {
      consent = await new Promise<boolean>((res) => setAsk(() => res));
      setAsk(null);
      if (!consent) return null;
    }
    try {
      const r = await api<T>(url, 'POST', { ...body, consent: true });
      agreed.current = true;
      if (me && !consent0(me.user.settings?.aiConsent, meta.aiConsentFrom)) {
        const now = new Date().toISOString();
        setMe({ ...me, user: { ...me.user, settings: { ...me.user.settings, aiConsent: meta.aiConsentFrom && now < meta.aiConsentFrom ? meta.aiConsentFrom : now } } });
      }
      return r;
    } catch (e) {
      // согласие отозвали на другом устройстве — спросим ещё раз
      if (e instanceof ApiError && e.code === 'ai_consent') agreed.current = false;
      if (e instanceof ApiError && e.code === 'ai_consent' && me) setMe({ ...me, user: { ...me.user, settings: { ...me.user.settings, aiConsent: undefined } } });
      throw e;
    }
  };
  const consentModal = ask && (
    <Modal title={t('Помощник ИИ')} onClose={() => ask(false)}>
      <div className="stack">
        <p>{t('Помощник разбирает текст с помощью ИИ компании Anthropic, её серверы — в США. Перед отправкой мы убираем из текста телефоны, почту, ИИН и госномера. С фото так убрать нельзя — не отправляйте фото с личными данными.')}</p>
        {meta.voice && <p>{t('Голос превращает в текст сервис Yandex SpeechKit, его серверы — в Казахстане. Мы запись не храним. Не называйте в ней номера телефонов и документов.')}</p>}
        <p>{t('Помощник только заполняет поля. Проверьте их перед размещением — объявление публикуете вы сами.')}</p>
        <p className="muted small">{t('Согласие можно отозвать в настройках.')}</p>
        <div className="row wrap">
          <button type="button" className="btn primary" onClick={() => ask(true)}>{t('Согласен')}</button>
          <button type="button" className="btn ghost" onClick={() => ask(false)}>{t('Отмена')}</button>
        </div>
      </div>
    </Modal>
  );
  return { call, consentModal };
}
const consent0 = (given: unknown, from?: string) => !!given && (!from || String(given) >= from);

// ---------- голос ----------
const canRecord = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof window.AudioContext === 'function';
const MAX_SEC = 60;

/** Запись → WAV 16 кГц, один канал, 16 бит (так её принимает SpeechKit), в base64. */
function toWav(chunks: Float32Array[], rate: number) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  const step = rate / 16000;
  const n = Math.floor(total / step);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true);
  v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    // усреднение по окну — простой фильтр перед уменьшением частоты
    const a = Math.floor(i * step);
    const b = Math.min(total, Math.floor((i + 1) * step));
    let sum = 0;
    for (let k = a; k < b; k++) sum += all[k];
    const x = Math.max(-1, Math.min(1, b > a ? sum / (b - a) : 0));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { audio: btoa(bin), sec: n / 16000 };
}

/**
 * Кнопка «Сказать»: первое нажатие — запись (до минуты), второе — стоп. Запись уходит на /api/ai/voice,
 * в ответ приходит текст, и дальше всё как с набранным текстом.
 */
export function VoiceButton({ call, onText, disabled }: { call: ReturnType<typeof useAiCall>['call']; onText: (text: string) => void; disabled?: boolean }) {
  const { meta, toast } = useApp();
  const [state, setState] = useState<'idle' | 'rec' | 'send'>('idle');
  const [sec, setSec] = useState(0);
  const rec = useRef<null | { stop: () => void; send: () => void }>(null);
  useEffect(() => () => rec.current?.stop(), []);
  if (!meta.voice || !canRecord()) return null;

  const start = async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch {
      toast(t('Разрешите доступ к микрофону в настройках браузера'), 'error');
      return;
    }
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    proc.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    src.connect(proc);
    proc.connect(ctx.destination);
    const began = Date.now();
    const tick = setInterval(() => {
      const s = Math.floor((Date.now() - began) / 1000);
      setSec(s);
      if (s >= MAX_SEC) finish(true);
    }, 250);
    let done = false;
    const cleanup = () => {
      clearInterval(tick);
      proc.disconnect();
      src.disconnect();
      stream.getTracks().forEach((tr) => tr.stop());
      ctx.close().catch(() => {});
    };
    const finish = async (send: boolean) => {
      if (done) return;
      done = true;
      rec.current = null;
      cleanup();
      const wav = toWav(chunks, ctx.sampleRate);
      if (!send) return setState('idle');
      if (wav.sec < 0.5) {
        setState('idle');
        return toast(t('Не расслышали — скажите ещё раз ближе к микрофону'), 'error');
      }
      setState('send');
      try {
        const lang = getLang();
        const r = await call<{ text: string }>('/ai/voice', { audio: wav.audio, lang: lang === 'kz' ? 'kk' : lang });
        if (r?.text) onText(r.text);
      } catch (e) {
        toast(e instanceof Error ? e.message : t('Не получилось распознать голос — напишите текстом'), 'error');
      } finally {
        setState('idle');
      }
    };
    rec.current = { stop: () => finish(false), send: () => finish(true) };
    setSec(0);
    setState('rec');
  };
  const click = () => {
    if (state === 'idle') start();
    else if (state === 'rec') rec.current?.send();
  };
  const label = state === 'rec' ? t('Стоп · {n} с', { n: sec }) : state === 'send' ? t('Распознаём…') : t('Сказать');
  return (
    <button type="button" className={`btn ${state === 'rec' ? 'danger' : 'soft'} ai-mic`} disabled={disabled || state === 'send'} onClick={click} aria-label={label} title={label}>
      {state === 'rec' ? <Square size={16} /> : <Mic size={16} />} <span className="ai-mic-l">{label}</span>
    </button>
  );
}

/** Карточка «Заполнить из текста или фото» над первым шагом формы объявления. */
export function AiFill({ kind, onFill }: { kind: 'cargo' | 'truck'; onFill: (r: AiListing) => void }) {
  const { toast, meta } = useApp();
  const { call, consentModal } = useAiCall();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const run = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await call<AiListing>('/ai/listing', { kind, ...body });
      if (r) {
        onFill(r);
        setText('');
        setOpen(false);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : t('Помощник сейчас недоступен — заполните вручную'), 'error');
    } finally {
      setBusy(false);
    }
  };
  const photo = async (f: File | undefined) => {
    if (!f) return;
    try {
      const p = await prepareUpload(f);
      if (!/^image\/(jpeg|png|webp)$/.test(p.mime)) throw new Error(t('Фото не подходит: нужен снимок JPG, PNG или WebP'));
      await run({ image: `data:${p.mime};base64,${p.data}`, text });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };
  if (!open) {
    return (
      <button type="button" className="btn soft ai-open" onClick={() => setOpen(true)}>
        <Sparkles size={16} /> {t('Заполнить из текста или фото')}
      </button>
    );
  }
  return (
    <div className="ai-fill">
      <label className="field">
        <span className="field-label"><Sparkles size={16} /> {t('Заполнить из текста или фото')}</span>
        <textarea
          rows={4}
          value={text}
          maxLength={4000}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          placeholder={kind === 'cargo' ? t('Например: Алматы — Астана, завтра, тент 20 т, продукты, 450 000 тг безнал') : t('Например: свободна фура тент 20 т в Костанае с завтра, могу в Алматы или Астану')}
        />
        <span className="field-hint">{meta.voice ? t('Вставьте заявку из WhatsApp или Telegram, сфотографируйте её или нажмите «Сказать» и расскажите голосом. Поля заполнятся — проверьте их и разместите.') : t('Вставьте заявку из WhatsApp или Telegram, сфотографируйте её или надиктуйте микрофоном на клавиатуре телефона. Поля заполнятся — проверьте их и разместите.')}</span>
      </label>
      <div className="row wrap">
        <button type="button" className="btn primary" disabled={busy || !text.trim()} onClick={() => run({ text })}>
          <Sparkles size={16} /> {busy ? t('Разбираем…') : t('Заполнить')}
        </button>
        <VoiceButton
          call={call}
          disabled={busy}
          onText={(said) => {
            const all = text.trim() ? `${text.trim()} ${said}` : said;
            setText(all);
            run({ text: all });
          }}
        />
        <button type="button" className="btn soft" disabled={busy} onClick={() => file.current?.click()}>
          <Camera size={16} /> {t('Фото заявки')}
        </button>
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { photo(e.target.files?.[0]); e.target.value = ''; }} />
        <button type="button" className="btn ghost" disabled={busy} onClick={() => setOpen(false)}>{t('Отмена')}</button>
      </div>
      {consentModal}
    </div>
  );
}

/** Итог разбора над формой: что проверить и какие города выбрать вручную. */
export function AiNote({ r, onClose }: { r: AiListing; onClose: () => void }) {
  const check = [...new Set(r.uncertain.map((k) => t(AI_FIELD_L[k] || k)))];
  return (
    <div className="info-line ai-note" role="status">
      <Sparkles size={16} aria-hidden="true" />
      <div className="stack-s">
        <span>{t('Поля заполнены помощником. Проверьте каждый шаг перед размещением.')}</span>
        {check.length > 0 && <span>{t('Проверьте особенно: {list}', { list: check.join(', ') })}</span>}
        {r.unresolved.map((u) => (
          <span key={u.field + u.name}>{t('Не нашли пункт «{name}» — выберите его в списке', { name: u.name })}</span>
        ))}
      </div>
      <button type="button" className="link" onClick={onClose}>{t('Скрыть')}</button>
    </div>
  );
}

/** Строка «напишите, что ищете» над поиском: фраза → обычный фильтр, который человек видит и может поправить. */
export function AiSearchBox({ onResult }: { onResult: (r: AiSearch) => void }) {
  const { toast } = useApp();
  const { call, consentModal } = useAiCall();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (q = text) => {
    if (!q.trim() || busy) return;
    setBusy(true);
    try {
      const r = await call<AiSearch>('/ai/search', { text: q });
      if (!r) return;
      onResult(r);
      for (const u of r.unresolved) toast(t('Не нашли пункт «{name}» — выберите его в списке', { name: u.name }), 'error');
    } catch (e) {
      toast(e instanceof Error ? e.message : t('Помощник сейчас недоступен — заполните вручную'), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card ai-search" onSubmit={(e) => { e.preventDefault(); run(); }}>
      <Sparkles size={18} aria-hidden="true" className="ai-icon" />
      <input
        value={text}
        maxLength={500}
        onChange={(e) => setText(e.target.value)}
        aria-label={t('Поиск фразой')}
        placeholder={typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches ? t('Тент Костанай — Алматы, завтра') : t('Напишите, что ищете: «тент из Костаная в Алматы на завтра»')}
        enterKeyHint="search"
      />
      <VoiceButton call={call} disabled={busy} onText={(said) => { setText(said); run(said); }} />
      <button type="submit" className="btn primary" disabled={busy || !text.trim()}>{busy ? t('Ищем…') : t('Найти')}</button>
      {consentModal}
    </form>
  );
}
