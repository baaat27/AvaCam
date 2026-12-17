// オリジナルアバター（VRM）を作ります。 npm run avatar で実行します。
//   1. Blender を画面なしで起動し、build_avatar.py で形・骨・表情を作って .glb に書き出す
//   2. make-vrm.mjs で VRM の設定を追加して models/avacam-original.vrm にする
// Blender の場所は、環境変数 BLENDER → よくあるインストール先 → PATH の順に探します。

import { mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBlender } from './blender.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const outDir = join(root, 'models');
const glb = join(outDir, '.avacam-original.glb');
const vrm = join(outDir, 'avacam-original.vrm');

mkdirSync(outDir, { recursive: true });
const blender = findBlender();
console.log(`Blender: ${blender}`);
const r = spawnSync(
  blender,
  ['-b', '--factory-startup', '--python-exit-code', '1', '-P', join(here, 'build_avatar.py'), '--', glb],
  { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' },
);
if (r.error || r.status !== 0) {
  console.error(r.stdout ?? '');
  console.error('Blender での作成に失敗しました。Blender がインストールされているか確認してください。');
  process.exit(1);
}
for (const line of r.stdout.split('\n')) if (line.startsWith('AVACAM:')) console.log(line);

const m = spawnSync(process.execPath, [join(here, 'make-vrm.mjs'), glb, vrm], { stdio: 'inherit' });
rmSync(glb, { force: true });
process.exit(m.status ?? 1);
