// 「遅延が増え続けていないか」を確かめるための計測です。
//
// カメラがコマに付けた時刻と、処理が終わった時刻の差（ずれ）を毎回記録します。
// 2つの時計は基準が違うので差そのものに意味はありませんが、
// 「いちばん小さかったときのずれ」からどれだけ増えたかを見れば、
// 処理が溜まって遅れていっていないかが分かります。
// 正常なら増加分は数十 ms 程度で上下し、増え続けることはありません。

import { RollingAverage } from './Perf';

export class LatencyTracker {
  private baseline = Number.POSITIVE_INFINITY;
  private lastCameraTs = Number.NEGATIVE_INFINITY;
  private readonly growth = new RollingAverage(30);
  private max = 0;

  /** 処理が終わったときに呼びます。 */
  record(cameraTimestampMs: number, finishedAt = performance.now()): void {
    // カメラの時刻が戻った（カメラの切り替えなど）ときは基準を取り直す
    if (cameraTimestampMs <= this.lastCameraTs) this.reset();
    this.lastCameraTs = cameraTimestampMs;

    const offset = finishedAt - cameraTimestampMs;
    if (offset < this.baseline) this.baseline = offset;
    const g = offset - this.baseline;
    this.growth.push(g);
    if (g > this.max) this.max = g;
  }

  /** 直近の平均の増加分（ms） */
  get averageGrowthMs(): number {
    return this.growth.average;
  }

  /** 計測開始からの最大の増加分（ms） */
  get maxGrowthMs(): number {
    return this.max;
  }

  get hasData(): boolean {
    return this.growth.count > 0;
  }

  reset(): void {
    this.baseline = Number.POSITIVE_INFINITY;
    this.lastCameraTs = Number.NEGATIVE_INFINITY;
    this.growth.reset();
    this.max = 0;
  }
}
