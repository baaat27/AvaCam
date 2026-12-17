import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const projectDir = dirname(fileURLToPath(import.meta.url));

/**
 * 通信制限（CSP）。index.html の <meta> と同じ内容を、HTTP ヘッダーとしても送ります。
 * <meta> の設定は画面にしか効かず、顔検出の Worker には効かないため、ヘッダーで Worker にも適用します。
 * - 通信先は自分の PC（同じ配信元）だけ。外部のサーバーへは一切通信できない。
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self' blob:",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * MediaPipe の実行ファイル（public/mediapipe/ 以下）を、そのままの形で返す設定です。
 *
 * MediaPipe は実行中に wasm の読み込み用スクリプトを import() で読み込みます。
 * Vite の開発サーバーはその要求に「?import」を付けて、public フォルダのファイルとして拒否してしまうため、
 * ここで先回りして、ファイルを加工せずにそのまま返します（PC 内のファイルを返すだけで、外部通信はしません）。
 */
function serveMediapipeFiles(): Plugin {
  const root = normalize(join(projectDir, 'public', 'mediapipe'));
  const types: Record<string, string> = {
    '.js': 'text/javascript; charset=utf-8',
    '.wasm': 'application/wasm',
    '.task': 'application/octet-stream',
  };
  return {
    name: 'avacam:serve-mediapipe-files',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? '';
        if (!url.startsWith('/mediapipe/')) return next();
        const path = decodeURIComponent(url.split('?')[0]);
        const file = normalize(join(root, path.slice('/mediapipe/'.length)));
        // public/mediapipe の外のファイルは返さない
        if (!file.startsWith(root + sep)) return next();
        try {
          const body = await readFile(file);
          for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
          res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(body);
        } catch {
          next();
        }
      });
    },
  };
}

/**
 * 操作画面と OBS 用の出力ページ（output.html）のあいだを、この PC の中だけで中継します。
 * （名前は src/link/protocol.ts と同じにすること）
 *
 * - 顔の動きの数値：Vite がもともと持っている PC 内の通信路（WebSocket）でそのまま中継する
 * - VRM ファイル：操作画面から受け取り、**サーバーのメモリにだけ**置いて出力ページに渡す。
 *   ディスクには保存しない。標準アバターに戻すか、サーバーを止めると消える。
 * - 他の Web サイトから送り込まれないよう、同じ配信元（127.0.0.1:5173）からの要求だけを受け付ける
 */
function avacamLink(): Plugin {
  const EV_FACE = 'avacam:face';
  const EV_AVATAR = 'avacam:avatar';
  const EV_HELLO = 'avacam:hello';
  const EV_OUTPUT_ALIVE = 'avacam:output-alive';
  const VRM_ENDPOINT = '/avacam/vrm';
  const MAX_VRM_BYTES = 300 * 1024 * 1024;

  type AvatarMessage = { kind: 'default' } | { kind: 'vrm'; id: number; name: string };
  let current: AvatarMessage = { kind: 'default' };
  let vrmBytes: Buffer | null = null;
  let nextId = 1;

  /** 同じ配信元からの要求か（他のサイトからの要求は拒否する） */
  const sameOrigin = (headers: Record<string, string | string[] | undefined>): boolean => {
    const site = headers['sec-fetch-site'];
    if (site !== undefined) return site === 'same-origin';
    const origin = headers['origin'];
    return origin === undefined || origin === 'http://127.0.0.1:5173';
  };

  return {
    name: 'avacam:link',
    configureServer(server) {
      const ws = server.ws;
      // 顔の動き・出力ページの合図は、そのまま全員に配る
      ws.on(EV_FACE, (data: unknown) => ws.send(EV_FACE, data));
      ws.on(EV_OUTPUT_ALIVE, (data: unknown) => ws.send(EV_OUTPUT_ALIVE, data));
      // 出力ページが開いたら、今のアバターを教える
      ws.on(EV_HELLO, (_data: unknown, client) => client.send(EV_AVATAR, current));
      // 標準アバターに戻した
      ws.on(EV_AVATAR, (data: { kind?: string }) => {
        if (data?.kind !== 'default') return;
        vrmBytes = null;
        current = { kind: 'default' };
        ws.send(EV_AVATAR, current);
      });

      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        if (url !== VRM_ENDPOINT) return next();
        for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
        res.setHeader('Cache-Control', 'no-store');
        if (!sameOrigin(req.headers)) {
          res.statusCode = 403;
          return res.end();
        }

        if (req.method === 'GET') {
          if (!vrmBytes) {
            res.statusCode = 404;
            return res.end();
          }
          res.setHeader('Content-Type', 'application/octet-stream');
          return res.end(vrmBytes);
        }

        if (req.method === 'POST') {
          const chunks: Buffer[] = [];
          let size = 0;
          let tooLarge = false;
          req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_VRM_BYTES) tooLarge = true;
            else chunks.push(chunk);
          });
          req.on('end', () => {
            if (tooLarge) {
              res.statusCode = 413;
              return res.end();
            }
            vrmBytes = Buffer.concat(chunks);
            const rawName = String(req.headers['x-avacam-name'] ?? 'avatar.vrm');
            let name = 'avatar.vrm';
            try {
              name = decodeURIComponent(rawName).slice(0, 200);
            } catch {
              // 名前が読めなくても動作には影響しない
            }
            current = { kind: 'vrm', id: nextId++, name };
            ws.send(EV_AVATAR, current);
            res.statusCode = 204;
            res.end();
          });
          return;
        }

        res.statusCode = 405;
        res.end();
      });
    },
  };
}

export default defineConfig({
  plugins: [serveMediapipeFiles(), avacamLink()],
  server: {
    // 自分のPCからだけ開けるようにする（同じネットワークの他の機器には公開しない）
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    headers: SECURITY_HEADERS,
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    headers: SECURITY_HEADERS,
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: join(projectDir, 'index.html'),
        output: join(projectDir, 'output.html'),
      },
    },
    // Three.js などを含むため 500kB を超えるが、PC内で読み込むだけなので問題ない
    chunkSizeWarningLimit: 2000,
  },
});
