// MediaPipe の実行ファイル（wasm）を node_modules から public/ へコピーします。
// アプリは外部のサーバー（CDN）を使わず、このコピーだけを読み込みます。
// npm install のあとに自動で実行されます（package.json の postinstall）。

import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const dest = join(root, 'public', 'mediapipe', 'wasm');

if (!existsSync(src)) {
  // 初回インストールの途中など、まだライブラリが無いときは何もしない
  console.warn('[copy-mediapipe] @mediapipe/tasks-vision が見つからないため、コピーをスキップしました。');
  process.exit(0);
}

mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
// Apache License 2.0 の条件に従い、ライセンス文と NOTICE も一緒に置く
for (const f of ['LICENSE', 'NOTICE']) {
  const from = join(root, 'node_modules', '@mediapipe', 'tasks-vision', f);
  if (existsSync(from)) cpSync(from, join(dest, f));
}
console.log('[copy-mediapipe] MediaPipe の wasm（LICENSE・NOTICE を含む）を public/mediapipe/wasm にコピーしました。');

for (const name of ['face_landmarker.task', 'pose_landmarker_full.task', 'pose_landmarker_lite.task']) {
  if (!existsSync(join(root, 'public', 'mediapipe', name))) {
    console.warn(`[copy-mediapipe] 注意: public/mediapipe/${name} がありません。README の手順を確認してください。`);
  }
}
