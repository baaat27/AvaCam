// OBS の「ブラウザ」ソース用の出力ページ（output.html）です。
//
// - 背景は透明で、アバターだけを描きます（OBS 側で人物だけが重なる）。
// - このページはカメラを使いません。顔の動きの数値とアバターを、操作画面から PC 内のサーバー経由で受け取ります。
// - 操作画面が閉じている・顔を見失ったときは、アバターは待機の動き（呼吸・まばたき）を続けます。

import './security/networkGuard';
import { Renderer } from './avatar/Renderer';
import { AvatarController } from './avatar/AvatarController';
import { DefaultAvatar } from './avatar/DefaultAvatar';
import { VrmAvatar } from './avatar/VrmAvatar';
import type { Avatar } from './avatar/Avatar';
import { RateCounter } from './diagnostics/Perf';
import {
  EV_AVATAR,
  EV_FACE,
  EV_HELLO,
  EV_OUTPUT_ALIVE,
  VRM_ENDPOINT,
  type AvatarMessage,
  type FaceMessage,
  type OutputAliveMessage,
} from './link/protocol';

const ALIVE_INTERVAL_MS = 2000;

const canvas = document.getElementById('output') as HTMLCanvasElement;
const note = document.getElementById('note') as HTMLElement;
const renderer = new Renderer(canvas, { transparent: true });
const controller = new AvatarController();
const faceRate = new RateCounter();
const renderRate = new RateCounter();
const hot = import.meta.hot;

/** OBS の中で開かれているか（OBS のブラウザソースには window.obsstudio がある） */
const inObs = 'obsstudio' in window;
if (!inObs) document.body.classList.add('preview');

let avatarName = '標準アバター';
let avatarError = '';
/** アバターの読み込み順の番号（古い読み込みが後から終わっても、新しい方を優先する） */
let avatarSeq = 0;

function useAvatar(avatar: Avatar): void {
  renderer.setAvatar(avatar); // 前のアバターはここで解放される
  controller.setAvatar(avatar);
  avatarName = avatar.info.name;
}

async function applyAvatar(msg: AvatarMessage): Promise<void> {
  const seq = ++avatarSeq;
  avatarError = '';
  if (msg.kind === 'default') {
    useAvatar(new DefaultAvatar());
    return;
  }
  try {
    const res = await fetch(`${VRM_ENDPOINT}?id=${msg.id}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`VRM を受け取れませんでした（${res.status}）`);
    const blob = await res.blob();
    if (seq !== avatarSeq) return; // もっと新しい指示が来ている
    const avatar = await VrmAvatar.fromFile(new File([blob], msg.name.endsWith('.vrm') ? msg.name : 'avatar.vrm'));
    if (seq !== avatarSeq) {
      avatar.dispose();
      return;
    }
    useAvatar(avatar);
  } catch (err) {
    // 読み込めなくても、今のアバターのまま表示を続ける
    console.error(err);
    avatarError = err instanceof Error ? err.message : String(err);
  }
}

// ---- 操作画面からの受信 ----
const pageId = Math.random().toString(36).slice(2);
if (hot) {
  hot.on(EV_FACE, (msg: FaceMessage) => {
    if (!msg?.face) return;
    controller.setTracked(msg.face);
    faceRate.tick(performance.now());
  });
  hot.on(EV_AVATAR, (msg: AvatarMessage) => void applyAvatar(msg));
  // 今のアバターを教えてもらう
  hot.send(EV_HELLO, {});
  // 操作画面に「出力ページが開いている」ことを知らせる
  const alive: OutputAliveMessage = { id: pageId };
  hot.send(EV_OUTPUT_ALIVE, alive);
  setInterval(() => hot.send(EV_OUTPUT_ALIVE, alive), ALIVE_INTERVAL_MS);
}

// 最初は標準アバター（操作画面から VRM の指示が来れば差し替える）
useAvatar(new DefaultAvatar());

// ---- 描画ループ ----
let last = 0;
let lastNote = 0;
function loop(now: number): void {
  requestAnimationFrame(loop);
  const dt = last === 0 ? 0 : Math.min(0.1, (now - last) / 1000);
  last = now;
  controller.update(dt);
  renderer.render(dt);
  renderRate.tick(now);

  if (!inObs && now - lastNote > 500) {
    lastNote = now;
    const lines = [
      'OBS 用の出力ページです（市松模様の部分は、OBS では透明になります）。',
      hot ? `顔の動きの受信：${faceRate.rate(now).toFixed(0)} 回/秒　描画：${renderRate.rate(now).toFixed(0)} fps` : '中継が使えません。start.bat から起動してください。',
      `アバター：${avatarName}`,
    ];
    if (avatarError) lines.push(`エラー：${avatarError}`);
    note.textContent = lines.join('\n');
  }
}
requestAnimationFrame(loop);
