// 顔検出の結果を、アバターに反映できる「姿勢と表情」に変換します。
//   1. 行列から顔の角度を取り出す
//   2. 「正面の基準」を引く（キャリブレーション）
//   3. 左右反転（鏡モード）なら、左右の向き・傾き・左右の目を入れ替える
//   4. まばたき・口の形・笑顔・喜怒哀楽・視線を、52 種類の表情の値から計算する
//   5. One Euro フィルターで細かい揺れを抑える
//
// 表情の値の名前は Apple の ARKit と同じ（eyeBlinkLeft, jawOpen, mouthSmileLeft …）。
// 実機での確認により、「Left」は本人の左を表します。

import { OneEuroFilter } from './OneEuroFilter';
import type { FaceResult } from './messages';
import { matrixToAngles, type HeadAngles } from './pose';
import { EXPRESSION_KEYS, type Expressions } from '../avatar/Avatar';
import type { TrackedArms } from './ArmSolver';

/** アバターに渡す、顔から求めた値（角度・左右はアバター側の約束に合わせたもの） */
export interface TrackedFace {
  yaw: number;
  pitch: number;
  roll: number;
  blinkLeft: number;
  blinkRight: number;
  mouthOpen: number;
  lookYaw: number;
  lookPitch: number;
  expressions: Expressions;
  /** 52 種類の値（左右はアバター基準に変換済み。パーフェクトシンク用） */
  raw: Record<string, number>;
  /** 腕の向き（腕を動かす設定で、腕が見えているときだけ） */
  arms?: TrackedArms | null;
}

export interface SolverOptions {
  /** true なら鏡のように動かす（自分が右を向くと、画面の中のアバターも画面の右を向く） */
  mirror: boolean;
  /** 正面の基準（ラジアン） */
  offset: HeadAngles;
  /** 視線を動かすか */
  gaze: boolean;
  /** 喜怒哀楽（怒り・悲しみ・驚き）を自動で付けるか。笑顔は常に反映する */
  emotions: boolean;
  /** 表情の感度（1 が標準。大きいほど小さな動きでも表情が出る） */
  sensitivity: number;
}

const DEG = Math.PI / 180;
const LIMITS = { yaw: 50 * DEG, pitch: 35 * DEG, roll: 35 * DEG };
/** 視線の最大角度 */
const GAZE_MAX = { yaw: 25 * DEG, pitch: 18 * DEG };

/** まばたき：この値以下は「開いている」、以上は「閉じている」とみなし、その間を 0〜1 に広げる */
const BLINK_OPEN = 0.25;
const BLINK_CLOSED = 0.55;
/** 口：jawOpen の値をこの範囲で 0〜1 に広げる */
const MOUTH_MIN = 0.03;
const MOUTH_MAX = 0.45;
/** 目を細める値（eyeSquint）は、これより小さければ 0 とみなす（ふつうの顔でも出やすいため） */
const SQUINT_START = 0.3;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const remap = (v: number, lo: number, hi: number): number => clamp((v - lo) / (hi - lo), 0, 1);

/** 名前の Left / Right を入れ替える（鏡モードで、本人の左 → アバターの右 にするため） */
function swapSide(name: string): string {
  if (name.endsWith('Left')) return name.slice(0, -4) + 'Right';
  if (name.endsWith('Right')) return name.slice(0, -5) + 'Left';
  return name;
}

export class FaceSolver {
  // 角度はしっかりならし、まばたき・口は速さを優先する
  private readonly fYaw = new OneEuroFilter(1.5, 1.2);
  private readonly fPitch = new OneEuroFilter(1.5, 1.2);
  private readonly fRoll = new OneEuroFilter(1.5, 1.2);
  private readonly fBlinkL = new OneEuroFilter(4, 3);
  private readonly fBlinkR = new OneEuroFilter(4, 3);
  private readonly fMouth = new OneEuroFilter(3, 2);
  private readonly fLookYaw = new OneEuroFilter(1.2, 0.8);
  private readonly fLookPitch = new OneEuroFilter(1.2, 0.8);
  private readonly fExpr = new Map<keyof Expressions, OneEuroFilter>(
    EXPRESSION_KEYS.map((k) => [k, new OneEuroFilter(2.5, 1.5)]),
  );

  /** 最後に計算した、基準を引く前の角度（「正面の基準を取る」で使う） */
  lastRawAngles: HeadAngles | null = null;
  /** 目を閉じているあいだは視線を更新しない（閉じると視線が下を向いたと誤検出されるため） */
  private heldLook = { yaw: 0, pitch: 0 };

  /** 顔が見つかったときだけ値を返します（見つからなければ null）。 */
  solve(result: FaceResult, timeMs: number, opts: SolverOptions): TrackedFace | null {
    if (!result.hasFace || !result.matrix) return null;

    const raw = matrixToAngles(result.matrix);
    this.lastRawAngles = raw;

    // ---- 頭の向き：本人の向き → アバターの向き（反転なしなら同じ向き、鏡なら左右が逆） ----
    const sign = opts.mirror ? -1 : 1;
    const yaw = clamp(sign * (raw.yaw - opts.offset.yaw), -LIMITS.yaw, LIMITS.yaw);
    const pitch = clamp(raw.pitch - opts.offset.pitch, -LIMITS.pitch, LIMITS.pitch);
    const roll = clamp(sign * (raw.roll - opts.offset.roll), -LIMITS.roll, LIMITS.roll);

    const b = result.blendshapes;
    const v = (name: string): number => b[name] ?? 0;
    const s = opts.sensitivity;
    /** 感度をかけた値 */
    const sv = (name: string): number => clamp(v(name) * s, 0, 1);
    const avg2 = (a: string): number => (sv(`${a}Left`) + sv(`${a}Right`)) / 2;

    // ---- まばたき（本人の左右 → アバターの左右） ----
    const subjectLeft = remap(v('eyeBlinkLeft'), BLINK_OPEN, BLINK_CLOSED);
    const subjectRight = remap(v('eyeBlinkRight'), BLINK_OPEN, BLINK_CLOSED);
    const avatarLeft = opts.mirror ? subjectRight : subjectLeft;
    const avatarRight = opts.mirror ? subjectLeft : subjectRight;

    // ---- 口の開き ----
    const open = remap(v('jawOpen') * s, MOUTH_MIN, MOUTH_MAX);

    // ---- 口の形（あいうえお） ----
    // 「すぼめ（う・お）」「横に広げる（い・え）」「縦に開く（あ）」の3つの量から決める
    const round = remap(Math.max(sv('mouthFunnel'), sv('mouthPucker')), 0.15, 0.6);
    const wide = remap(avg2('mouthStretch') + 0.3 * avg2('mouthSmile'), 0.08, 0.42) * (1 - round);
    const shaped = {
      aa: open * (1 - round) * (1 - wide),
      ih: wide * (1 - open) * 0.8,
      ou: round * (1 - open),
      ee: wide * open,
      oh: round * open,
    };
    // 合計が 1 を超えないように整える（混ざりすぎると崩れるため）
    const total = shaped.aa + shaped.ih + shaped.ou + shaped.ee + shaped.oh;
    if (total > 1) for (const k of Object.keys(shaped) as Array<keyof typeof shaped>) shaped[k] /= total;

    // ---- 笑顔・喜怒哀楽 ----
    const happy = remap(avg2('mouthSmile') * 0.8 + avg2('cheekSquint') * 0.2, 0.25, 0.65);
    let angry = 0;
    let sad = 0;
    let surprised = 0;
    if (opts.emotions) {
      // 誤判定を減らすため、笑っているときは他の感情を弱める
      const notHappy = 1 - happy;
      surprised = remap(avg2('browOuterUp') * 0.5 + avg2('eyeWide') * 0.3 + sv('browInnerUp') * 0.2, 0.35, 0.7);
      angry = remap(avg2('browDown'), 0.35, 0.7) * notHappy * (1 - surprised);
      sad = remap(sv('browInnerUp') * 0.6 + avg2('mouthFrown') * 0.4, 0.3, 0.6) * notHappy * (1 - surprised);
    }

    // ---- 視線 ----
    let lookYaw = 0;
    let lookPitch = 0;
    if (opts.gaze) {
      const eyesClosed = Math.max(subjectLeft, subjectRight) > 0.5;
      if (!eyesClosed) {
        // 本人の左を見る量：左目は外側（Out）、右目は内側（In）に動く
        const towardLeft = (v('eyeLookOutLeft') - v('eyeLookInLeft') + v('eyeLookInRight') - v('eyeLookOutRight')) / 2;
        const up = (v('eyeLookUpLeft') + v('eyeLookUpRight')) / 2 - (v('eyeLookDownLeft') + v('eyeLookDownRight')) / 2;
        this.heldLook = {
          yaw: clamp(sign * towardLeft * 1.6, -1, 1) * GAZE_MAX.yaw,
          pitch: clamp(-up * 1.6, -1, 1) * GAZE_MAX.pitch,
        };
      }
      lookYaw = this.heldLook.yaw;
      lookPitch = this.heldLook.pitch;
    }

    // ---- パーフェクトシンク用の 52 種類の値（左右をアバター基準に） ----
    const rawOut: Record<string, number> = {};
    for (const [name, value] of Object.entries(b)) {
      if (name === '_neutral') continue;
      rawOut[opts.mirror ? swapSide(name) : name] = clamp(value * s, 0, 1);
    }
    // MediaPipe の jawOpen は大きく口を開けても 0.5 前後にしかならないため、口の開き（0〜1 に広げた値）を使う
    rawOut.jawOpen = open;
    // 目を細める値は、ふつうの顔でも 0.2〜0.4 ほど出ることが多く、目が小さく見えるので、はっきり細めたときだけ使う
    for (const side of ['Left', 'Right']) rawOut[`eyeSquint${side}`] = remap(rawOut[`eyeSquint${side}`] ?? 0, SQUINT_START, 1);
    // 「い・え」は、唇を横に引くだけだと口の形に見えにくいので、上唇を少し上げ、下唇を少し下げて歯を見せる
    const wideShape = shaped.ih + shaped.ee * 0.7;
    for (const side of ['Left', 'Right']) {
      const lift = (name: string, amount: number): void => {
        rawOut[`${name}${side}`] = Math.max(rawOut[`${name}${side}`] ?? 0, clamp(wideShape * amount, 0, 1));
      };
      lift('mouthStretch', 0.8);
      lift('mouthSmile', 0.35);
      lift('mouthUpperUp', 0.5);
      lift('mouthLowerDown', 0.5);
    }

    const f = (k: keyof Expressions, value: number): number => clamp(this.fExpr.get(k)!.filter(value, timeMs), 0, 1);
    return {
      yaw: this.fYaw.filter(yaw, timeMs),
      pitch: this.fPitch.filter(pitch, timeMs),
      roll: this.fRoll.filter(roll, timeMs),
      blinkLeft: clamp(this.fBlinkL.filter(avatarLeft, timeMs), 0, 1),
      blinkRight: clamp(this.fBlinkR.filter(avatarRight, timeMs), 0, 1),
      mouthOpen: clamp(this.fMouth.filter(open, timeMs), 0, 1),
      lookYaw: this.fLookYaw.filter(lookYaw, timeMs),
      lookPitch: this.fLookPitch.filter(lookPitch, timeMs),
      expressions: {
        aa: f('aa', shaped.aa),
        ih: f('ih', shaped.ih),
        ou: f('ou', shaped.ou),
        ee: f('ee', shaped.ee),
        oh: f('oh', shaped.oh),
        happy: f('happy', happy),
        angry: f('angry', angry),
        sad: f('sad', sad),
        surprised: f('surprised', surprised),
      },
      raw: rawOut,
    };
  }

  /** 顔を見失ったときや、設定を変えたときに呼ぶ（古い値を引きずらないように） */
  reset(): void {
    for (const flt of [this.fYaw, this.fPitch, this.fRoll, this.fBlinkL, this.fBlinkR, this.fMouth, this.fLookYaw, this.fLookPitch])
      flt.reset();
    for (const flt of this.fExpr.values()) flt.reset();
    this.heldLook = { yaw: 0, pitch: 0 };
  }
}
