// Аналитика поведения — Amplitude (план: ../docs/amplitude-plan.md в папке Jolda). Сервер пишет события, которые меняют
// данные: вход, регистрация, объявления, отклики, рейсы, отзывы, оплаты, — одним местом для сайта и приложения.
// Экраны, поиск и нажатия пишут сами сайт и приложение.
//
// Включается ключом AMPLITUDE_API_KEY (ключ приёма событий проекта, из /etc/jolda.env). Без ключа, в тестах и в демо
// ничего не отправляется. AMPLITUDE_ENV=dev — проверка на своём компьютере: события идут и от демо-аккаунтов,
// с пометкой env=dev.
//
// Что уходит: внутренний номер аккаунта («ovi-<id>»), номер устройства Amplitude из заголовка X-Amp-Device (чтобы
// попытки входа склеились с человеком), платформа из X-Ovi-Client и свойства из белого списка у каждого вызова.
// Не уходят: телефоны, имена, компании, тексты, адреса, номера объявлений и рейсов, токены ссылок, IP посетителя.
// Сбой Amplitude не влияет на ответ пользователю.
import { createInstance } from '@amplitude/analytics-node';
import { DEMO } from './lib.js';

const KEY = process.env.AMPLITUDE_API_KEY || '';
const DEV = process.env.AMPLITUDE_ENV === 'dev';
export const analyticsOn = !!KEY && (!DEMO || DEV);
/** Ключ для сайта и приложения (/api/meta): ключ приёма событий публичный, им нельзя читать данные. */
export const analyticsKey = () => (analyticsOn ? KEY : '');
export const analyticsEnv = () => (analyticsOn && DEV ? 'dev' : '');

let client = null;
if (analyticsOn) {
  client = createInstance();
  // AMPLITUDE_SERVER_URL — только для тестов: события уходят в локальную заглушку, а не в Amplitude
  const serverUrl = process.env.AMPLITUDE_SERVER_URL || undefined;
  client.init(KEY, { serverZone: 'US', serverUrl, flushIntervalMillis: serverUrl ? 50 : 10_000, logLevel: 1 /* только ошибки */ }).promise.catch((e) => console.error('[amplitude]', e?.message || e));
}

const PLATFORMS = new Set(['web', 'android', 'ios']);
// номер устройства генерирует SDK Amplitude (UUID, на Android с буквой в конце); чужие строки не берём
const DEVICE = /^[A-Za-z0-9-]{8,64}$/;

/** Кто совершил действие: из запроса (вошедший человек и/или устройство) или явно { userId, deviceId, platform }. */
function actor(who) {
  if (!who) return null;
  const req = who.headers ? who : null;
  const user = req ? req.user : who.user;
  if (user && (user.is_review || (user.is_demo && !DEV))) return null; // проверяющие магазинов и демо — не люди
  const userId = user ? `ovi-${user.id}` : who.userId ? `ovi-${who.userId}` : undefined;
  const rawDevice = req ? req.get('x-amp-device') : who.deviceId;
  const deviceId = rawDevice && DEVICE.test(rawDevice) ? rawDevice : undefined;
  if (!userId && !deviceId) return null; // Amplitude требует хотя бы одно; придумывать номер не будем
  const rawPlatform = req ? req.get('x-ovi-client') : who.platform;
  return {
    user_id: userId,
    device_id: deviceId,
    platform: PLATFORMS.has(rawPlatform) ? rawPlatform : undefined,
    assistant: !!req?.get('x-ovi-assistant'),
  };
}

/**
 * Записать событие. who — запрос Express (req) или { user } / { userId, deviceId, platform } для фоновых действий.
 * props — только типы, коды, страны и числа: свободный текст и личные данные сюда не передавать.
 */
export function track(who, name, props = {}) {
  if (!client) return;
  try {
    const a = actor(who);
    if (!a) return;
    const clean = {};
    for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== null) clean[k] = v;
    if (a.assistant) clean.via_assistant = true;
    if (DEV) clean.env = 'dev';
    client.track(name, clean, { user_id: a.user_id, device_id: a.device_id, platform: a.platform });
  } catch (e) {
    console.error('[amplitude]', e?.message || e);
  }
}

/** Устройство из запроса — запомнить на время входа (вход через WhatsApp подтверждается без запроса этого человека). */
export function deviceOf(req) {
  const d = req.get('x-amp-device');
  return d && DEVICE.test(d) ? d : null;
}
export function platformOf(req) {
  const p = req.get('x-ovi-client');
  return PLATFORMS.has(p) ? p : null;
}

/** При остановке сервера — дослать накопленное. */
export async function flushAnalytics() {
  if (client) await client.flush().promise.catch(() => {});
}
