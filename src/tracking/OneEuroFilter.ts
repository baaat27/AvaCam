// One Euro フィルター：顔検出の値の細かい揺れ（ガタつき）を抑えます。
// - ゆっくり動いているとき：強めにならして、止まっているときの震えを消す
// - 速く動いているとき：ならしを弱めて、動きの遅れを小さくする
// 参考: Casiez, Roussel, Vogel (2012) "1€ Filter"

function alpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSec);
}

export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;
  private lastTime = 0;

  /**
   * @param minCutoff 止まっているときのならし具合（小さいほど強くならす）
   * @param beta      速く動いたときに、どれだけならしを弱めるか
   * @param dCutoff   速さ自体をならす具合
   */
  constructor(
    private readonly minCutoff = 1.0,
    private readonly beta = 0.0,
    private readonly dCutoff = 1.0,
  ) {}

  /** 新しい値を入れて、ならした値を返します。timeMs はミリ秒。 */
  filter(value: number, timeMs: number): number {
    if (this.x === null) {
      this.x = value;
      this.lastTime = timeMs;
      return value;
    }
    const dt = Math.max(1e-3, (timeMs - this.lastTime) / 1000);
    this.lastTime = timeMs;

    const rawDx = (value - this.x) / dt;
    this.dx += alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  reset(): void {
    this.x = null;
    this.dx = 0;
  }
}
