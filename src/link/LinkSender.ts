// 操作画面から、OBS 用の出力ページ（output.html）へ、顔の動きとアバターを送ります。
// 通信はこの PC の開発サーバー（127.0.0.1:5173）を中継するだけで、外部には送りません。
// カメラの映像は送りません（送るのは顔の向きや表情の数値だけです）。

import type { TrackedFace } from '../tracking/FaceSolver';
import {
  EV_AVATAR,
  EV_FACE,
  EV_OUTPUT_ALIVE,
  VRM_ENDPOINT,
  type AvatarMessage,
  type FaceMessage,
  type OutputAliveMessage,
} from './protocol';

/** この時間（ミリ秒）合図が来なければ、その出力ページは閉じたとみなす */
const OUTPUT_TIMEOUT_MS = 5000;

export class LinkSender {
  private readonly hot = import.meta.hot;
  private readonly outputs = new Map<string, number>();

  constructor() {
    this.hot?.on(EV_OUTPUT_ALIVE, (data: OutputAliveMessage) => {
      if (typeof data?.id === 'string') this.outputs.set(data.id, performance.now());
    });
  }

  /** 中継が使えるか（start.bat から起動した場合だけ使える） */
  get available(): boolean {
    return this.hot !== undefined;
  }

  /** 開いている出力ページの数 */
  get outputCount(): number {
    const now = performance.now();
    for (const [id, at] of this.outputs) if (now - at > OUTPUT_TIMEOUT_MS) this.outputs.delete(id);
    return this.outputs.size;
  }

  sendFace(face: TrackedFace): void {
    const msg: FaceMessage = { face };
    this.hot?.send(EV_FACE, msg);
  }

  sendDefaultAvatar(): void {
    const msg: AvatarMessage = { kind: 'default' };
    this.hot?.send(EV_AVATAR, msg);
  }

  /** VRM ファイルを PC 内のサーバーに一時的に預け、出力ページにも読み込ませる */
  async sendVrm(file: File): Promise<void> {
    if (!this.hot) return;
    const res = await fetch(VRM_ENDPOINT, {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Avacam-Name': encodeURIComponent(file.name) },
    });
    if (!res.ok) throw new Error(`出力ページへ VRM を渡せませんでした（${res.status}）`);
  }
}
