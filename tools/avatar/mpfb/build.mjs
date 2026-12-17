// リアル寄りのアバター（VRM）を作ります。 npm run avatar:real で実行します。
//   服の種類を選ぶとき: npm run avatar:real -- winter（いくつでも並べられる。all ですべて）
//   suit（スーツ）→ models/avacam-real.vrm、それ以外 → models/avacam-real-<種類>.vrm
//   1. Blender を画面なしで起動し、MPFB を使う build_mpfb.py で体・顔・髪・骨・表情を作って .glb に書き出す
//   2. make-vrm-mpfb.mjs で VRM の設定（骨の対応・表情・視線・揺れもの）を追加して models/avacam-real.vrm にする
// MPFB と MakeHuman の素材は tools/avatar/mpfb/blender-user に入れてあるものを使います
// （いつもの Blender の設定には触りません）。

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBlender } from '../blender.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const outDir = join(root, 'models');
const OUTFITS = ['suit', 'summer', 'winter', 'christmas', 'arctic', 'psycho'];
let outfits = process.argv.slice(2);
if (outfits.length === 0) outfits = ['suit'];
if (outfits.includes('all')) outfits = OUTFITS;
for (const o of outfits) {
  if (!OUTFITS.includes(o)) {
    console.error(`服の種類が分かりません: ${o}（${OUTFITS.join(', ')}, all のどれか）`);
    process.exit(1);
  }
}
const userResources = process.env.AVACAM_MPFB_DIR ?? join(here, 'blender-user');

if (!existsSync(join(userResources, 'extensions', 'user_default', 'mpfb'))) {
  console.error('MPFB が見つかりません（tools/avatar/mpfb/blender-user）。README の手順で入れてください。');
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const blender = findBlender();
console.log(`Blender: ${blender}`);
for (const outfit of outfits) {
  const name = outfit === 'suit' ? 'avacam-real' : `avacam-real-${outfit}`;
  console.log(`--- ${outfit} → models/${name}.vrm`);
  if (!build(outfit, name)) process.exit(1);
}

function build(outfit, name) {
  const glb = join(outDir, `.${name}.glb`);
  const sidecar = join(outDir, `.${name}.json`);
  const vrm = join(outDir, `${name}.vrm`);
  const r = spawnSync(
    blender,
    ['-b', '--factory-startup', '--python-exit-code', '1', '-P', join(here, 'build_mpfb.py'), '--', glb],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, BLENDER_USER_RESOURCES: userResources, AVACAM_OUTFIT: outfit },
    },
  );
  if (r.error || r.status !== 0) {
    console.error(r.stdout ?? '');
    console.error('Blender での作成に失敗しました。');
    return false;
  }
  for (const line of r.stdout.split('\n')) if (line.startsWith('AVACAM:') && !line.includes('vertex groups')) console.log(line);

  const m = spawnSync(process.execPath, [join(here, 'make-vrm-mpfb.mjs'), glb, vrm], { stdio: 'inherit' });
  rmSync(glb, { force: true });
  rmSync(sidecar, { force: true });
  return m.status === 0;
}
