// アバターの「動き」を決めます。
// - 呼吸と自動まばたきは常に続ける（顔を見失っても、アバターが固まらないように）
// - 顔が見えているあいだは、顔検出の結果（向き・まばたき・口の形・表情・視線）を反映する
// - 顔を見失ったら、少しのあいだ最後の姿勢を保ち、その後ゆっくり正面・無表情・自動まばたきに戻る
//   （どの場合も、表示されるのはアバターだけで、カメラの映像は出ない）

import { EXPRESSION_KEYS, NEUTRAL_EXPRESSIONS, type ArmPose, type Avatar, type AvatarPose, type TorsoPose } from './Avatar';
import type { TrackedFace } from '../tracking/FaceSolver';
import type { ArmTarget, TrackedArms } from '../tracking/ArmSolver';

/** 顔を見失ってから、最後の姿勢を保つ時間（秒） */
const HOLD_SEC = 0.5;
/** 顔の動きに切り替わるまでの時間（秒） */
const FADE_IN_SEC = 0.25;
/** 見失ったあと、正面に戻るまでの時間（秒） */
const FADE_OUT_SEC = 1.0;
/** 検出結果への追従の速さ（大きいほど速い）。検出のコマ間を描画で滑らかにつなぐ。 */
const FOLLOW_ANGLE = 18;
const FOLLOW_FACE = 30;
const FOLLOW_EXPRESSION = 15;
const FOLLOW_LOOK = 20;
const FOLLOW_ARM = 28;
const FOLLOW_HAND = 22;
const FOLLOW_TORSO = 12;
/** 腕が見えてから動きに切り替わるまで／見えなくなってから下ろすまでの時間（秒） */
const ARM_FADE_IN_SEC = 0.25;
const ARM_FADE_OUT_SEC = 0.7;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** 毎フレーム、目標に一定の割合で近づける（フレームレートが変わっても同じ速さ） */
const approach = (cur: number, target: number, rate: number, dt: number): number =>
  lerp(cur, target, 1 - Math.exp(-rate * dt));

function restArm(side: 1 | -1): ArmPose {
  return {
    upper: [side * 0.36, -0.93, 0],
    lower: [side * 0.36, -0.93, 0],
    weight: 0,
    handDir: [side * 0.36, -0.93, 0],
    handPalm: [0, -1, 0],
    handWeight: 0,
  };
}

/** 腕の向きを目標に近づける（向きなので、近づけたあと長さを 1 に戻す） */
function approachVec(cur: [number, number, number], target: [number, number, number], rate: number, dt: number): void {
  for (let i = 0; i < 3; i++) cur[i] = approach(cur[i], target[i], rate, dt);
  const l = Math.hypot(cur[0], cur[1], cur[2]) || 1;
  for (let i = 0; i < 3; i++) cur[i] /= l;
}

function emptyFace(): TrackedFace {
  return {
    yaw: 0,
    pitch: 0,
    roll: 0,
    blinkLeft: 0,
    blinkRight: 0,
    mouthOpen: 0,
    lookYaw: 0,
    lookPitch: 0,
    expressions: { ...NEUTRAL_EXPRESSIONS },
    raw: {},
  };
}

export class AvatarController {
  private avatar: Avatar | null = null;
  private time = 0;
  private nextBlinkAt = 2;
  private blinkStart = -1;

  /** 最新の検出結果（目標） */
  private target: TrackedFace | null = null;
  /** 目標を最後に受け取った時刻（秒、このクラスの時計） */
  private targetAt = -Infinity;
  /** 描画用に滑らかにした値 */
  private readonly smooth: TrackedFace = emptyFace();
  /** 顔の動きをどれだけ反映するか（0 = 待機の動きだけ、1 = 顔の動きだけ） */
  private weight = 0;

  private readonly pose: AvatarPose = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    blinkLeft: 0,
    blinkRight: 0,
    mouthOpen: 0,
    lookYaw: 0,
    lookPitch: 0,
    expressions: { ...NEUTRAL_EXPRESSIONS },
    raw: null,
    breath: 0,
  };
  private readonly poseRaw: Record<string, number> = {};
  private readonly arms: { left: ArmPose; right: ArmPose; torso: TorsoPose } = {
    left: restArm(1),
    right: restArm(-1),
    torso: { yaw: 0, roll: 0, weight: 0 },
  };

  setAvatar(avatar: Avatar): void {
    this.avatar = avatar;
  }

  /** 顔検出の新しい結果を渡します（顔が無かったときは null）。 */
  setTracked(face: TrackedFace | null): void {
    if (!face) return; // 見つからなかったときは、最後の値を保つ（時間がたつと自動で戻る）
    if (this.weight === 0) this.copyFace(face, this.smooth); // 久しぶりの検出は、その位置から始める
    this.target = face;
    this.targetAt = this.time;
  }

  /** 顔の動きを反映中か（見失ってからの保持時間を含む） */
  get isTracking(): boolean {
    return this.time - this.targetAt < HOLD_SEC;
  }

  /** 毎フレーム呼びます。dt は秒。 */
  update(dt: number): void {
    this.time += dt;

    // ---- 待機の動き（常に計算しておく） ----
    const breath = Math.sin((this.time * Math.PI * 2) / 4); // 約4秒周期の呼吸
    const autoBlink = this.autoBlink();
    const idleYaw = 0.02 * Math.sin(this.time * 0.7);
    const idleRoll = 0.015 * Math.sin(this.time * 0.5 + 1);

    // ---- 顔の動きの反映具合 ----
    const tracking = this.isTracking;
    if (tracking) this.weight = Math.min(1, this.weight + dt / FADE_IN_SEC);
    else this.weight = Math.max(0, this.weight - dt / FADE_OUT_SEC);

    // ---- 検出結果に滑らかに追従（見失っているあいだは、表情を無表情へ戻していく） ----
    const s = this.smooth;
    const t = this.target;
    if (t) {
      s.yaw = approach(s.yaw, t.yaw, FOLLOW_ANGLE, dt);
      s.pitch = approach(s.pitch, t.pitch, FOLLOW_ANGLE, dt);
      s.roll = approach(s.roll, t.roll, FOLLOW_ANGLE, dt);
      s.blinkLeft = approach(s.blinkLeft, t.blinkLeft, FOLLOW_FACE, dt);
      s.blinkRight = approach(s.blinkRight, t.blinkRight, FOLLOW_FACE, dt);
      s.mouthOpen = approach(s.mouthOpen, tracking ? t.mouthOpen : 0, FOLLOW_FACE, dt);
      s.lookYaw = approach(s.lookYaw, tracking ? t.lookYaw : 0, FOLLOW_LOOK, dt);
      s.lookPitch = approach(s.lookPitch, tracking ? t.lookPitch : 0, FOLLOW_LOOK, dt);
      for (const k of EXPRESSION_KEYS) {
        s.expressions[k] = approach(s.expressions[k], tracking ? t.expressions[k] : 0, FOLLOW_EXPRESSION, dt);
      }
      for (const [k, v] of Object.entries(t.raw)) {
        s.raw[k] = approach(s.raw[k] ?? 0, tracking ? v : 0, FOLLOW_FACE, dt);
      }
    }

    // ---- 合成：待機の動き ⇔ 顔の動き ----
    const w = this.weight;
    const p = this.pose;
    p.breath = breath;
    p.yaw = lerp(idleYaw, s.yaw, w);
    p.pitch = lerp(0, s.pitch, w);
    p.roll = lerp(idleRoll, s.roll, w);
    p.blinkLeft = lerp(autoBlink, s.blinkLeft, w);
    p.blinkRight = lerp(autoBlink, s.blinkRight, w);
    p.mouthOpen = s.mouthOpen * w;
    p.lookYaw = s.lookYaw * w;
    p.lookPitch = s.lookPitch * w;
    for (const k of EXPRESSION_KEYS) p.expressions[k] = s.expressions[k] * w;

    // パーフェクトシンク用：顔を見ていないときは null（アバター側は通常の表情を使う）
    if (w > 0 && t) {
      for (const [k, v] of Object.entries(s.raw)) this.poseRaw[k] = v * w;
      // 目はまばたきの合成結果に合わせる（見失ったときの自動まばたきが効くように）
      this.poseRaw.eyeBlinkLeft = p.blinkLeft;
      this.poseRaw.eyeBlinkRight = p.blinkRight;
      p.raw = this.poseRaw;
    } else {
      p.raw = null;
    }

    // ---- 腕：見えている腕だけ、検出した向きに滑らかに追従。見えなくなったらゆっくり下ろす ----
    const arms = tracking ? t?.arms : null;
    this.updateArm(this.arms.left, arms?.left ?? null, dt);
    this.updateArm(this.arms.right, arms?.right ?? null, dt);
    this.updateTorso(arms ?? null, dt);
    p.arms = this.arms;

    this.avatar?.applyPose(p);
  }

  private updateArm(arm: ArmPose, target: ArmTarget | null, dt: number): void {
    if (target) {
      if (arm.weight === 0) {
        // 久しぶりに見えた腕は、その向きから始める（下ろした姿勢からの切り替えは weight で行う）
        arm.upper = [...target.upper];
        arm.lower = [...target.lower];
      }
      approachVec(arm.upper, target.upper, FOLLOW_ARM, dt);
      approachVec(arm.lower, target.lower, FOLLOW_ARM, dt);
      arm.weight = Math.min(1, arm.weight + dt / ARM_FADE_IN_SEC);
    } else {
      arm.weight = Math.max(0, arm.weight - dt / ARM_FADE_OUT_SEC);
    }
    // 手の向き（手が見えないときは、前腕にまっすぐ続く形へ戻す）
    const hand = target?.hand;
    if (hand) {
      if (arm.handWeight === 0) {
        arm.handDir = [...hand.dir];
        arm.handPalm = [...hand.palm];
      }
      approachVec(arm.handDir, hand.dir, FOLLOW_HAND, dt);
      approachVec(arm.handPalm, hand.palm, FOLLOW_HAND, dt);
      arm.handWeight = Math.min(1, arm.handWeight + dt / ARM_FADE_IN_SEC);
    } else {
      arm.handWeight = Math.max(0, arm.handWeight - dt / ARM_FADE_OUT_SEC);
    }
  }

  private updateTorso(arms: TrackedArms | null, dt: number): void {
    const t = this.arms.torso;
    if (arms) {
      t.yaw = approach(t.yaw, arms.torso.yaw, FOLLOW_TORSO, dt);
      t.roll = approach(t.roll, arms.torso.roll, FOLLOW_TORSO, dt);
      t.weight = Math.min(1, t.weight + dt / ARM_FADE_IN_SEC);
    } else {
      t.weight = Math.max(0, t.weight - dt / ARM_FADE_OUT_SEC);
    }
  }

  private copyFace(from: TrackedFace, to: TrackedFace): void {
    to.yaw = from.yaw;
    to.pitch = from.pitch;
    to.roll = from.roll;
    to.blinkLeft = from.blinkLeft;
    to.blinkRight = from.blinkRight;
    to.mouthOpen = from.mouthOpen;
    to.lookYaw = from.lookYaw;
    to.lookPitch = from.lookPitch;
    Object.assign(to.expressions, from.expressions);
    Object.assign(to.raw, from.raw);
    to.arms = from.arms;
  }

  private autoBlink(): number {
    const DURATION = 0.15;
    if (this.blinkStart < 0 && this.time >= this.nextBlinkAt) this.blinkStart = this.time;
    if (this.blinkStart < 0) return 0;
    const t = (this.time - this.blinkStart) / DURATION;
    if (t >= 1) {
      this.blinkStart = -1;
      this.nextBlinkAt = this.time + 2 + Math.random() * 4;
      return 0;
    }
    return 1 - Math.abs(t * 2 - 1); // 0 → 1 → 0
  }
}
