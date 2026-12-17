// 配信用表示モード：操作パネルと数値表示を隠し、アバターの画面だけをウィンドウいっぱいに表示します。
// - Esc キー：通常の表示に戻る
// - F キー  ：数値（FPS など）の表示／非表示を切り替える（配信用表示の初期状態は非表示）
// - マウスを2秒動かさないと、カーソルを隠す

import type { StatsOverlay } from './StatsOverlay';

const CURSOR_HIDE_MS = 2000;

export class StreamMode {
  private active = false;
  /** 通常表示のときに数値を表示するか */
  private statsInNormal = true;
  /** 配信用表示のときに数値を表示するか */
  private statsInStream = false;
  private cursorTimer = 0;

  constructor(
    private readonly stats: StatsOverlay,
    private readonly onChange: (active: boolean) => void = () => undefined,
  ) {
    window.addEventListener('keydown', (e) => this.handleKey(e));
    window.addEventListener('mousemove', () => this.showCursorForAWhile());
  }

  get isActive(): boolean {
    return this.active;
  }

  enter(): void {
    if (this.active) return;
    this.active = true;
    document.body.classList.add('stream-mode');
    // パネルのボタンにフォーカスが残っていると、スペースキーなどで誤操作するので外す
    (document.activeElement as HTMLElement | null)?.blur();
    this.applyStats();
    this.showCursorForAWhile();
    this.onChange(true);
  }

  exit(): void {
    if (!this.active) return;
    this.active = false;
    document.body.classList.remove('stream-mode', 'hide-cursor');
    clearTimeout(this.cursorTimer);
    this.applyStats();
    this.onChange(false);
  }

  /** 余白の色（背景と同じ色にする） */
  setLetterboxColor(css: string): void {
    document.body.style.setProperty('--letterbox', css);
  }

  private handleKey(e: KeyboardEvent): void {
    // 入力欄で文字を打っているときは反応しない
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
      if (e.key !== 'Escape') return;
    }
    if (e.key === 'Escape') {
      this.exit();
    } else if (e.key === 'f' || e.key === 'F') {
      if (this.active) this.statsInStream = !this.statsInStream;
      else this.statsInNormal = !this.statsInNormal;
      this.applyStats();
    }
  }

  private applyStats(): void {
    this.stats.setVisible(this.active ? this.statsInStream : this.statsInNormal);
  }

  private showCursorForAWhile(): void {
    if (!this.active) return;
    document.body.classList.remove('hide-cursor');
    clearTimeout(this.cursorTimer);
    this.cursorTimer = window.setTimeout(() => {
      if (this.active) document.body.classList.add('hide-cursor');
    }, CURSOR_HIDE_MS);
  }
}
