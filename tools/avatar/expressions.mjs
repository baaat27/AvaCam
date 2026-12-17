// VRM の表情（パーフェクトシンク 52 種類＋標準の表情）を、glTF のシェイプキーから組み立てます。
// make-vrm.mjs（アニメ調モデル）と make-vrm-mpfb.mjs（リアル寄りモデル）の両方で使います。

export const ARKIT = [
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
  'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight',
  'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft',
  'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight',
  'eyeWideLeft', 'eyeWideRight', 'jawForward', 'jawLeft', 'jawOpen', 'jawRight', 'mouthClose',
  'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight', 'mouthFunnel',
  'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft', 'mouthPressRight',
  'mouthPucker', 'mouthRight', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower',
  'mouthShrugUpper', 'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight',
  'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut',
];

/**
 * @param json glTF の JSON
 * @param mouthScale 口の標準表情（あいうえお）で口を開く量の倍率（モデルによって開き方が違うため）
 * @returns {{ preset, custom, found: number }}
 */
export function buildExpressions(json, { mouthScale = 1 } = {}) {
  // シェイプキーの一覧：名前 → [{node, index}]
  const targets = new Map();
  json.nodes.forEach((node, nodeIdx) => {
    if (node.mesh === undefined) return;
    (json.meshes[node.mesh].extras?.targetNames ?? []).forEach((name, index) => {
      if (!targets.has(name)) targets.set(name, []);
      targets.get(name).push({ node: nodeIdx, index });
    });
  });

  /** {シェイプキー名: 重み} から VRM の表情を作る */
  function expression(weights) {
    const morphTargetBinds = [];
    for (const [name, weight] of Object.entries(weights)) {
      const list = targets.get(name);
      if (!list) throw new Error(`シェイプキーが見つかりません: ${name}`);
      for (const t of list) morphTargetBinds.push({ ...t, weight: Math.min(1, Math.max(0, weight)) });
    }
    return { isBinary: false, morphTargetBinds, overrideBlink: 'none', overrideLookAt: 'none', overrideMouth: 'none' };
  }

  const both = (base, w) => ({ [`${base}Left`]: w, [`${base}Right`]: w });
  const m = (w) => w * mouthScale;

  const custom = {};
  for (const name of ARKIT) if (targets.has(name)) custom[name] = expression({ [name]: 1 });

  const preset = {
    happy: expression({ ...both('mouthSmile', 1), ...both('eyeSquint', 0.55), ...both('cheekSquint', 0.6) }),
    angry: expression({ ...both('browDown', 1), ...both('mouthFrown', 0.5), ...both('eyeSquint', 0.25) }),
    sad: expression({ browInnerUp: 1, ...both('mouthFrown', 0.7), ...both('eyeSquint', 0.1) }),
    relaxed: expression({ ...both('mouthSmile', 0.4), ...both('eyeSquint', 0.45), ...both('cheekSquint', 0.3) }),
    surprised: expression({ ...both('browOuterUp', 1), browInnerUp: 0.8, ...both('eyeWide', 1), jawOpen: m(0.35), mouthFunnel: 0.3 }),
    aa: expression({ jawOpen: m(0.9) }),
    // 「い・え」は唇を横に引くだけでなく、上下の唇も少し開いて歯を見せる
    ih: expression({ ...both('mouthStretch', 0.8), ...both('mouthSmile', 0.35), ...both('mouthUpperUp', 0.5), ...both('mouthLowerDown', 0.5), jawOpen: m(0.08) }),
    ou: expression({ mouthPucker: 1, jawOpen: m(0.1) }),
    ee: expression({ ...both('mouthStretch', 0.55), ...both('mouthUpperUp', 0.35), ...both('mouthLowerDown', 0.35), jawOpen: m(0.4) }),
    oh: expression({ mouthFunnel: 0.85, jawOpen: m(0.4) }),
    blink: expression(both('eyeBlink', 1)),
    blinkLeft: expression({ eyeBlinkLeft: 1 }),
    blinkRight: expression({ eyeBlinkRight: 1 }),
    // 視線：アバターから見て左を見る＝左目は外側、右目は内側へ
    lookLeft: expression({ eyeLookOutLeft: 1, eyeLookInRight: 1 }),
    lookRight: expression({ eyeLookInLeft: 1, eyeLookOutRight: 1 }),
    lookUp: expression(both('eyeLookUp', 1)),
    lookDown: expression(both('eyeLookDown', 1)),
    neutral: expression({}),
  };

  return { preset, custom, found: ARKIT.filter((n) => targets.has(n)).length };
}
