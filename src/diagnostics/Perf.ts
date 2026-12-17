// FPS や処理時間を計測するための小さな道具です。

/** 直近1秒間に何回起きたか（＝FPS）を数えます。 */
export class RateCounter {
  private times: number[] = [];

  tick(now = performance.now()): void {
    this.times.push(now);
    this.trim(now);
  }

  rate(now = performance.now()): number {
    this.trim(now);
    return this.times.length;
  }

  private trim(now: number): void {
    while (this.times.length > 0 && now - this.times[0] > 1000) this.times.shift();
  }

  reset(): void {
    this.times = [];
  }
}

/** 直近 N 回の平均値を出します（処理時間 ms の表示用）。 */
export class RollingAverage {
  private values: number[] = [];
  private sum = 0;

  constructor(private readonly size = 30) {}

  push(v: number): void {
    this.values.push(v);
    this.sum += v;
    if (this.values.length > this.size) this.sum -= this.values.shift()!;
  }

  get average(): number {
    return this.values.length === 0 ? 0 : this.sum / this.values.length;
  }

  get count(): number {
    return this.values.length;
  }

  reset(): void {
    this.values = [];
    this.sum = 0;
  }
}
