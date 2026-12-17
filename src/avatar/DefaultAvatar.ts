// アプリに内蔵している「標準アバター」です。
// 外部ファイルを使わず、Three.js の基本図形だけで組み立てた、このアプリのオリジナルキャラクターです。
// （ライセンスの心配なく、VRM が無くてもすぐに試せるようにするためのものです）
//
// 座標の約束：アバターは +Z 方向（カメラの方）を向いて立ち、+X がアバターから見て左です。単位はメートル。

import * as THREE from 'three';
import { NEUTRAL_EXPRESSIONS, type Avatar, type AvatarInfo, type AvatarPose } from './Avatar';

const COLORS = {
  skin: '#ffe0cc',
  hair: '#4a3a5c',
  eye: '#2b2140',
  highlight: '#ffffff',
  mouth: '#b2455a',
  blush: '#ff9aa8',
  hoodie: '#4fb3a9',
  hoodieDark: '#3c8f87',
};

const NECK_Y = 1.33;
const HEAD_OFFSET = 0.15; // 首の付け根から頭の中心まで
const HEAD_R = 0.13;
/** 眉の高さ（頭の中心から） */
const BROW_Y = 0.045;
/** 視線の最大角度（FaceSolver と同じ値。黒目の移動量の計算に使う） */
const GAZE_RANGE = { yaw: (25 * Math.PI) / 180, pitch: (18 * Math.PI) / 180 };
/** 顔（球）の表面から少し浮かせた奥行き。眉を表面に沿わせるのに使う */
const browZ = (x: number, y: number): number => Math.sqrt(Math.max(0, HEAD_R * HEAD_R - x * x - y * y)) + 0.004;

export class DefaultAvatar implements Avatar {
  readonly object = new THREE.Group();
  readonly info: AvatarInfo = {
    name: '標準アバター',
    author: 'AvaCam（内蔵）',
    license: 'このアプリの一部として自由に使えます',
    features: '口の形 5/5・感情 4/4・視線 あり・パーフェクトシンク 非対応',
  };

  private readonly neck = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly body: THREE.Mesh;
  private readonly eyeL = new THREE.Group();
  private readonly eyeR = new THREE.Group();
  /** 黒目（視線で動かす部分） */
  private readonly irisL = new THREE.Group();
  private readonly irisR = new THREE.Group();
  /** 笑ったときの目（「＾」の形） */
  private readonly smileEyeL: THREE.Mesh;
  private readonly smileEyeR: THREE.Mesh;
  private readonly browL = new THREE.Group();
  private readonly browR = new THREE.Group();
  private readonly mouth: THREE.Mesh;
  /** 口を閉じて笑ったときの口（「‿」の形）と、悲しいときの口（「⌒」の形） */
  private readonly smileMouth: THREE.Mesh;
  private readonly frownMouth: THREE.Mesh;
  private readonly smileMouthMat: THREE.MeshBasicMaterial;
  private readonly frownMouthMat: THREE.MeshBasicMaterial;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  constructor() {
    const mat = (color: string, opts: THREE.MeshToonMaterialParameters = {}): THREE.MeshToonMaterial => {
      const m = new THREE.MeshToonMaterial({ color, ...opts });
      this.materials.push(m);
      return m;
    };
    const geo = <T extends THREE.BufferGeometry>(g: T): T => {
      this.geometries.push(g);
      return g;
    };
    const sphere = geo(new THREE.SphereGeometry(1, 32, 24));

    // ---- 体（パーカー） ----
    const hoodieMat = mat(COLORS.hoodie);
    // 胴体：下が少し広がった円柱
    this.body = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.17, 0.2, 0.42, 32)), hoodieMat);
    this.body.position.y = 1.03;
    this.body.scale.z = 0.7;
    this.object.add(this.body);

    // 肩：胴体の上に平たい球を乗せて、丸いなで肩にする
    const shoulders = new THREE.Mesh(sphere, hoodieMat);
    shoulders.scale.set(0.17, 0.07, 0.17 * 0.7);
    shoulders.position.y = 1.24;
    this.object.add(shoulders);

    // フード（首の後ろ）
    const hood = new THREE.Mesh(sphere, mat(COLORS.hoodieDark));
    hood.scale.set(0.15, 0.07, 0.09);
    hood.position.set(0, 1.31, -0.08);
    this.object.add(hood);

    // ---- 首と頭（首の付け根を回転の中心にする） ----
    this.neck.position.y = NECK_Y;
    this.object.add(this.neck);

    const neckMesh = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.035, 0.04, 0.08, 16)), mat(COLORS.skin));
    neckMesh.position.y = 0.03;
    this.neck.add(neckMesh);

    this.head.position.y = HEAD_OFFSET;
    this.neck.add(this.head);

    const face = new THREE.Mesh(sphere, mat(COLORS.skin));
    face.scale.setScalar(HEAD_R);
    this.head.add(face);

    const hairMat = mat(COLORS.hair);
    // 髪の全体：頭より少し大きい球を後ろ上にずらし、顔の正面だけが見えるようにする
    const hair = new THREE.Mesh(sphere, hairMat);
    hair.scale.set(HEAD_R * 1.08, HEAD_R * 1.0, HEAD_R * 1.04);
    hair.position.set(0, 0.03, -0.02);
    this.head.add(hair);
    // 前髪：おでこを覆う、平たい球を3つ（眉が見えるよう、少し上に置く）
    for (const [x, y, s] of [
      [0, 0.1, 1],
      [0.058, 0.09, 0.8],
      [-0.058, 0.09, 0.8],
    ] as const) {
      const bang = new THREE.Mesh(sphere, hairMat);
      bang.scale.set(0.06 * s, 0.045 * s, 0.03);
      bang.position.set(x, y, HEAD_R * 0.8);
      bang.rotation.x = -0.5;
      this.head.add(bang);
    }
    // アホ毛
    const ahoge = new THREE.Mesh(geo(new THREE.TorusGeometry(0.03, 0.006, 8, 24, Math.PI * 1.3)), mat(COLORS.hair));
    ahoge.position.set(0.01, HEAD_R + 0.035, 0.01);
    ahoge.rotation.set(0, 0.3, 0.6);
    this.head.add(ahoge);

    // ---- 目（グループごと縦につぶして、まばたきを表現する） ----
    const eyeMat = mat(COLORS.eye);
    const hiMat = new THREE.MeshBasicMaterial({ color: COLORS.highlight });
    this.materials.push(hiMat);
    const arcGeo = geo(new THREE.TorusGeometry(0.018, 0.0035, 8, 24, Math.PI));
    const smileEyeMat = new THREE.MeshBasicMaterial({ color: COLORS.eye });
    this.materials.push(smileEyeMat);
    const smileEyes: THREE.Mesh[] = [];
    for (const [group, iris, x] of [
      [this.eyeL, this.irisL, 0.045],
      [this.eyeR, this.irisR, -0.045],
    ] as const) {
      group.position.set(x, 0.0, HEAD_R * 0.92);
      const ball = new THREE.Mesh(sphere, eyeMat);
      ball.scale.set(0.02, 0.03, 0.012);
      iris.add(ball);
      const hi = new THREE.Mesh(sphere, hiMat);
      hi.scale.setScalar(0.007);
      hi.position.set(0.006, 0.01, 0.01);
      iris.add(hi);
      group.add(iris);
      this.head.add(group);

      // 笑い目「＾」：半円の輪を、目の位置に重ねる（笑ったときだけ表示）
      const smileEye = new THREE.Mesh(arcGeo, smileEyeMat);
      smileEye.position.set(x, -0.005, HEAD_R * 0.95);
      smileEye.visible = false;
      this.head.add(smileEye);
      smileEyes.push(smileEye);
    }
    [this.smileEyeL, this.smileEyeR] = smileEyes;

    // ---- 眉（感情で角度と高さを変える） ----
    const browGeo = geo(new THREE.CapsuleGeometry(0.0028, 0.024, 4, 8));
    const browMat = mat(COLORS.hair);
    for (const [group, x] of [
      [this.browL, 0.047],
      [this.browR, -0.047],
    ] as const) {
      const brow = new THREE.Mesh(browGeo, browMat);
      brow.rotation.z = Math.PI / 2; // 横向きにする
      group.add(brow);
      // 顔の表面のすぐ外側に置き、表面の向きに合わせて少し回す（埋もれないように）
      group.position.set(x, BROW_Y, browZ(x, BROW_Y));
      group.rotation.y = Math.atan2(x, HEAD_R);
      this.head.add(group);
    }

    // ---- 口（縦横の大きさを変えて、口の開きと形を表現する） ----
    this.mouth = new THREE.Mesh(sphere, mat(COLORS.mouth));
    this.mouth.position.set(0, -0.06, HEAD_R * 0.93);
    this.head.add(this.mouth);

    // 閉じた口の笑顔「‿」と、悲しい口「⌒」（半円の輪。表情の強さで濃さを変える）
    const mouthArc = geo(new THREE.TorusGeometry(0.02, 0.0028, 8, 24, Math.PI));
    this.smileMouthMat = new THREE.MeshBasicMaterial({ color: COLORS.mouth, transparent: true, opacity: 0 });
    this.frownMouthMat = new THREE.MeshBasicMaterial({ color: COLORS.mouth, transparent: true, opacity: 0 });
    this.materials.push(this.smileMouthMat, this.frownMouthMat);
    this.smileMouth = new THREE.Mesh(mouthArc, this.smileMouthMat);
    this.smileMouth.rotation.z = Math.PI; // 下向きの弧「‿」
    this.smileMouth.position.set(0, -0.05, HEAD_R * 0.95);
    this.head.add(this.smileMouth);
    this.frownMouth = new THREE.Mesh(mouthArc, this.frownMouthMat);
    this.frownMouth.position.set(0, -0.07, HEAD_R * 0.94);
    this.frownMouth.scale.set(0.7, 0.5, 1);
    this.head.add(this.frownMouth);

    // ---- ほっぺ ----
    const blushMat = new THREE.MeshBasicMaterial({ color: COLORS.blush, transparent: true, opacity: 0.55 });
    this.materials.push(blushMat);
    for (const x of [0.075, -0.075]) {
      const blush = new THREE.Mesh(sphere, blushMat);
      blush.scale.set(0.02, 0.011, 0.004);
      blush.position.set(x, -0.035, HEAD_R * 0.86);
      blush.rotation.y = x > 0 ? 0.55 : -0.55;
      this.head.add(blush);
    }

    this.applyPose({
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
    });
  }

  getHeadPosition(target: THREE.Vector3): THREE.Vector3 {
    this.object.updateMatrixWorld(true);
    return this.head.getWorldPosition(target);
  }

  applyPose(p: AvatarPose): void {
    // 回転の順番は「左右 → 上下 → 傾き」
    this.neck.rotation.set(p.pitch, p.yaw, -p.roll, 'YXZ');

    const e = p.expressions;
    const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

    // ---- 目：まばたき・笑い目・驚き・視線 ----
    // 笑顔が強いときは、丸い目を「＾」の目に切り替える
    const smileEyes = e.happy > 0.55;
    const eyeSize = 1 + 0.18 * e.surprised;
    const open = (blink: number): number => Math.max(0.08, 1 - blink) * eyeSize;
    this.eyeL.visible = !smileEyes;
    this.eyeR.visible = !smileEyes;
    this.smileEyeL.visible = smileEyes;
    this.smileEyeR.visible = smileEyes;
    this.eyeL.scale.set(eyeSize, open(p.blinkLeft), 1);
    this.eyeR.scale.set(eyeSize, open(p.blinkRight), 1);
    // 黒目を視線の方向へ少し動かす（+X がアバターの左、pitch + は下）
    const gx = (p.lookYaw / GAZE_RANGE.yaw) * 0.012;
    const gy = -(p.lookPitch / GAZE_RANGE.pitch) * 0.009;
    this.irisL.position.set(gx, gy, 0);
    this.irisR.position.set(gx, gy, 0);

    // ---- 眉：怒り＝内側が下がる、悲しみ＝内側が上がる、驚き＝全体が上がる ----
    const tilt = (e.angry - e.sad) * 0.4;
    this.browL.rotation.z = tilt; // 左眉（画面右側）は、内側＝画面の左端
    this.browR.rotation.z = -tilt;
    const browY = BROW_Y + 0.01 * e.surprised - 0.004 * e.angry + 0.003 * e.sad;
    this.browL.position.y = browY;
    this.browR.position.y = browY;
    this.browL.position.z = browZ(this.browL.position.x, browY);
    this.browR.position.z = browZ(this.browR.position.x, browY);

    // ---- 口：開き＋あいうえおの形 ----
    const m = clamp01(p.mouthOpen);
    const wideShape = clamp01(e.ih + e.ee);
    const roundShape = clamp01(e.ou + e.oh);
    const width = 0.022 + 0.012 * wideShape - 0.009 * roundShape + 0.006 * e.happy;
    const height = 0.005 + 0.024 * m * (1 - 0.4 * wideShape) + 0.01 * e.ou;
    this.mouth.scale.set(Math.max(0.008, width), height, 0.008);
    // 口を閉じて笑っているとき「‿」、悲しいとき「⌒」を重ねる
    this.smileMouthMat.opacity = clamp01(e.happy * 1.5) * (1 - m);
    this.frownMouthMat.opacity = clamp01(e.sad * 1.5) * (1 - m);
    this.mouth.visible = this.smileMouthMat.opacity < 0.5 && this.frownMouthMat.opacity < 0.5 ? true : m > 0.15;

    // 呼吸：体を少しだけ上下に伸び縮みさせ、頭も合わせて上下させる
    this.body.scale.y = 1 + 0.012 * p.breath;
    this.neck.position.y = NECK_Y + 0.004 * p.breath;
  }

  update(): void {
    // 標準アバターには揺れものが無いので、何もしない
  }

  dispose(): void {
    this.object.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}
