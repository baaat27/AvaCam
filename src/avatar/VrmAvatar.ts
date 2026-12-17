// VRM ファイルを読み込み、アバターとして表示・操作します（VRM 0.x / 1.0 の両方に対応）。
// ファイルはこの PC の中で読み込むだけで、どこにも送信・保存しません。

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MToonMaterial, VRMLoaderPlugin, VRMUtils, type VRM, type VRMMeta } from '@pixiv/three-vrm';
import type { ArmPose, Avatar, AvatarInfo, AvatarLighting, AvatarPose } from './Avatar';
import { ARKIT_BLENDSHAPES } from './arkit';

/** これより大きいファイルは、メモリ不足を避けるため読み込まない */
const MAX_FILE_BYTES = 300 * 1024 * 1024;

/** 首と頭で回転を分け合う割合（首 40% ＋ 頭 60%） */
const NECK_SHARE = 0.4;
/** 首の動きに上半身がついてくる割合 */
const SPINE_FOLLOW = 0.15;
/** この数以上 ARKit と同じ名前の表情があれば、パーフェクトシンク対応とみなす */
const PERFECT_SYNC_MIN = 20;
const RAD2DEG = 180 / Math.PI;
/** 頭の骨の位置から、頭の中心までのおおよその距離（構図合わせに使う） */
const HEAD_CENTER_OFFSET = new THREE.Vector3(0, 0.09, 0);
/** 腕の計算で毎フレーム使う作業用の値（毎回作らないように使い回す） */
const TMP = {
  restDir: new THREE.Vector3(),
  restBend: new THREE.Vector3(),
  restThird: new THREE.Vector3(),
  up: new THREE.Vector3(),
  lo: new THREE.Vector3(),
  bend: new THREE.Vector3(),
  third: new THREE.Vector3(),
  loLocal: new THREE.Vector3(),
  mRest: new THREE.Matrix4(),
  mTarget: new THREE.Matrix4(),
  qMin: new THREE.Quaternion(),
  qBend: new THREE.Quaternion(),
  q: new THREE.Quaternion(),
  qInv: new THREE.Quaternion(),
  qLower: new THREE.Quaternion(),
  handDir: new THREE.Vector3(),
  handPalm: new THREE.Vector3(),
  handThird: new THREE.Vector3(),
  restPalm: new THREE.Vector3(),
  qHand: new THREE.Quaternion(),
  qArm: new THREE.Quaternion(),
  qTwist: new THREE.Quaternion(),
  qIdentity: new THREE.Quaternion(),
};

/** 手首を曲げられる最大の角度（ラジアン。これ以上は無理な曲がり方になるので抑える） */
const WRIST_MAX = 1.2;

const PERMISSION_TEXT: Record<string, string> = {
  // VRM 1.0
  onlyAuthor: '作者本人のみ使用可',
  onlySeparatelyLicensedPerson: '許可を得た人のみ使用可',
  everyone: '誰でも使用可',
  // VRM 0.x
  OnlyAuthor: '作者本人のみ使用可',
  ExplicitlyLicensedPerson: '許可を得た人のみ使用可',
  Everyone: '誰でも使用可',
};

function describeMeta(meta: VRMMeta | null | undefined, fileName: string): AvatarInfo {
  if (!meta) return { name: fileName, author: '不明', license: '不明（ファイルに情報がありません）' };
  if (meta.metaVersion === '1') {
    const permission = meta.avatarPermission ? PERMISSION_TEXT[meta.avatarPermission] ?? meta.avatarPermission : '不明';
    return {
      name: meta.name || fileName,
      author: meta.authors?.join(', ') || '不明',
      license: meta.licenseUrl ? `${permission}（${meta.licenseUrl}）` : permission,
    };
  }
  const permission = meta.allowedUserName ? PERMISSION_TEXT[meta.allowedUserName] ?? meta.allowedUserName : '不明';
  return {
    name: meta.title || fileName,
    author: meta.author || '不明',
    license: meta.licenseName ? `${permission}（${meta.licenseName}）` : permission,
  };
}

export class VrmAvatar implements Avatar {
  readonly object: THREE.Object3D;
  readonly info: AvatarInfo;

  /**
   * 照明。アニメ調（MToon）のモデルは標準の明るさだと白く飛びやすいので少し暗めにする。
   * リアル寄り（通常の材質）のモデルは、まわりの映り込みを使って立体感を出す。
   */
  readonly lighting: AvatarLighting;
  /** このモデルが持っている標準の表情 */
  private readonly has: Record<string, boolean> = {};
  /** パーフェクトシンク：ARKit の名前 → モデル側の表情の名前（大文字・小文字の違いを吸収） */
  private readonly perfectSync = new Map<string, string>();
  /** パーフェクトシンクで目の向きも動かせるか（その場合、視線の骨は動かさない） */
  private perfectSyncEyes = false;

  private constructor(private readonly vrm: VRM, fileName: string) {
    this.object = vrm.scene;
    const meta = describeMeta(vrm.meta, fileName);
    this.inspectExpressions();
    this.info = { ...meta, features: this.describeFeatures() };
    this.lighting = VrmAvatar.usesToonMaterials(vrm) ? { key: 0.75, ambient: 0.25 } : { key: 0.9, ambient: 0.05, environment: 0.55 };
    this.relaxArms();
    this.vrm.update(0);
  }

  /** アニメ調の材質（MToon）を使っているか */
  private static usesToonMaterials(vrm: VRM): boolean {
    let toon = false;
    vrm.scene.traverse((o) => {
      const mats = (o as THREE.Mesh).material;
      if (!mats) return;
      for (const m of Array.isArray(mats) ? mats : [mats]) if (m instanceof MToonMaterial) toon = true;
    });
    return toon;
  }

  /** モデルがどの表情に対応しているか調べる */
  private inspectExpressions(): void {
    const em = this.vrm.expressionManager;
    if (!em) return;
    for (const name of ['blinkLeft', 'blinkRight', 'aa', 'ih', 'ou', 'ee', 'oh', 'happy', 'angry', 'sad', 'surprised']) {
      this.has[name] = em.getExpression(name) !== null;
    }
    // パーフェクトシンク：ARKit と同じ名前の表情を探す
    const byLower = new Map<string, string>();
    for (const e of em.expressions) byLower.set(e.expressionName.toLowerCase(), e.expressionName);
    for (const arkit of ARKIT_BLENDSHAPES) {
      const found = byLower.get(arkit.toLowerCase());
      if (found) this.perfectSync.set(arkit, found);
    }
    // 少ししか無い場合は、偶然の一致とみなして使わない
    if (this.perfectSync.size < PERFECT_SYNC_MIN) this.perfectSync.clear();
    this.perfectSyncEyes = this.perfectSync.has('eyeLookInLeft') && this.perfectSync.has('eyeLookOutLeft');
  }

  private describeFeatures(): string {
    const count = (names: string[]): number => names.filter((n) => this.has[n]).length;
    const mouth = count(['aa', 'ih', 'ou', 'ee', 'oh']);
    const emotion = count(['happy', 'angry', 'sad', 'surprised']);
    const gaze = this.vrm.lookAt ? 'あり' : 'なし';
    const ps = this.perfectSync.size > 0 ? `対応（52 中 ${this.perfectSync.size}）` : '非対応';
    return `口の形 ${mouth}/5・感情 ${emotion}/4・視線 ${gaze}・パーフェクトシンク ${ps}`;
  }

  /** 利用者が選んだ VRM ファイルを読み込みます。 */
  static async fromFile(file: File): Promise<VrmAvatar> {
    if (!/\.vrm$/i.test(file.name)) {
      throw new Error('VRM ファイル（拡張子 .vrm）を選んでください。');
    }
    if (file.size > MAX_FILE_BYTES) {
      throw new Error('ファイルが大きすぎます（300MB まで）。');
    }

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    // ファイルを PC 内の一時的な URL（blob:）にして読み込む。読み終わったらすぐ破棄する。
    const url = URL.createObjectURL(file);
    let gltf;
    try {
      gltf = await loader.loadAsync(url);
    } catch (err) {
      throw new Error(`VRM を読み込めませんでした。ファイルが壊れていないか確認してください（${err instanceof Error ? err.message : String(err)}）。`);
    } finally {
      URL.revokeObjectURL(url);
    }

    const vrm = gltf.userData.vrm as VRM | undefined;
    if (!vrm) {
      VRMUtils.deepDispose(gltf.scene);
      throw new Error('このファイルは VRM として読み込めませんでした（通常の glTF/GLB の可能性があります）。');
    }

    // 表示を軽くするための整理と、VRM 0.x の向きの補正
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
    VRMUtils.rotateVRM0(vrm);
    // 揺れものなどでカメラの外に出たと誤判定され、部分的に消えるのを防ぐ
    vrm.scene.traverse((o) => {
      o.frustumCulled = false;
    });

    return new VrmAvatar(vrm, file.name);
  }

  /** T ポーズのままだと腕が画面に入るので、腕を下ろしておく */
  private relaxArms(): void {
    const h = this.vrm.humanoid;
    const l = h.getNormalizedBoneNode('leftUpperArm');
    const r = h.getNormalizedBoneNode('rightUpperArm');
    if (l) l.rotation.z = -1.2;
    if (r) r.rotation.z = 1.2;
    const ll = h.getNormalizedBoneNode('leftLowerArm');
    const rl = h.getNormalizedBoneNode('rightLowerArm');
    if (ll) ll.rotation.z = -0.15;
    if (rl) rl.rotation.z = 0.15;
    // 待機の姿勢として覚えておく（腕の動きはここから切り替える）
    this.armRest.set('leftUpper', (l?.quaternion ?? new THREE.Quaternion()).clone());
    this.armRest.set('rightUpper', (r?.quaternion ?? new THREE.Quaternion()).clone());
    this.armRest.set('leftLower', (ll?.quaternion ?? new THREE.Quaternion()).clone());
    this.armRest.set('rightLower', (rl?.quaternion ?? new THREE.Quaternion()).clone());
  }

  getHeadPosition(target: THREE.Vector3): THREE.Vector3 {
    this.vrm.scene.updateMatrixWorld(true);
    const head = this.vrm.humanoid.getNormalizedBoneNode('head');
    // VRM の頭の骨は「首の付け根（頭の下端）」にあるので、頭の中心あたりまで少し上げる
    if (head) return head.getWorldPosition(target).add(HEAD_CENTER_OFFSET);
    return target.set(0, 1.4, 0).add(HEAD_CENTER_OFFSET);
  }

  /** 腕を下ろした待機の姿勢（関節ごとの回転） */
  private readonly armRest = new Map<string, THREE.Quaternion>();

  /**
   * 腕を、体を基準にした向き（ArmPose）に合わせて回します。
   * 正規化した骨は「T ポーズで回転なし」なので、T ポーズの向き（左腕は +x、右腕は −x）から目標の向きへ回せばよい。
   * ひじは一方向にしか曲がらないので、上腕のねじれも「ひじの曲がる向き」が合うように決める。
   */
  private applyArm(side: 'left' | 'right', arm: ArmPose | undefined): void {
    const h = this.vrm.humanoid;
    const upperNode = h.getNormalizedBoneNode(side === 'left' ? 'leftUpperArm' : 'rightUpperArm');
    const lowerNode = h.getNormalizedBoneNode(side === 'left' ? 'leftLowerArm' : 'rightLowerArm');
    const handNode = h.getNormalizedBoneNode(side === 'left' ? 'leftHand' : 'rightHand');
    if (!upperNode || !lowerNode) return;
    handNode?.quaternion.identity();
    const restUpper = this.armRest.get(`${side}Upper`)!;
    const restLower = this.armRest.get(`${side}Lower`)!;
    const w = arm?.weight ?? 0;
    if (!arm || w <= 0.001) {
      upperNode.quaternion.copy(restUpper);
      lowerNode.quaternion.copy(restLower);
      return;
    }

    const s = side === 'left' ? 1 : -1;
    const restDir = TMP.restDir.set(s, 0, 0);
    // T ポーズでひじを曲げると前腕は前（+z）へ向く。そのときの「曲げの軸」
    const restBend = TMP.restBend.set(0, -s, 0);

    // 上腕の向き。真下に近いときは体に埋まらないよう、少し外へ開く
    const up = TMP.up.set(arm.upper[0], arm.upper[1], arm.upper[2]).normalize();
    const minOut = 0.36 * Math.min(1, Math.max(0, (-up.y - 0.5) / 0.4));
    if (up.x * s < minOut) up.setX(s * minOut);
    if (up.z < -0.6) up.setZ(-0.6); // 背中側へ回しすぎない
    up.normalize();
    const lo = TMP.lo.set(arm.lower[0], arm.lower[1], arm.lower[2]).normalize();

    // ねじれなしで向きだけ合わせた回転
    const qMin = TMP.qMin.setFromUnitVectors(restDir, up);
    // ひじの曲がる向きまで合わせた回転（ひじが曲がっているほど、こちらを使う）
    const bendAxis = TMP.bend.crossVectors(up, lo);
    const bendAmount = bendAxis.length(); // 曲がっている角度の sin
    const q = TMP.q.copy(qMin);
    if (bendAmount > 0.05) {
      bendAxis.normalize();
      TMP.restThird.crossVectors(restDir, restBend);
      TMP.third.crossVectors(up, bendAxis);
      TMP.mRest.makeBasis(restDir, restBend, TMP.restThird);
      TMP.mTarget.makeBasis(up, bendAxis, TMP.third);
      TMP.mTarget.multiply(TMP.mRest.transpose());
      TMP.qBend.setFromRotationMatrix(TMP.mTarget);
      const t = Math.min(1, Math.max(0, (bendAmount - 0.1) / 0.3));
      q.slerp(TMP.qBend, t);
    }
    // 前腕：上腕から見た向きに直して回す
    const loLocal = TMP.loLocal.copy(lo).applyQuaternion(TMP.qInv.copy(q).invert());
    const qLower = TMP.qLower.setFromUnitVectors(restDir, loLocal);

    // ---- 手首：手の向き（指の付け根の向きと手のひらの向き）に合わせる ----
    let qHandLocal: THREE.Quaternion | null = null;
    if (handNode && arm.handWeight > 0.001) {
      const hd = TMP.handDir.set(arm.handDir[0], arm.handDir[1], arm.handDir[2]).normalize();
      const palm = TMP.handPalm.set(arm.handPalm[0], arm.handPalm[1], arm.handPalm[2]);
      palm.addScaledVector(hd, -palm.dot(hd)); // 指の向きと直角にする
      if (palm.lengthSq() > 1e-6) {
        palm.normalize();
        // T ポーズの手：指は腕の向き、手のひらは下（−y）
        const restPalm = TMP.restPalm.set(0, -1, 0);
        TMP.restThird.crossVectors(restDir, restPalm);
        TMP.handThird.crossVectors(hd, palm);
        TMP.mRest.makeBasis(restDir, restPalm, TMP.restThird);
        TMP.mTarget.makeBasis(hd, palm, TMP.handThird);
        TMP.mTarget.multiply(TMP.mRest.transpose());
        const qHandBody = TMP.qHand.setFromRotationMatrix(TMP.mTarget);
        // 前腕から見た手の回転
        const qArm = TMP.qArm.copy(q).multiply(qLower);
        qHandLocal = qArm.invert().multiply(qHandBody);
        // 手首のひねり（腕の軸まわりの回転）は、実際の腕と同じく半分を前腕にもたせる（手首だけがねじれないように）
        const twist = TMP.qTwist.set(qHandLocal.x, 0, 0, qHandLocal.w);
        if (twist.lengthSq() > 1e-8) {
          twist.normalize();
          const half = TMP.qIdentity.identity().slerp(twist, 0.5);
          qLower.multiply(half);
          qHandLocal.premultiply(half.invert());
        }
        // 手首の曲がりすぎを抑える
        const angle = 2 * Math.acos(Math.min(1, Math.abs(qHandLocal.w)));
        if (angle > WRIST_MAX) qHandLocal.copy(TMP.qIdentity.identity().slerp(qHandLocal, WRIST_MAX / angle));
      }
    }

    upperNode.quaternion.copy(restUpper).slerp(q, w);
    lowerNode.quaternion.copy(restLower).slerp(qLower, w);
    if (handNode && qHandLocal) handNode.quaternion.slerp(qHandLocal, w * arm.handWeight);
  }

  applyPose(p: AvatarPose): void {
    const h = this.vrm.humanoid;
    this.applyArm('left', p.arms?.left);
    this.applyArm('right', p.arms?.right);
    const spine = h.getNormalizedBoneNode('spine');
    const neck = h.getNormalizedBoneNode('neck');
    const head = h.getNormalizedBoneNode('head');

    // 上半身：検出した体のひねり・傾き（腕を動かすとき）に、首の動きが少しだけついてくる
    const torso = p.arms?.torso;
    const tw = spine && torso ? torso.weight : 0;
    const torsoYaw = (torso?.yaw ?? 0) * tw;
    const torsoRoll = (torso?.roll ?? 0) * tw;
    const spineShare = spine ? SPINE_FOLLOW : 0;
    const spineYaw = torsoYaw + (p.yaw - torsoYaw) * spineShare;
    const spineRoll = torsoRoll + (p.roll - torsoRoll) * spineShare * 0.5;
    spine?.rotation.set(0, spineYaw, -spineRoll, 'YXZ');
    // 残りを首と頭で分け合い、自然に見せる（頭の向きは、体を回した分を差し引いて合わせる）
    const yaw = p.yaw - spineYaw;
    const roll = p.roll - spineRoll;
    const neckShare = neck ? NECK_SHARE : 0;
    neck?.rotation.set(p.pitch * neckShare, yaw * neckShare, -roll * neckShare, 'YXZ');
    const hs = 1 - neckShare;
    head?.rotation.set(p.pitch * hs, yaw * hs, -roll * hs, 'YXZ');

    // 呼吸：胸を少しだけ前後に動かす
    const chest = h.getNormalizedBoneNode('upperChest') ?? h.getNormalizedBoneNode('chest');
    if (chest) chest.rotation.x = -0.015 * p.breath;

    const em = this.vrm.expressionManager;
    const usePerfectSync = this.perfectSync.size > 0 && p.raw !== null;

    if (em) {
      if (usePerfectSync) {
        // ---- パーフェクトシンク：52 種類の値をそのまま反映 ----
        for (const [arkit, exprName] of this.perfectSync) em.setValue(exprName, p.raw![arkit] ?? 0);
        // 標準の表情は使わない（二重にかからないように 0 にする）
        for (const name of ['blinkLeft', 'blinkRight', 'aa', 'ih', 'ou', 'ee', 'oh', 'happy', 'angry', 'sad', 'surprised']) {
          if (this.has[name]) em.setValue(name, 0);
        }
      } else {
        // パーフェクトシンクの表情は戻しておく
        for (const exprName of this.perfectSync.values()) em.setValue(exprName, 0);

        const e = p.expressions;
        em.setValue('blinkLeft', p.blinkLeft);
        em.setValue('blinkRight', p.blinkRight);
        // 口の形：「い・う・え・お」が無いモデルは、口の開きを「あ」だけで表す
        const hasShapes = this.has.ih || this.has.ou || this.has.ee || this.has.oh;
        if (hasShapes) {
          em.setValue('aa', e.aa);
          em.setValue('ih', e.ih);
          em.setValue('ou', e.ou);
          em.setValue('ee', e.ee);
          em.setValue('oh', e.oh);
        } else {
          em.setValue('aa', p.mouthOpen);
        }
        em.setValue('happy', e.happy);
        em.setValue('angry', e.angry);
        em.setValue('sad', e.sad);
        em.setValue('surprised', e.surprised);
      }
    }

    // ---- 視線（目の向き）。パーフェクトシンクで目を動かせるモデルでは使わない ----
    const lookAt = this.vrm.lookAt;
    if (lookAt) {
      const useBones = !(usePerfectSync && this.perfectSyncEyes);
      // VRM の約束：yaw + はモデルから見て左、pitch + は下（このアプリと同じ）。単位は度。
      lookAt.yaw = useBones ? p.lookYaw * RAD2DEG : 0;
      lookAt.pitch = useBones ? p.lookPitch * RAD2DEG : 0;
    }
  }

  update(dt: number): void {
    // 正規化した骨の姿勢・表情・揺れもの（髪や服）をモデルに反映する
    this.vrm.update(dt);
  }

  dispose(): void {
    this.vrm.scene.removeFromParent();
    VRMUtils.deepDispose(this.vrm.scene);
  }
}
