// Blender が書き出した glTF（.glb）に VRM 1.0 の設定を追加して、.vrm ファイルにします。
//
//   node tools/avatar/make-vrm.mjs 入力.glb 出力.vrm
//
// 追加するもの:
//   - ヒューマノイドの骨の対応（骨の名前は VRM の名前と同じにしてある）
//   - 表情：ARKit と同じ名前の 52 種類（パーフェクトシンク）と、VRM 標準の表情（まばたき・あいうえお・喜怒哀楽・視線）
//   - 視線：表情で黒目を動かす方式
//   - 材質：アニメ調の陰影（MToon）と輪郭線
//   - 作者・利用条件（meta）
// ファイルはこの PC の中で読み書きするだけで、どこにも送りません。

import { readGlb, writeGlb } from './glb.mjs';
import { buildExpressions } from './expressions.mjs';

const [, , input, output] = process.argv;
if (!input || !output) {
  console.error('使い方: node tools/avatar/make-vrm.mjs 入力.glb 出力.vrm');
  process.exit(1);
}

// ---- GLB を読む ----
const { json, bin } = readGlb(input);

const nodeIndex = new Map(json.nodes.map((n, i) => [n.name, i]));

// ---- ヒューマノイド ----
const HUMAN_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
];
const humanBones = {};
for (const name of HUMAN_BONES) {
  const i = nodeIndex.get(name);
  if (i === undefined) throw new Error(`骨が見つかりません: ${name}`);
  humanBones[name] = { node: i };
}

// ---- 表情（パーフェクトシンク 52 種類と標準の表情） ----
const { preset, custom, found } = buildExpressions(json);

// ---- 視線（表情で黒目を動かす） ----
const head = json.nodes[nodeIndex.get('head')];
const lookAt = {
  offsetFromHeadBone: [0, 0.078, 0.1],
  type: 'expression',
  rangeMapHorizontalInner: { inputMaxValue: 25, outputScale: 1 },
  rangeMapHorizontalOuter: { inputMaxValue: 25, outputScale: 1 },
  rangeMapVerticalDown: { inputMaxValue: 18, outputScale: 1 },
  rangeMapVerticalUp: { inputMaxValue: 18, outputScale: 1 },
};
void head;

// ---- 材質（MToon：アニメ調の陰影） ----
const SHADE = {
  Skin: '#e9ad9a',
  Hair: '#1f2340',
  Hoodie: '#4f6c9e',
  HoodieDark: '#3e5679',
  String: '#d9d4c8',
  Pants: '#26283a',
  Shoes: '#18181e',
  EyeWhite: '#e4e6f0',
  Iris: '#8a4c14',
  Pupil: '#2a1409',
  Highlight: '#ffffff',
  Lash: '#2c2335',
  Brow: '#2a2440',
  Mouth: '#6e2433',
  Tongue: '#cf6b76',
  Teeth: '#e8e8ee',
  Blush: '#f1a3ab',
  Nose: '#dc9c8d',
};
const OUTLINED = new Set(['Skin', 'Hair', 'Hoodie', 'HoodieDark', 'Pants', 'Shoes']);

const lin = (hex) => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
};

for (const mat of json.materials ?? []) {
  const shade = SHADE[mat.name] ?? '#888888';
  const outlined = OUTLINED.has(mat.name);
  // 髪は内側（切り抜いた部分）が見えても穴にならないよう両面にする
  if (mat.name === 'Hair') mat.doubleSided = true;
  mat.extensions = {
    ...(mat.extensions ?? {}),
    VRMC_materials_mtoon: {
      specVersion: '1.0',
      transparentWithZWrite: false,
      renderQueueOffsetNumber: 0,
      shadeColorFactor: lin(shade),
      shadingShiftFactor: -0.05,
      shadingToonyFactor: 0.92,
      giEqualizationFactor: 0.9,
      matcapFactor: [0, 0, 0],
      parametricRimColorFactor: [0, 0, 0],
      parametricRimFresnelPowerFactor: 5,
      parametricRimLiftFactor: 0,
      rimLightingMixFactor: 1,
      outlineWidthMode: outlined ? 'worldCoordinates' : 'none',
      outlineWidthFactor: outlined ? 0.0012 : 0,
      outlineColorFactor: lin('#2a2235'),
      outlineLightingMixFactor: 1,
      uvAnimationScrollXSpeedFactor: 0,
      uvAnimationScrollYSpeedFactor: 0,
      uvAnimationRotationSpeedFactor: 0,
    },
  };
}

// ---- 作者・利用条件 ----
const meta = {
  name: 'AvaCam オリジナル',
  version: '1.0',
  authors: ['AvaCam'],
  licenseUrl: 'https://vrm.dev/licenses/1.0/',
  avatarPermission: 'everyone',
  allowExcessivelyViolentUsage: false,
  allowExcessivelySexualUsage: false,
  commercialUsage: 'personalProfit',
  allowPoliticalOrReligiousUsage: false,
  allowAntisocialOrHateUsage: false,
  creditNotation: 'unnecessary',
  allowRedistribution: false,
  modification: 'allowModification',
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
};
const used = new Set(json.extensionsUsed ?? []);
used.add('VRMC_vrm');
used.add('VRMC_materials_mtoon');
json.extensionsUsed = [...used];
json.asset = { ...json.asset, generator: 'AvaCam avatar builder (Blender + make-vrm.mjs)' };

// ---- GLB として書き出す ----
const total = writeGlb(output, json, bin);

console.log(`VRM を書き出しました: ${output}（${(total / 1024 / 1024).toFixed(2)} MB、パーフェクトシンク ${found}/52）`);
