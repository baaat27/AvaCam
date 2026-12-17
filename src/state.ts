// アプリの状態と、PC内（ブラウザの localStorage）に保存する設定を管理します。
// 保存するのは「どのカメラを使ったか」などの設定だけで、映像・画像・VRM は保存しません。

import type { DelegatePreference } from './tracking/messages';
import type { BackgroundKind } from './background/Background';
import type { HeadAngles } from './tracking/pose';

/**
 * アプリの状態。どの状態でも、画面に出すのは背景とアバターだけです。
 * - booting  : 起動中
 * - idle     : 待機（カメラ停止中）
 * - starting : カメラを開始中
 * - running  : カメラ動作中
 * - error    : エラー（内容は操作パネルに表示）
 */
export type AppStatus = 'booting' | 'idle' | 'starting' | 'running' | 'error';

export interface Settings {
  /** 最後に使ったカメラの ID（無ければ既定のカメラ） */
  cameraId: string | null;
  /** 顔検出の実行方式 */
  delegate: DelegatePreference;
  /** 背景の種類（画像は保存しないので、次回起動時に画像だった場合はグリーンに戻る） */
  backgroundKind: BackgroundKind;
  /** 単色背景の色 */
  solidColor: string;
  /** 描画の上限 fps */
  fpsCap: 30 | 60;
  /** 鏡のように動かすか */
  mirror: boolean;
  /** 正面の基準（ラジアン） */
  offset: HeadAngles;
  /** 視線を動かすか */
  gaze: boolean;
  /** 怒り・悲しみ・驚きを自動で付けるか */
  emotions: boolean;
  /** 表情の感度（0.5〜2） */
  sensitivity: number;
  /** 腕を動かすか（姿勢検出を使う） */
  arms: boolean;
}

const STORAGE_KEY = 'avacam.settings.v1';

const DEFAULT_SETTINGS: Settings = {
  cameraId: null,
  delegate: 'auto',
  backgroundKind: 'green',
  solidColor: '#2b3a55',
  fpsCap: 30,
  mirror: true,
  offset: { yaw: 0, pitch: 0, roll: 0 },
  gaze: true,
  emotions: true,
  sensitivity: 1,
  arms: true,
};

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const p = JSON.parse(raw) as Partial<Settings>;
    return {
      cameraId: typeof p.cameraId === 'string' ? p.cameraId : null,
      delegate: p.delegate === 'CPU' ? 'CPU' : 'auto',
      backgroundKind: p.backgroundKind === 'solid' ? 'solid' : 'green',
      solidColor: typeof p.solidColor === 'string' && /^#[0-9a-f]{6}$/i.test(p.solidColor) ? p.solidColor : DEFAULT_SETTINGS.solidColor,
      fpsCap: p.fpsCap === 60 ? 60 : 30,
      mirror: p.mirror !== false,
      offset: { yaw: num(p.offset?.yaw), pitch: num(p.offset?.pitch), roll: num(p.offset?.roll) },
      gaze: p.gaze !== false,
      emotions: p.emotions !== false,
      sensitivity:
        typeof p.sensitivity === 'number' && Number.isFinite(p.sensitivity)
          ? Math.round(Math.max(0.5, Math.min(2, p.sensitivity)) * 10) / 10
          : 1,
      arms: p.arms !== false,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 保存できなくても動作には影響しないので無視する
  }
}
