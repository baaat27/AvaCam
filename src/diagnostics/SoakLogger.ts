// 耐久テスト（30分連続動作の確認）のための記録係です。
// 1分ごとに FPS・処理時間・遅延・メモリを記録し、CSV ファイルとして保存できます。
// 記録するのは数値だけで、映像や画像は一切記録しません。

export interface SoakSample {
  renderFps: number;
  cameraFps: number;
  detectFps: number;
  totalMs: number;
  inferenceMs: number;
  latencyGrowthMs: number | null;
  latencyGrowthMaxMs: number | null;
  dropped: number;
  detectErrors: number;
  /** 直近1分で顔が見えていた割合（%） */
  faceFoundPercent: number;
  /** Three.js が持っている形状・テクスチャの数（増え続けたらメモリの解放漏れ） */
  geometries: number;
  textures: number;
  status: string;
}

interface Row extends SoakSample {
  elapsedMin: number;
  time: string;
  heapMB: number | null;
}

const INTERVAL_MS = 60_000;

const COLUMNS: Array<[keyof Row, string]> = [
  ['elapsedMin', '経過(分)'],
  ['time', '時刻'],
  ['status', '状態'],
  ['renderFps', '描画fps'],
  ['cameraFps', 'カメラfps'],
  ['detectFps', '顔検出fps'],
  ['totalMs', '1コマの処理(ms)'],
  ['inferenceMs', '検出(ms)'],
  ['latencyGrowthMs', '遅延の増加(ms)'],
  ['latencyGrowthMaxMs', '遅延の増加 最大(ms)'],
  ['dropped', '捨てたコマ(累計)'],
  ['detectErrors', '検出エラー(累計)'],
  ['faceFoundPercent', '顔が見えていた割合(%)'],
  ['heapMB', 'JSメモリ(MB)'],
  ['geometries', '形状の数'],
  ['textures', 'テクスチャの数'],
];

function heapMB(): number | null {
  // Chrome だけが持つ情報（他のブラウザでは null）
  const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return mem ? Math.round((mem.usedJSHeapSize / 1024 / 1024) * 10) / 10 : null;
}

const two = (n: number): string => String(n).padStart(2, '0');

export class SoakLogger {
  private rows: Row[] = [];
  private startedAt = 0;
  private timer = 0;
  private faceTicks = 0;
  private faceFoundTicks = 0;

  constructor(
    private readonly takeSample: () => SoakSample,
    private readonly onUpdate: () => void,
  ) {}

  get isRunning(): boolean {
    return this.timer !== 0;
  }

  get hasRows(): boolean {
    return this.rows.length > 0;
  }

  /** 顔が見えているかを、描画ループから定期的に知らせる（割合の計算用） */
  noteFace(found: boolean | null): void {
    if (!this.isRunning || found === null) return;
    this.faceTicks++;
    if (found) this.faceFoundTicks++;
  }

  start(): void {
    this.stop();
    this.rows = [];
    this.startedAt = performance.now();
    this.faceTicks = 0;
    this.faceFoundTicks = 0;
    this.record();
    this.timer = window.setInterval(() => this.record(), INTERVAL_MS);
    this.onUpdate();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = 0;
    this.onUpdate();
  }

  private record(): void {
    const s = this.takeSample();
    const now = new Date();
    const faceFoundPercent = this.faceTicks ? Math.round((this.faceFoundTicks / this.faceTicks) * 100) : 0;
    this.faceTicks = 0;
    this.faceFoundTicks = 0;
    this.rows.push({
      ...s,
      faceFoundPercent,
      elapsedMin: Math.round((performance.now() - this.startedAt) / 60000),
      time: `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`,
      heapMB: heapMB(),
    });
    this.onUpdate();
  }

  /** パネルに出す短い説明 */
  summary(): string {
    const last = this.rows[this.rows.length - 1];
    if (!last) return '';
    const lat = last.latencyGrowthMs === null ? '-' : `${Math.round(last.latencyGrowthMs)}ms`;
    const heap = last.heapMB === null ? '-' : `${last.heapMB}MB`;
    let text = `${this.isRunning ? '記録中' : '停止'}：${last.elapsedMin}分経過 / 描画 ${last.renderFps}fps / 顔検出 ${last.detectFps}fps / 遅延の増加 ${lat} / メモリ ${heap}`;
    const verdict = this.verdict();
    if (verdict) text += `\n${verdict}`;
    return text;
  }

  /**
   * 遅延が増え続けていないかの簡易判定。
   * 最初の5回（1分目以降）と最後の5回の「遅延の増加」の平均を比べる。
   */
  private verdict(): string | null {
    const rows = this.rows.filter((r) => r.elapsedMin >= 1 && r.latencyGrowthMs !== null);
    if (rows.length < 10) return null;
    const avg = (rs: Row[]): number => rs.reduce((a, r) => a + (r.latencyGrowthMs ?? 0), 0) / rs.length;
    const first = avg(rows.slice(0, 5));
    const last = avg(rows.slice(-5));
    const diff = last - first;
    return diff < 50
      ? `判定：遅延は増え続けていません（最初 ${Math.round(first)}ms → 最近 ${Math.round(last)}ms）`
      : `判定：遅延が増えています（最初 ${Math.round(first)}ms → 最近 ${Math.round(last)}ms）。CSV を確認してください`;
  }

  /** CSV ファイルとして保存（ダウンロード）します */
  save(): void {
    const esc = (v: unknown): string => {
      const s = v === null || v === undefined ? '' : typeof v === 'number' ? String(Math.round(v * 10) / 10) : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [COLUMNS.map(([, label]) => label).join(',')];
    for (const r of this.rows) lines.push(COLUMNS.map(([key]) => esc(r[key])).join(','));
    // 先頭の BOM は、Excel で開いたときに日本語が文字化けしないようにするため
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' });
    const d = new Date();
    const name = `avacam-soak-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.csv`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
