// 外部への通信を、プログラムの側でも止める「関所」です。
//
// 使用している MediaPipe には、利用状況の統計を Google のサーバーへ送る処理が含まれています
// （1分ごと。映像そのものではありませんが、このアプリは「外部に送信しない」ことを要件としているため止めます）。
// 通信制限（CSP）でもブロックしていますが、念のためここでも、自分の PC（同じ配信元）以外への
// fetch / XMLHttpRequest / sendBeacon / WebSocket をすべて拒否し、拒否した回数を記録します。
//
// このファイルは、ほかのどのライブラリよりも先に読み込むこと（main.ts と tracker.worker.ts の先頭で import）。

type Scope = typeof globalThis & {
  __avacamBlocked?: number;
  __avacamOnBlocked?: (url: string) => void;
};

const scope = globalThis as Scope;

function isAllowed(input: string | URL): boolean {
  try {
    const url = new URL(String(input), scope.location.href);
    // 自分の PC 内（同じ配信元）と、PC 内の一時データ（blob: / data:）だけを許可する
    return url.origin === scope.location.origin || url.protocol === 'blob:' || url.protocol === 'data:';
  } catch {
    return false;
  }
}

function block(url: string): never {
  scope.__avacamBlocked = (scope.__avacamBlocked ?? 0) + 1;
  scope.__avacamOnBlocked?.(url);
  console.warn('[AvaCam] 外部への通信をブロックしました:', url);
  throw new TypeError('AvaCam: 外部への通信は許可されていません');
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

if (!(scope as { __avacamGuarded?: boolean }).__avacamGuarded) {
  (scope as { __avacamGuarded?: boolean }).__avacamGuarded = true;

  // fetch
  const originalFetch = scope.fetch.bind(scope);
  scope.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (!isAllowed(url)) {
      try {
        block(url);
      } catch (e) {
        return Promise.reject(e);
      }
    }
    return originalFetch(input, init);
  };

  // XMLHttpRequest
  if (typeof XMLHttpRequest !== 'undefined') {
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      if (!isAllowed(url)) block(String(url));
      return (originalOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof XMLHttpRequest.prototype.open;
  }

  // sendBeacon（画面側のみ存在）
  if (typeof navigator !== 'undefined' && 'sendBeacon' in navigator) {
    const originalBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
      if (!isAllowed(url)) {
        scope.__avacamBlocked = (scope.__avacamBlocked ?? 0) + 1;
        scope.__avacamOnBlocked?.(String(url));
        return false;
      }
      return originalBeacon(url, data);
    };
  }

  // WebSocket（開発サーバーの自動更新用の、自分の PC への接続だけは許可する）
  if (typeof WebSocket !== 'undefined') {
    const OriginalWebSocket = WebSocket;
    const Guarded = function (url: string | URL, protocols?: string | string[]) {
      const u = new URL(String(url), scope.location.href);
      if (u.hostname !== scope.location.hostname) block(u.href);
      return new OriginalWebSocket(url, protocols);
    } as unknown as typeof WebSocket;
    Guarded.prototype = OriginalWebSocket.prototype;
    Object.assign(Guarded, {
      CONNECTING: OriginalWebSocket.CONNECTING,
      OPEN: OriginalWebSocket.OPEN,
      CLOSING: OriginalWebSocket.CLOSING,
      CLOSED: OriginalWebSocket.CLOSED,
    });
    scope.WebSocket = Guarded;
  }
}

/** これまでにブロックした回数 */
export function blockedCount(): number {
  return scope.__avacamBlocked ?? 0;
}

/** ブロックしたときに呼ばれる処理を登録する */
export function onBlocked(handler: (url: string) => void): void {
  scope.__avacamOnBlocked = handler;
}
