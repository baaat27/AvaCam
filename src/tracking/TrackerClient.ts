// 顔検出 Worker とのやり取りを担当します。FrameSource から1コマずつ受け取り、
// 顔検出用の大きさに縮めてから Worker に渡し、結果を受け取ります。
//
// 同時に Worker へ渡すのは常に1コマだけです（結果が返るまで次は渡さない）。
// その間に届いたコマは FrameSource 側で「最新の1枚」だけ残して捨てられます。
//
// 腕を動かすときは、姿勢検出の Worker（pose.worker.ts）にも同じコマを渡し、顔検出と同時に動かします。
// 姿勢検出がまだ前のコマを処理中なら、そのコマは姿勢検出には渡さずに捨てます（顔検出を待たせないため）。

import type { FrameInfo, FrameSink } from '../camera/FrameSource';
import { RateCounter, RollingAverage } from '../diagnostics/Perf';
import { LatencyTracker } from '../diagnostics/LatencyTracker';
import type { ArmLandmarks, Delegate, DelegatePreference, FaceResult, FromPoseWorker, FromWorker, ToPoseWorker, ToWorker } from './messages';

export type TrackerState = 'loading' | 'ready' | 'error';

/** 顔検出に使う画像の幅（px）。小さいほど速いが、遠くの顔を見つけにくくなる。 */
const DETECT_WIDTH = 480;
/** Worker が応答しないときに待つ上限（ms）。これを超えたらそのコマはあきらめる。 */
const DETECT_TIMEOUT_MS = 2000;
const FIRST_DETECT_TIMEOUT_MS = 10000;
/** 姿勢検出の結果がこれより古くなったら「腕は見えていない」とみなす（ms） */
const POSE_STALE_MS = 1000;

export interface TrackerEvents {
  onStateChange: (state: TrackerState, detail: string) => void;
  onResult: (result: FaceResult, at: number) => void;
  /** 姿勢検出（腕）だけが使えなかったとき */
  onPoseError?: (message: string) => void;
  /** Worker の中で外部への通信をブロックしたとき */
  onBlocked?: (host: string) => void;
}

export class TrackerClient implements FrameSink {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: () => void; timer: number }>();

  state: TrackerState = 'loading';
  delegate: Delegate | null = null;

  // ---- 計測値 ----
  readonly detected = new RateCounter();
  /** コマを受け取ってから結果が出るまで（縮小＋受け渡し＋検出）の時間 */
  readonly totalMs = new RollingAverage(30);
  /** 検出そのものにかかった時間（顔と姿勢の合計） */
  readonly inferenceMs = new RollingAverage(30);
  /** 姿勢（腕）の検出にかかった時間 */
  readonly poseMs = new RollingAverage(30);
  /** 姿勢（腕）を検出できた回数 */
  readonly poseRate = new RateCounter();

  // ---- 姿勢検出（腕） ----
  private poseWorker: Worker | null = null;
  private poseReady = false;
  private poseBusy = false;
  private poseBusyTimer = 0;
  private preference: DelegatePreference = 'auto';
  private poseOn = false;
  /** 最新の姿勢検出の結果と、それを受け取った時刻 */
  private latestArms: ArmLandmarks | null = null;
  private latestArmsAt = -Infinity;
  /** 前回の顔の結果のあとに、新しい姿勢検出の結果が届いたか */
  private armsFresh = false;

  /** 腕のための姿勢検出をするか */
  get poseEnabled(): boolean {
    return this.poseOn;
  }
  set poseEnabled(on: boolean) {
    if (on === this.poseOn) return;
    this.poseOn = on;
    if (on) this.startPose();
    else this.stopPose();
  }
  readonly latency = new LatencyTracker();
  frameSize = '-';
  errors = 0;

  constructor(private readonly events: TrackerEvents) {}

  /** Worker を起動し、モデルを読み込みます。実行方式を変えたときも呼び直します。 */
  start(preference: DelegatePreference): void {
    this.dispose();
    this.preference = preference;
    if (this.poseOn) this.startPose();
    this.setState('loading', preference === 'CPU' ? 'CPU で準備しています…' : '準備しています…');

    const worker = new Worker(new URL('./tracker.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    worker.onmessage = (e: MessageEvent<FromWorker>) => this.handleMessage(e.data);
    worker.onerror = (e) => {
      console.error('[tracker] Worker エラー', e);
      this.setState('error', `顔検出の起動に失敗しました（${e.message || '不明なエラー'}）`);
    };

    const base = import.meta.env.BASE_URL;
    this.send({
      type: 'init',
      preference,
      wasmBase: `${base}mediapipe/wasm`,
      modelPath: `${base}mediapipe/face_landmarker.task`,
    });
  }

  private startPose(): void {
    this.stopPose();
    const worker = new Worker(new URL('./pose.worker.ts', import.meta.url), { type: 'module' });
    this.poseWorker = worker;
    worker.onmessage = (e: MessageEvent<FromPoseWorker>) => this.handlePoseMessage(e.data);
    worker.onerror = (e) => console.error('[pose] Worker エラー', e);
    const base = import.meta.env.BASE_URL;
    const msg: ToPoseWorker = {
      type: 'init',
      preference: this.preference,
      wasmBase: `${base}mediapipe/wasm`,
      modelPath: `${base}mediapipe/pose_landmarker_full.task`,
      liteModelPath: `${base}mediapipe/pose_landmarker_lite.task`,
    };
    worker.postMessage(msg);
  }

  private stopPose(): void {
    this.poseWorker?.terminate();
    this.poseWorker = null;
    this.poseReady = false;
    this.poseBusy = false;
    clearTimeout(this.poseBusyTimer);
    this.latestArms = null;
    this.latestArmsAt = -Infinity;
    this.armsFresh = false;
    this.poseMs.reset();
    this.poseRate.reset();
  }

  private handlePoseMessage(msg: FromPoseWorker): void {
    switch (msg.type) {
      case 'ready':
        this.poseReady = true;
        break;
      case 'init-error':
        console.warn('[pose] 姿勢検出を準備できませんでした', msg.message);
        this.events.onPoseError?.(msg.message);
        break;
      case 'result': {
        const now = performance.now();
        this.poseMs.push(msg.inferenceMs);
        this.poseRate.tick(now);
        this.latestArms = msg.arms;
        this.latestArmsAt = now;
        this.armsFresh = true;
        this.poseDone();
        break;
      }
      case 'detect-error':
        this.poseDone();
        break;
      case 'blocked':
        this.events.onBlocked?.(msg.host);
        break;
    }
  }

  private poseDone(): void {
    this.poseBusy = false;
    clearTimeout(this.poseBusyTimer);
  }

  /** 姿勢検出が空いていれば、このコマを渡す（frame はまだ解放していないこと） */
  private async sendPose(frame: VideoFrame, width: number, height: number): Promise<void> {
    if (!this.poseWorker || !this.poseReady || this.poseBusy) return;
    this.poseBusy = true;
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(frame, { resizeWidth: width, resizeHeight: height });
    } catch {
      this.poseBusy = false;
      return;
    }
    if (!this.poseWorker) {
      bitmap.close();
      this.poseBusy = false;
      return;
    }
    // 応答が無いまま止まらないように、一定時間で次のコマを受け付ける
    this.poseBusyTimer = window.setTimeout(() => (this.poseBusy = false), DETECT_TIMEOUT_MS);
    const msg: ToPoseWorker = { type: 'detect', id: this.nextId++, image: bitmap };
    this.poseWorker.postMessage(msg, [bitmap]);
  }

  /** Worker を止めて、待っている処理をすべて終わらせます。 */
  dispose(): void {
    this.stopPose();
    this.worker?.terminate();
    this.worker = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.resolve();
    }
    this.pending.clear();
    this.delegate = null;
  }

  resetStats(): void {
    this.detected.reset();
    this.totalMs.reset();
    this.inferenceMs.reset();
    this.poseMs.reset();
    this.poseRate.reset();
    this.latency.reset();
    this.frameSize = '-';
    this.errors = 0;
  }

  // ---- FrameSink：FrameSource から1コマ受け取る ----
  async process(frame: VideoFrame, info: FrameInfo): Promise<void> {
    let bitmap: ImageBitmap;
    try {
      this.frameSize = `${frame.displayWidth}×${frame.displayHeight}`;
      if (this.state !== 'ready' || !this.worker) return; // 準備中のコマは使わずに捨てる
      const height = Math.round((frame.displayHeight / frame.displayWidth) * DETECT_WIDTH);
      // 姿勢検出（腕）にも同じコマを渡す（空いていれば。顔検出はその完了を待たない）
      const posePromise = this.poseOn ? this.sendPose(frame, DETECT_WIDTH, height) : Promise.resolve();
      bitmap = await createImageBitmap(frame, { resizeWidth: DETECT_WIDTH, resizeHeight: height });
      await posePromise; // 縮小し終わるまでは元のコマを解放しない
    } finally {
      // 元のコマはここで解放（縮めた画像だけを Worker に渡す）
      frame.close();
    }

    if (!this.worker) {
      bitmap.close();
      return;
    }

    const id = this.nextId++;
    // 最初の1回は準備（GPU のシェーダー作成など）で時間がかかるので長めに待つ
    const timeoutMs = this.detected.rate() === 0 && this.inferenceMs.count === 0 ? FIRST_DETECT_TIMEOUT_MS : DETECT_TIMEOUT_MS;
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(() => {
        // 応答が無い：このコマはあきらめて次へ進む（処理が詰まらないように）
        this.pending.delete(id);
        this.errors++;
        resolve();
      }, timeoutMs);
      this.pending.set(id, {
        timer,
        resolve: () => {
          const now = performance.now();
          this.totalMs.push(now - info.receivedAt);
          this.latency.record(info.cameraTimestampMs, now);
          resolve();
        },
      });
      // bitmap の所有権を Worker に移す（コピーしない）
      this.send({ type: 'detect', id, image: bitmap }, [bitmap]);
    });
  }

  // ---- Worker からの返事 ----
  private handleMessage(msg: FromWorker): void {
    switch (msg.type) {
      case 'ready':
        this.delegate = msg.delegate;
        this.setState(
          'ready',
          msg.delegate === 'GPU'
            ? 'GPU で動作中'
            : msg.gpuError
              ? 'CPU で動作中（GPU は使えませんでした）'
              : 'CPU で動作中',
        );
        break;
      case 'init-error':
        this.setState('error', `顔検出の準備に失敗しました（${msg.message}）`);
        break;
      case 'delegate-changed':
        this.delegate = msg.delegate;
        this.setState('ready', `CPU に切り替えました（GPU でエラーが続いたため）`);
        break;
      case 'result': {
        const now = performance.now();
        this.inferenceMs.push(msg.inferenceMs);
        this.detected.tick(now);
        // 腕：新しい姿勢検出の結果があれば付ける（無ければ undefined のまま＝前回の腕を使い続ける）
        if (this.poseOn) {
          if (now - this.latestArmsAt > POSE_STALE_MS) msg.result.arms = null;
          else if (this.armsFresh) msg.result.arms = this.latestArms;
          this.armsFresh = false;
        }
        this.events.onResult(msg.result, now);
        this.finish(msg.id);
        break;
      }
      case 'blocked':
        this.events.onBlocked?.(msg.host);
        break;
      case 'detect-error':
        this.errors++;
        console.warn('[tracker] 検出エラー', msg.message);
        this.finish(msg.id);
        break;
    }
  }

  private finish(id: number): void {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve();
  }

  private send(msg: ToWorker, transfer: Transferable[] = []): void {
    this.worker?.postMessage(msg, transfer);
  }

  private setState(state: TrackerState, detail: string): void {
    this.state = state;
    this.events.onStateChange(state, detail);
  }
}
