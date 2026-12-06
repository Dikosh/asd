// Подпись через NCALayer — программу НУЦ РК на компьютере пользователя (ncl.pki.gov.kz). Сайт открывает
// WebSocket на wss://127.0.0.1:13579 и просит модуль kz.gov.pki.knca.basics подписать строку (CMS, подпись отдельно
// от данных). Ключ и пароль человек выбирает в окне NCALayer — сайт их не видит. Проверяет подпись сервер (server/ecp.js).

export class EcpError extends Error {
  constructor(public code: 'no_layer' | 'cancel' | 'failed', message = '') {
    super(message);
  }
}

const URL = 'wss://127.0.0.1:13579';

/** Подписывает base64-строку ключом для подписи. Возвращает CMS в base64. */
export function signWithNcaLayer(data: string, locale: 'kk' | 'ru' = 'ru'): Promise<string> {
  return new Promise((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(URL);
    } catch {
      return reject(new EcpError('no_layer'));
    }
    let opened = false;
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      try { ws.close(); } catch { /* уже закрыт */ }
      fn();
    };
    // NCALayer не запущен — соединение не откроется; ждём недолго, чтобы не висеть
    const timer = setTimeout(() => !opened && finish(() => reject(new EcpError('no_layer'))), 5000);
    ws.onopen = () => {
      opened = true;
      clearTimeout(timer);
      ws.send(JSON.stringify({
        module: 'kz.gov.pki.knca.basics',
        method: 'sign',
        args: {
          allowedStorages: null,
          format: 'cms',
          data,
          signingParams: { decode: true, encapsulate: false, digested: false },
          // только ключи для подписи (не AUTH)
          signerParams: { extKeyUsageOids: ['1.3.6.1.5.5.7.3.4'] },
          locale,
        },
      }));
    };
    ws.onerror = () => finish(() => reject(new EcpError(opened ? 'failed' : 'no_layer')));
    ws.onclose = () => finish(() => reject(new EcpError(opened ? 'failed' : 'no_layer')));
    ws.onmessage = (e) => {
      let m: any;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      // первое сообщение после подключения — версия NCALayer, ответа на подпись в нём нет
      if (m && 'result' in m && m.result?.version) return;
      if (m?.status === true) {
        const r = m.body?.result;
        const cms = Array.isArray(r) ? r[0] : r;
        // status true без результата — человек закрыл окно выбора ключа
        return finish(() => (cms ? resolve(String(cms)) : reject(new EcpError('cancel'))));
      }
      if (m?.status === false) return finish(() => reject(new EcpError('failed', String(m.message || m.details || m.code || ''))));
    };
  });
}
