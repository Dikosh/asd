// Аналитика на сайте — Amplitude (план: docs/amplitude-plan.md в папке Jolda). Сайт пишет только то, чего не видит
// сервер: экраны, выбор способа входа, поиск, помощник ИИ, смену вида. Вход, объявления, отклики, рейсы и оплаты пишет
// сервер (server/analytics.js) — сайт передаёт ему свой номер устройства (заголовок X-Amp-Device), чтобы события
// склеились в одну историю человека.
//
// Ключ приходит от сервера в /api/meta (meta.amplitude): пусто — сайт ничего не отправляет. Автоматический сбор
// нажатий, форм, адресов страниц и запись экрана выключены: на экранах телефоны и переписка. Адрес экрана уходит
// шаблоном — без номеров объявлений, рейсов и токенов ссылок.
// Библиотека подгружается отдельным файлом после запуска: первый экран сайта от неё не тяжелеет. Вызовы до загрузки
// встают в очередь и выполняются по порядку.
type Amp = typeof import('@amplitude/analytics-browser');

let amp: Amp | null = null;
let on = false;
let queue: ((a: Amp) => void)[] = [];
let user: string | undefined;
let env: string | undefined;

const run = (fn: (a: Amp) => void) => {
  if (!on) return;
  if (amp) fn(amp);
  else queue.push(fn);
};

export function initAnalytics(key: string | undefined, mode?: string) {
  if (!key || on) return;
  on = true;
  env = mode || undefined; // «dev» — проверка на своём компьютере, такие люди отфильтровываются в отчётах
  import('@amplitude/analytics-browser').then((a) => {
    a.init(key, {
      serverZone: 'US',
      fetchRemoteConfig: false, // настройки сбора — только из этого кода, не из панели Amplitude
      trackingOptions: { ipAddress: false, language: true, platform: true },
      autocapture: {
        sessions: true,
        attribution: true, // откуда пришли: utm-метки и сайт-источник (реклама, рилсы), без адресов наших страниц
        pageViews: false, // экраны пишем сами шаблоном адреса
        formInteractions: false, fileDownloads: false, elementInteractions: false, frustrationInteractions: false,
        networkTracking: false, webVitals: false, performanceTracking: false, pageUrlEnrichment: false, engagedTimeTracking: false,
      },
      logLevel: a.Types.LogLevel.Error,
    });
    amp = a;
    const pending = queue;
    queue = [];
    for (const fn of pending) fn(a);
  }, () => {
    on = false; // файл не загрузился (обновление сайта, блокировщик) — сайт работает без аналитики
    queue = [];
  });
}

/** Номер устройства Amplitude — для заголовка запросов к серверу. */
export const analyticsDevice = () => amp?.getDeviceId();

/** Событие. Только типы, коды и числа: телефоны, имена, адреса и свободный текст сюда не передавать. */
export function track(name: string, props?: Record<string, string | number | boolean | undefined | null>) {
  const clean: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(props || {})) if (v !== undefined && v !== null) clean[k] = v;
  run((a) => a.track(name, clean));
}

type MeLike = { user: { id: number; role: string; companyRole: string; isAdmin: boolean; settings: Record<string, any> }; company: { verified: string; pro?: boolean } };

/** Вошёл (номер аккаунта и свойства для разрезов) или вышел (null). */
export function analyticsUser(me: MeLike | null, lang: string) {
  run((a) => {
    const id = me ? `ovi-${me.user.id}` : undefined;
    if (id !== user) {
      if (!id && user) a.reset(); // вышел: следующий человек на этом компьютере — новое анонимное устройство
      else if (id) a.setUserId(id);
      user = id;
    }
    if (!me) return;
    const who = new a.Identify()
      .set('role', me.user.role)
      .set('company_role', me.user.companyRole)
      .set('company_verified', me.company.verified === 'verified')
      .set('pro', !!me.company.pro)
      .set('ui', me.user.settings?.ui === 'modern' ? 'modern' : 'classic')
      .set('lang', lang)
      .set('staff', !!me.user.isAdmin);
    if (env) who.set('env', env);
    a.identify(who);
  });
}

/** Адрес экрана без номеров и токенов: /listing/123 → /listing/:id, /d/AbC… → /d/:token. */
export function screenOf(pathname: string) {
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] === 'd' || parts[0] === 't') return `/${parts[0]}/:token`;
  return '/' + parts.map((p) => (/^\d+$/.test(p) ? ':id' : /^[a-z-]{1,24}$/.test(p) ? p : ':x')).join('/');
}

let lastScreen = '';
export function trackScreen(pathname: string) {
  const screen = screenOf(pathname);
  if (screen === lastScreen) return; // тот же экран (смена фильтра, повторный рендер) — не новый просмотр
  lastScreen = screen;
  track('Screen Viewed', { screen });
}
