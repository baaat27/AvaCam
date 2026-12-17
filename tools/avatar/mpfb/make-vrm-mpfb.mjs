// build_mpfb.py が書き出した .glb に VRM 1.0 の設定を追加して、.vrm にします。
//
//   node tools/avatar/mpfb/make-vrm-mpfb.mjs 入力.glb 出力.vrm
//
// 追加するもの:
//   - ヒューマノイドの骨の対応（MPFB の game_engine リグの名前 → VRM の名前）
//   - 揺れもの（髪の骨を揺らす設定と、頭・首の当たり判定）
//   - 材質：リアル寄りの見た目にするため、アニメ調（MToon）にはせず通常の材質のまま使う
//   - 表情：ARKit と同じ名前の 52 種類（パーフェクトシンク）と標準の表情、表情で目を動かす視線
//   - 作者・利用条件（meta）
// ファイルはこの PC の中で読み書きするだけで、どこにも送りません。

import { readFileSync, existsSync } from 'node:fs';
import { readGlb, writeGlb } from '../glb.mjs';
import { buildExpressions } from '../expressions.mjs';

const [, , input, output] = process.argv;
if (!input || !output) {
  console.error('使い方: node tools/avatar/mpfb/make-vrm-mpfb.mjs 入力.glb 出力.vrm');
  process.exit(1);
}

const { json, bin } = readGlb(input);
const nodeIndex = new Map(json.nodes.map((n, i) => [n.name, i]));
const node = (name) => {
  const i = nodeIndex.get(name);
  if (i === undefined) throw new Error(`骨が見つかりません: ${name}`);
  return i;
};

// ---- ヒューマノイド（VRM の「左」＝アバター自身の左＝ game_engine の _l） ----
const BONE_MAP = {
  hips: 'pelvis', spine: 'spine_01', chest: 'spine_02', upperChest: 'spine_03', neck: 'neck_01', head: 'head',
  leftShoulder: 'clavicle_l', leftUpperArm: 'upperarm_l', leftLowerArm: 'lowerarm_l', leftHand: 'hand_l',
  rightShoulder: 'clavicle_r', rightUpperArm: 'upperarm_r', rightLowerArm: 'lowerarm_r', rightHand: 'hand_r',
  leftUpperLeg: 'thigh_l', leftLowerLeg: 'calf_l', leftFoot: 'foot_l', leftToes: 'ball_l',
  rightUpperLeg: 'thigh_r', rightLowerLeg: 'calf_r', rightFoot: 'foot_r', rightToes: 'ball_r',
};
for (const side of ['l', 'r']) {
  const S = side === 'l' ? 'left' : 'right';
  Object.assign(BONE_MAP, {
    [`${S}ThumbMetacarpal`]: `thumb_01_${side}`, [`${S}ThumbProximal`]: `thumb_02_${side}`, [`${S}ThumbDistal`]: `thumb_03_${side}`,
  });
  for (const [vrm, mh] of [['Index', 'index'], ['Middle', 'middle'], ['Ring', 'ring'], ['Little', 'pinky']]) {
    Object.assign(BONE_MAP, {
      [`${S}${vrm}Proximal`]: `${mh}_01_${side}`, [`${S}${vrm}Intermediate`]: `${mh}_02_${side}`, [`${S}${vrm}Distal`]: `${mh}_03_${side}`,
    });
  }
}
const humanBones = {};
for (const [vrm, mh] of Object.entries(BONE_MAP)) humanBones[vrm] = { node: node(mh) };

// ---- 揺れもの（髪） ----
const chains = new Map(); // 束の名前 → 骨の名前の配列
for (const n of json.nodes) {
  const m = /^hair_(.+)_(\d+|end)$/.exec(n.name ?? '');
  if (!m) continue;
  if (!chains.has(m[1])) chains.set(m[1], []);
  chains.get(m[1]).push(n.name);
}
const order = (name) => (name.endsWith('_end') ? 99 : Number(name.split('_').pop()));
const colliders = [
  { node: node('collider_head'), shape: { sphere: { offset: [0, 0, 0], radius: 0.082 } } },
  { node: node('collider_neck'), shape: { sphere: { offset: [0, 0, 0], radius: 0.06 } } },
];
const colliderGroups = [{ name: 'head', colliders: [0, 1] }];
const springs = [...chains.entries()].map(([name, bones]) => ({
  name: `hair_${name}`,
  joints: bones.sort((a, b) => order(a) - order(b)).map((b, i) => ({
    node: node(b),
    hitRadius: 0.012,
    // 根元ほど硬く、毛先ほど柔らかく
    stiffness: [1.1, 0.7, 0.5, 0.5][i] ?? 0.5,
    gravityPower: 0.08,
    gravityDir: [0, -1, 0],
    dragForce: 0.25,
  })),
  colliderGroups: [0],
}));

// ---- 表情（パーフェクトシンク 52 種類と標準の表情） ----
// MakeHuman の口の開き（jawOpen）は大きめなので、「あいうえお」では少し控えめにする
const { preset, custom, found } = buildExpressions(json, { mouthScale: 0.75 });

// ---- 視線：表情で目を動かす。基準の位置は build_mpfb.py が両目の間として書き出したもの ----
const sidecar = input.replace(/\.glb$/i, '.json');
const side = existsSync(sidecar) ? JSON.parse(readFileSync(sidecar, 'utf8')) : {};
const lookAtOffset = side.lookAtOffset ?? [0, 0.05, 0.09];
const lookAt = {
  offsetFromHeadBone: lookAtOffset,
  type: 'expression',
  rangeMapHorizontalInner: { inputMaxValue: 25, outputScale: 1 },
  rangeMapHorizontalOuter: { inputMaxValue: 25, outputScale: 1 },
  rangeMapVerticalDown: { inputMaxValue: 18, outputScale: 1 },
  rangeMapVerticalUp: { inputMaxValue: 18, outputScale: 1 },
};

// ---- 材質：アルファ（透け）の扱いと両面表示 ----
for (const mat of json.materials ?? []) {
  if (mat.name === 'Hair') {
    mat.alphaMode = 'MASK';
    mat.alphaCutoff = 0.5;
    mat.doubleSided = true;
  } else if (mat.name === 'Brow' || mat.name === 'Lash') {
    mat.alphaMode = 'BLEND';
    mat.doubleSided = true;
  } else if (mat.name === 'Eye') {
    mat.alphaMode = 'MASK';
    mat.alphaCutoff = 0.3;
  } else {
    delete mat.alphaMode;
  }
}

const meta = {
  name: side.outfit && side.outfit !== 'suit' ? `AvaCam リアル（${side.outfitLabel}）` : 'AvaCam リアル（試作）',
  version: '0.1',
  authors: ['AvaCam'],
  licenseUrl: 'https://vrm.dev/licenses/1.0/',
  avatarPermission: 'onlyAuthor',
  allowExcessivelyViolentUsage: false,
  allowExcessivelySexualUsage: false,
  commercialUsage: 'personalNonProfit',
  allowPoliticalOrReligiousUsage: false,
  allowAntisocialOrHateUsage: false,
  creditNotation: 'unnecessary',
  allowRedistribution: false,
  modification: 'allowModification',
  otherLicenseUrl: 'https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html',
};

json.extensions = {
  ...(json.extensions ?? {}),
  VRMC_vrm: {
    specVersion: '1.0',
    meta,
    humanoid: { humanBones },
    expressions: { preset, custom },
    lookAt,
  },
  VRMC_springBone: { specVersion: '1.0', colliders, colliderGroups, springs },
};
const used = new Set(json.extensionsUsed ?? []);
used.add('VRMC_vrm');
used.add('VRMC_springBone');
json.extensionsUsed = [...used];
json.asset = { ...json.asset, generator: 'AvaCam avatar builder (MPFB + make-vrm-mpfb.mjs)' };

const total = writeGlb(output, json, bin);
console.log(`VRM を書き出しました: ${output}（${(total / 1024 / 1024).toFixed(2)} MB、揺れもの ${springs.length} 束、パーフェクトシンク ${found}/52）`);
