// カメラから1コマずつ映像（VideoFrame）を取り出し、処理役（FrameSink）に渡します。
//
// ■ 古いコマを捨てる仕組み
//   - 処理役が処理中のあいだに届いたコマは「待ち席」に1枚だけ置きます。
//   - 待ち席にすでにコマがあれば、古い方を捨てて（close）新しい方に入れ替えます。
//   - そのため、処理が遅れても待ち行列は伸びず、常に最新のコマだけが処理されます。
//
// ■ 生映像を表示しない仕組み
//   - 可能な場合は <video> 要素を使わずに、トラックから直接コマを受け取ります（MediaStreamTrackProcessor）。
//   - 使えないブラウザ向けの予備の方法でも、<video> 要素はページに追加しません。

export interface FrameInfo {
  /** このコマを受け取った時刻（performance.now 基準, ms） */
  receivedAt: number;
  /** カメラが付けた時刻（ms）。遅延の増え方を見るために使います。 */
  cameraTimestampMs: number;
}

export interface FrameSink {
  /**
   * 1コマを処理します。処理が終わったら（または不要なら）必ず frame.close() すること。
   * 返した Promise が終わるまで、次のコマは渡されません。
   */
  process(frame: VideoFrame, info: FrameInfo): Promise<void>;
}

export interface FrameSourceStats {
  /** カメラから届いたコマの数（累計） */
  received: number;
  /** 処理役に渡したコマの数（累計） */
  delivered: number;
  /** 古くなったので捨てたコマの数（累計） */
  dropped: number;
  /** コマの取り出し方式 */
  method: 'track-processor' | 'video-element' | 'none';
}

export class FrameSource {
  private sink: FrameSink;
  private running = false;
  private busy = false;
  private waiting: { frame: VideoFrame; info: FrameInfo } | null = null;
  private reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  private video: HTMLVideoElement | null = null;
  private rafId = 0;
  private onEnded: (() => void) | null = null;

  readonly stats: FrameSourceStats = { received: 0, delivered: 0, dropped: 0, method: 'none' };

  /** カメラが届けた最新のコマ（受け取った時刻） */
  lastFrameAt = 0;

  constructor(sink: FrameSink) {
    this.sink = sink;
  }

  /** 映像トラックからのコマの取り出しを開始します。 */
  start(track: MediaStreamTrack, onEnded: () => void): void {
    this.stop();
    this.running = true;
    this.onEnded = onEnded;
    this.stats.received = 0;
    this.stats.delivered = 0;
    this.stats.dropped = 0;

    // カメラが抜かれたときなど
    track.addEventListener('ended', this.handleEnded);

    if (typeof MediaStreamTrackProcessor === 'function') {
      this.stats.method = 'track-processor';
      void this.readWithTrackProcessor(track);
    } else {
      this.stats.method = 'video-element';
      this.readWithVideoElement(track);
    }
  }

  /** 取り出しを止め、残っているコマをすべて解放します。 */
  stop(): void {
    this.running = false;
    this.onEnded = null;
    if (this.reader) {
      this.reader.cancel().catch(() => undefined);
      this.reader = null;
    }
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
      this.video = null;
    }
    if (this.waiting) {
      this.waiting.frame.close();
      this.waiting = null;
    }
    this.stats.method = 'none';
  }

  private handleEnded = (): void => {
    const cb = this.onEnded;
    this.stop();
    cb?.();
  };

  // ---- 方式1：MediaStreamTrackProcessor（Chrome） ----
  private async readWithTrackProcessor(track: MediaStreamTrack): Promise<void> {
    // maxBufferSize: 1 … ブラウザ側でもコマを溜めない（古いものは自動で捨てられる）
    const processor = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 });
    const reader = processor.readable.getReader();
    this.reader = reader;
    try {
      while (this.running && this.reader === reader) {
        const { value: frame, done } = await reader.read();
        if (done || !frame) break;
        if (!this.running || this.reader !== reader) {
          frame.close();
          break;
        }
        this.accept(frame, frame.timestamp / 1000);
      }
    } catch {
      // 停止時の cancel() で読み取りが中断された場合など。何もしない。
    }
  }

  // ---- 方式2（予備）：ページに追加しない <video> 要素から、表示タイミングごとにコマを作る ----
  private readWithVideoElement(track: MediaStreamTrack): void {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    this.video = video;
    void video.play().catch(() => undefined);

    let lastTime = -1;
    const loop = (): void => {
      if (!this.running || this.video !== video) return;
      if (video.readyState >= 2 && video.currentTime !== lastTime) {
        lastTime = video.currentTime;
        const now = performance.now();
        try {
          const frame = new VideoFrame(video, { timestamp: Math.round(now * 1000) });
          this.accept(frame, now);
        } catch {
          // まだ映像が準備できていない場合など
        }
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  // ---- 共通：最新のコマだけを残す ----
  private accept(frame: VideoFrame, cameraTimestampMs: number): void {
    const receivedAt = performance.now();
    this.stats.received++;
    this.lastFrameAt = receivedAt;

    if (this.waiting) {
      // 待ち席の古いコマは捨てる
      this.waiting.frame.close();
      this.stats.dropped++;
    }
    this.waiting = { frame, info: { receivedAt, cameraTimestampMs } };
    this.pump();
  }

  private pump(): void {
    if (this.busy || !this.waiting || !this.running) return;
    const { frame, info } = this.waiting;
    this.waiting = null;
    this.busy = true;
    this.stats.delivered++;
    this.sink
      .process(frame, info)
      .catch((err) => console.error('[FrameSource] 処理中にエラー', err))
      .finally(() => {
        this.busy = false;
        this.pump();
      });
  }
}
