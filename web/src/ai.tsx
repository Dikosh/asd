// ИИ-помощник на сайте: «заполнить объявление из текста или фото» и «поиск фразой» (сервер — server/ai.js).
// Помощник только раскладывает текст по полям: объявление человек проверяет и размещает сам обычной кнопкой.
import { useRef, useState } from 'react';
import { Camera, Sparkles } from 'lucide-react';
import { api, ApiError, prepareUpload, t, useApp } from './core';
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
  const { me, setMe } = useApp();
  const [ask, setAsk] = useState<null | ((ok: boolean) => void)>(null);
  const call = async <T,>(url: string, body: Record<string, unknown>): Promise<T | null> => {
    let consent = !!me?.user.settings?.aiConsent;
    if (!consent) {
      consent = await new Promise<boolean>((res) => setAsk(() => res));
      setAsk(null);
      if (!consent) return null;
    }
    try {
      const r = await api<T>(url, 'POST', { ...body, consent: true });
      if (me && !me.user.settings?.aiConsent) setMe({ ...me, user: { ...me.user, settings: { ...me.user.settings, aiConsent: new Date().toISOString() } } });
      return r;
    } catch (e) {
      // согласие отозвали на другом устройстве — спросим ещё раз
      if (e instanceof ApiError && e.code === 'ai_consent' && me) setMe({ ...me, user: { ...me.user, settings: { ...me.user.settings, aiConsent: undefined } } });
      throw e;
    }
  };
  const consentModal = ask && (
    <Modal title={t('Помощник ИИ')} onClose={() => ask(false)}>
      <div className="stack">
        <p>{t('Помощник разбирает текст с помощью ИИ компании Anthropic, её серверы — в США. Перед отправкой мы убираем из текста телефоны, почту, ИИН и госномера. С фото так убрать нельзя — не отправляйте фото с личными данными.')}</p>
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

/** Карточка «Заполнить из текста или фото» над первым шагом формы объявления. */
export function AiFill({ kind, onFill }: { kind: 'cargo' | 'truck'; onFill: (r: AiListing) => void }) {
  const { toast } = useApp();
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
        <span className="field-hint">{t('Вставьте заявку из WhatsApp или Telegram, сфотографируйте её или надиктуйте микрофоном на клавиатуре телефона. Поля заполнятся — проверьте их и разместите.')}</span>
      </label>
      <div className="row wrap">
        <button type="button" className="btn primary" disabled={busy || !text.trim()} onClick={() => run({ text })}>
          <Sparkles size={16} /> {busy ? t('Разбираем…') : t('Заполнить')}
        </button>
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
  const run = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const r = await call<AiSearch>('/ai/search', { text });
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
      <button type="submit" className="btn primary" disabled={busy || !text.trim()}>{busy ? t('Ищем…') : t('Найти')}</button>
      {consentModal}
    </form>
  );
}
