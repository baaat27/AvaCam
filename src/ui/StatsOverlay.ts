// 出力キャンバスの左上に、FPS や処理時間を表示します。
// （⑤の配信用表示モードでは隠せるようにします）

export interface StatsSnapshot {
  renderFps: number;
  cameraFps: number;
  frameSize: string;
  detectFps: number;
  /** コマを受け取ってから検出結果が出るまで（ms） */
  totalMs: number;
  /** 検出そのもの（ms） */
  inferenceMs: number;
  /** 腕（姿勢検出）の回数と1回の時間（ms）。腕を動かさないときは null */
  pose: { fps: number; ms: number } | null;
  delegate: string;
  dropped: number;
  latencyGrowthMs: number | null;
  latencyGrowthMaxMs: number | null;
  /** 顔の状態の要約（向き・目・口） */
  face: string;
}

const pad = (n: number, w = 3): string => n.toString().padStart(w);

export class StatsOverlay {
  constructor(private readonly el: HTMLElement) {}

  update(s: StatsSnapshot): void {
    const lines = [
      `描画      ${pad(s.renderFps)} fps`,
      `カメラ    ${pad(s.cameraFps)} fps  ${s.frameSize}`,
      `顔検出    ${pad(s.detectFps)} fps  ${s.totalMs.toFixed(1)} ms/コマ（検出 ${s.inferenceMs.toFixed(1)} ms・${s.delegate}）`,
      s.pose === null ? '腕        オフ' : `腕        ${pad(s.pose.fps)} fps  ${s.pose.ms.toFixed(1)} ms/回`,
      `捨てたコマ ${s.dropped}`,
      s.latencyGrowthMs === null
        ? '遅延の増加 -'
        : `遅延の増加 ${s.latencyGrowthMs.toFixed(0)} ms（最大 ${(s.latencyGrowthMaxMs ?? 0).toFixed(0)} ms）`,
      s.face,
    ];
    this.el.textContent = lines.join('\n');
  }

  setVisible(visible: boolean): void {
    this.el.hidden = !visible;
  }
}
