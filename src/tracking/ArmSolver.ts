// 姿勢検出の結果（肩・ひじ・手首・手の位置）から、アバターの腕・手首・上半身の向きを求めます。
//
// 求めるのは、体（肩の線）を基準にした向き（長さ 1 の矢印）です。
//   x + … アバターの左　y + … 上　z + … アバターの前（カメラの方）
// 左右はアバター基準に変換済み（鏡モードなら、本人の右腕がアバターの左腕になる）。
//
// 正確に動かすための工夫：
//   - 上下左右の向きは、画像の中の位置（2D）から求める。姿勢検出のワールド座標より正確なため。
//   - 奥行き（カメラの方へ腕を伸ばした量）は、「腕の長さ」と「画像の中で見えている長さ」の差から求める。
//     腕をカメラの方へ向けるほど、画像の中では短く見えるので、その縮み具合から奥行きが分かる。
//     腕の長さは、肩幅に対する比率を姿勢検出のワールド座標から求める。前か後ろかはワールド座標の向きで決める。
//   - 上半身のひねり（左右の向き）と傾きも求めて、体ごと動かす。

import { OneEuroFilter } from './OneEuroFilter';
import type { ArmLandmarks } from './messages';

export type Vec3 = [number, number, number];

/** 手の向き */
export interface HandTarget {
  /** 手首 → 指の付け根（人差し指と小指の真ん中） */
  dir: Vec3;
  /** 手のひらが向いている方向 */
  palm: Vec3;
}

/** 片腕の向き */
export interface ArmTarget {
  /** 肩 → ひじ */
  upper: Vec3;
  /** ひじ → 手首 */
  lower: Vec3;
  /** 手（手が見えないときは null） */
  hand: HandTarget | null;
}

/** アバターの左右それぞれの腕（見えていない腕は null）と、上半身の向き */
export interface TrackedArms {
  left: ArmTarget | null;
  right: ArmTarget | null;
  /** 上半身のひねり（+ でアバターから見て左を向く）と傾き（+ でアバターから見て左に傾く）。ラジアン */
  torso: { yaw: number; roll: number };
}

/** この確からしさ未満の点は「見えていない」とみなす */
const MIN_VISIBILITY = 0.5;
/** 手の点は小さくて不安定なので、少し厳しめに見る */
const MIN_HAND_VISIBILITY = 0.6;
/** 上半身の動きの上限（ラジアン） */
const TORSO_YAW_MAX = 0.6;
const TORSO_ROLL_MAX = 0.35;
/** 腕の長さ（肩幅に対する比率）の初期値。動かしているうちに、その人の比率に合わせていく */
const DEFAULT_RATIO = { upper: 0.85, lower: 0.75 };

// 点の並び（messages.ts の ARM_POINTS と同じ）
const L_SH = 0, R_SH = 1, L_EL = 2, R_EL = 3, L_WR = 4, R_WR = 5, L_PINKY = 6, R_PINKY = 7, L_INDEX = 8, R_INDEX = 9;

type V = { x: number; y: number; z: number };
const v = (x: number, y: number, z: number): V => ({ x, y, z });
const add = (a: V, b: V): V => v(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a: V, b: V): V => v(a.x - b.x, a.y - b.y, a.z - b.z);
const scale = (a: V, s: number): V => v(a.x * s, a.y * s, a.z * s);
const dot = (a: V, b: V): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V, b: V): V => v(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const len = (a: V): number => Math.hypot(a.x, a.y, a.z);
const norm = (a: V): V => {
  const l = len(a) || 1;
  return v(a.x / l, a.y / l, a.z / l);
};
const flipX = (a: V): V => v(-a.x, a.y, a.z);
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const toVec3 = (a: V): Vec3 => [a.x, a.y, a.z];

/** 3つの値（x, y, z）をまとめてなめらかにする。速く動かしたときは追従を優先する（One Euro） */
class VecFilter {
  private readonly f = [new OneEuroFilter(2.0, 1.5), new OneEuroFilter(2.0, 1.5), new OneEuroFilter(2.0, 1.5)];
  filter(a: V, t: number): V {
    return norm(v(this.f[0].filter(a.x, t), this.f[1].filter(a.y, t), this.f[2].filter(a.z, t)));
  }
  reset(): void {
    for (const f of this.f) f.reset();
  }
}

interface SideState {
  upper: VecFilter;
  lower: VecFilter;
  handDir: VecFilter;
  handPalm: VecFilter;
  /** 腕の長さ（肩幅に対する比率）。その人の体に合わせて少しずつ更新する */
  ratio: { upper: number; lower: number };
  seen: boolean;
  handSeen: boolean;
}

const newSide = (): SideState => ({
  upper: new VecFilter(),
  lower: new VecFilter(),
  handDir: new VecFilter(),
  handPalm: new VecFilter(),
  ratio: { ...DEFAULT_RATIO },
  seen: false,
  handSeen: false,
});

export class ArmSolver {
  /** 本人の左右ごとの状態（左右を入れ替えても値が混ざらないように本人基準で持つ） */
  private readonly sides = { left: newSide(), right: newSide() };
  private readonly fYaw = new OneEuroFilter(1.5, 1.0);
  private readonly fRoll = new OneEuroFilter(1.5, 1.0);
  /** 前回の結果（姿勢検出をしなかったコマでは、これを使い続ける） */
  private last: TrackedArms | null = null;

  /**
   * @param arms 姿勢検出の結果（体が見つからなければ null、このコマで検出しなかったなら undefined）
   * @param mirror 鏡モードか
   */
  solve(arms: ArmLandmarks | null | undefined, timeMs: number, mirror: boolean): TrackedArms | null {
    if (arms === undefined) return this.last;
    this.last = this.solveFrame(arms, timeMs, mirror);
    return this.last;
  }

  private solveFrame(arms: ArmLandmarks | null, timeMs: number, mirror: boolean): TrackedArms | null {
    if (!arms) {
      this.reset();
      return null;
    }
    const vis = (i: number): number => arms.visibility[i] ?? 0;
    const seen = (i: number, min = MIN_VISIBILITY): boolean => vis(i) >= min;
    if (!seen(L_SH) || !seen(R_SH)) {
      this.reset();
      return null;
    }

    // 本人基準の座標（x: 本人の左、y: 上、z: カメラの方）。カメラの映像は反転していないので、画像の右 = 本人の左
    // 画像の中の位置（縦の長さを 1 とした単位。奥行きは 0）
    const img = (i: number): V => v(arms.image[i * 2] * arms.aspect, -arms.image[i * 2 + 1], 0);
    // ワールド座標（メートル）
    const world = (i: number): V => v(arms.points[i * 3], -arms.points[i * 3 + 1], -arms.points[i * 3 + 2]);

    // ---- 肩幅（画像の単位）。体が斜めを向くと肩幅は短く見えるので、ワールド座標で補正する ----
    const shImg = sub(img(L_SH), img(R_SH));
    const shWorld = sub(world(L_SH), world(R_SH));
    const shWorldLen = Math.max(len(shWorld), 1e-3);
    const inPlane = Math.hypot(shWorld.x, shWorld.y) / shWorldLen; // 肩の線のうち、画像の面に沿っている割合
    const shoulderWidth = len(shImg) / Math.max(inPlane, 0.5);
    /** ワールド座標（メートル）→ 画像の単位への換算 */
    const k = shoulderWidth / shWorldLen;

    // ---- 体の向き：肩の線を横軸にする ----
    const xs = norm(v(shImg.x, shImg.y, shWorld.z * k));
    const up = v(0, 1, 0);
    const ys = norm(sub(up, scale(xs, dot(up, xs))));
    const zs = cross(xs, ys);
    const toBody = (a: V): V => v(dot(a, xs), dot(a, ys), dot(a, zs));

    // 上半身のひねり・傾き（本人基準 → アバター基準）
    let yaw = Math.atan2(-xs.z, Math.hypot(xs.x, xs.y)) * 0.8;
    let roll = -Math.atan2(xs.y, xs.x);
    if (mirror) {
      yaw = -yaw;
      roll = -roll;
    }
    const torso = {
      yaw: clamp(this.fYaw.filter(yaw, timeMs), -TORSO_YAW_MAX, TORSO_YAW_MAX),
      roll: clamp(this.fRoll.filter(roll, timeMs), -TORSO_ROLL_MAX, TORSO_ROLL_MAX),
    };

    /**
     * a → b の向き。上下左右は画像から、奥行きは「長さの縮み」から求める。
     * ratioKey があれば、その骨の長さ（肩幅に対する比率）を使う。
     */
    const segment = (a: number, b: number, state: SideState, ratioKey: 'upper' | 'lower'): V => {
      const d2 = sub(img(b), img(a));
      const dw = sub(world(b), world(a));
      // その人の腕の長さ（比率）をワールド座標から少しずつ学ぶ
      const r = len(dw) / shWorldLen;
      if (r > 0.3 && r < 1.6) state.ratio[ratioKey] += (r - state.ratio[ratioKey]) * 0.05;
      const boneLen = state.ratio[ratioKey] * shoulderWidth;
      const seenLen = Math.hypot(d2.x, d2.y);
      let depth = Math.sqrt(Math.max(0, boneLen * boneLen - seenLen * seenLen));
      // 前（カメラの方）か後ろかは、ワールド座標の向きで決める。どちらとも言いにくいときは奥行きを弱める
      const wz = dw.z / Math.max(len(dw), 1e-3);
      depth *= Math.sign(wz) * Math.min(1, Math.abs(wz) / 0.2);
      return norm(v(d2.x, d2.y, depth));
    };

    /** 手の向き（手の点は小さいので、奥行きはワールド座標をそのまま換算して使う） */
    const handVec = (a: number, b: number): V => {
      const d2 = sub(img(b), img(a));
      return v(d2.x, d2.y, (world(b).z - world(a).z) * k);
    };

    const solveSide = (side: 'left' | 'right', avatarSign: 1 | -1): ArmTarget | null => {
      const [sh, el, wr, pinky, index] = side === 'left' ? [L_SH, L_EL, L_WR, L_PINKY, L_INDEX] : [R_SH, R_EL, R_WR, R_PINKY, R_INDEX];
      const st = this.sides[side];
      if (!seen(el)) {
        if (st.seen) {
          st.upper.reset();
          st.lower.reset();
          st.seen = false;
        }
        this.resetHand(st);
        return null;
      }
      let upper = toBody(segment(sh, el, st, 'upper'));
      // 手首が見えないときは、腕をまっすぐ伸ばした形にする
      let lower = seen(wr) ? toBody(segment(el, wr, st, 'lower')) : upper;

      let hand: HandTarget | null = null;
      if (seen(wr) && seen(pinky, MIN_HAND_VISIBILITY) && seen(index, MIN_HAND_VISIBILITY)) {
        const knuckles = scale(add(handVec(wr, pinky), handVec(wr, index)), 0.5);
        let dir = toBody(knuckles);
        let across = toBody(sub(handVec(wr, index), handVec(wr, pinky))); // 小指 → 人差し指（親指の側）
        if (mirror) {
          dir = flipX(dir);
          across = flipX(across);
        }
        // 手のひらの向き：T ポーズで手のひらが下を向くように、アバターの左右で掛け算の順を変える
        const palm = scale(cross(dir, across), avatarSign);
        if (len(dir) > 1e-4 && len(palm) > 1e-4) {
          st.handSeen = true;
          const d = st.handDir.filter(norm(dir), timeMs);
          const p = st.handPalm.filter(norm(palm), timeMs);
          hand = { dir: toVec3(d), palm: toVec3(p) };
        }
      } else {
        this.resetHand(st);
      }

      if (mirror) {
        upper = flipX(upper);
        lower = flipX(lower);
      }
      st.seen = true;
      const u = st.upper.filter(upper, timeMs);
      const l = st.lower.filter(lower, timeMs);
      return { upper: toVec3(u), lower: toVec3(l), hand };
    };

    // 鏡モードでは、本人の左腕がアバターの右腕になる
    const subjectLeft = solveSide('left', mirror ? -1 : 1);
    const subjectRight = solveSide('right', mirror ? 1 : -1);
    if (!subjectLeft && !subjectRight) return { left: null, right: null, torso };
    return mirror ? { left: subjectRight, right: subjectLeft, torso } : { left: subjectLeft, right: subjectRight, torso };
  }

  private resetHand(st: SideState): void {
    if (!st.handSeen) return;
    st.handDir.reset();
    st.handPalm.reset();
    st.handSeen = false;
  }

  reset(): void {
    this.last = null;
    this.fYaw.reset();
    this.fRoll.reset();
    for (const st of [this.sides.left, this.sides.right]) {
      st.upper.reset();
      st.lower.reset();
      this.resetHand(st);
      st.seen = false;
    }
  }
}
