// すべてのアバター（標準アバター・VRM）に共通する「形」を決めます。
// 動かす側（AvatarController）は、この形だけを知っていれば、どのアバターでも同じように動かせます。

import type { Object3D, Vector3 } from 'three';

/** 表情の値（すべて 0〜1） */
export interface Expressions {
  /** 口の形「あ」 */
  aa: number;
  /** 口の形「い」 */
  ih: number;
  /** 口の形「う」 */
  ou: number;
  /** 口の形「え」 */
  ee: number;
  /** 口の形「お」 */
  oh: number;
  /** 笑顔 */
  happy: number;
  /** 怒り */
  angry: number;
  /** 悲しみ */
  sad: number;
  /** 驚き */
  surprised: number;
}

export const EXPRESSION_KEYS: Array<keyof Expressions> = ['aa', 'ih', 'ou', 'ee', 'oh', 'happy', 'angry', 'sad', 'surprised'];

export const NEUTRAL_EXPRESSIONS: Expressions = {
  aa: 0,
  ih: 0,
  ou: 0,
  ee: 0,
  oh: 0,
  happy: 0,
  angry: 0,
  sad: 0,
  surprised: 0,
};

/** 片腕の姿勢（向きは体を基準にした長さ 1 の矢印。x + アバターの左、y + 上、z + 前） */
export interface ArmPose {
  /** 肩 → ひじ */
  upper: [number, number, number];
  /** ひじ → 手首 */
  lower: [number, number, number];
  /** 腕の動きをどれだけ反映するか（0 = 下ろした待機の姿勢、1 = 検出した向き） */
  weight: number;
  /** 手首 → 指の付け根の向き */
  handDir: [number, number, number];
  /** 手のひらの向き */
  handPalm: [number, number, number];
  /** 手の向きをどれだけ反映するか（0 = 前腕にまっすぐ続く） */
  handWeight: number;
}

/** 上半身の向き（ラジアン） */
export interface TorsoPose {
  /** ひねり（+ でアバターから見て左を向く） */
  yaw: number;
  /** 傾き（+ でアバターから見て左に傾く） */
  roll: number;
  /** どれだけ反映するか（0〜1） */
  weight: number;
}

/** アバターに反映する姿勢と表情（角度はラジアン、表情は 0〜1） */
export interface AvatarPose {
  /** 頭の左右の向き（+ でアバターから見て左を向く） */
  yaw: number;
  /** 頭の上下の向き（+ で下を向く） */
  pitch: number;
  /** 首のかしげ（+ でアバターから見て左に傾く） */
  roll: number;
  /** 左目の閉じ具合（1 で閉じる） */
  blinkLeft: number;
  /** 右目の閉じ具合（1 で閉じる） */
  blinkRight: number;
  /** 口の開き具合（1 で大きく開く） */
  mouthOpen: number;
  /** 視線の左右（+ でアバターから見て左を見る。ラジアン） */
  lookYaw: number;
  /** 視線の上下（+ で下を見る。ラジアン） */
  lookPitch: number;
  /** 口の形と感情 */
  expressions: Expressions;
  /**
   * 顔検出の 52 種類の値（パーフェクトシンク用。名前は ARKit と同じ。左右はアバター基準に変換済み）。
   * 顔を検出していないときは null。
   */
  raw: Record<string, number> | null;
  /** 呼吸の動き（-1〜1） */
  breath: number;
  /** 腕（アバターの左右）。省略したときは腕を下ろした待機の姿勢 */
  arms?: { left: ArmPose; right: ArmPose; torso: TorsoPose };
}

/** 画面に表示する、アバターの情報 */
export interface AvatarInfo {
  /** 名前 */
  name: string;
  /** 作者 */
  author: string;
  /** 利用条件の要約（分かる範囲で） */
  license: string;
  /** 表情の対応状況（分かる範囲で） */
  features?: string;
}

/** アバターごとの照明の設定 */
export interface AvatarLighting {
  /** 正面やや上からの光の強さ */
  key: number;
  /** 全体を明るくする光の強さ */
  ambient: number;
  /**
   * まわりの景色の映り込みの強さ（リアル寄りのモデル向け）。
   * 0 か省略なら使わない。使うときは、明るい部分が白く飛ばないよう色の調整（トーンマッピング）もかける。
   */
  environment?: number;
}

export interface Avatar {
  /** シーンに追加する 3D オブジェクト */
  readonly object: Object3D;
  readonly info: AvatarInfo;
  /** このアバターに合う明るさ（光の強さ。省略すると標準） */
  readonly lighting?: AvatarLighting;
  /** 頭の中心のおおよその位置（カメラの構図合わせに使う） */
  getHeadPosition(target: Vector3): Vector3;
  /** 姿勢と表情を反映する */
  applyPose(pose: AvatarPose): void;
  /** 毎フレーム呼ぶ（揺れものの計算など）。dt は秒。 */
  update(dt: number): void;
  /** 使い終わったら必ず呼ぶ（GPU のメモリを解放する） */
  dispose(): void;
}
