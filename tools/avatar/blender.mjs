// Blender の場所を探す小さな道具。build.mjs と mpfb/build.mjs から使います。
// 環境変数 BLENDER → よくあるインストール先 → PATH の順に探します。

import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function findBlender() {
  const candidates = [
    process.env.BLENDER,
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe',
    'C:\\Program Files\\Steam\\steamapps\\common\\Blender\\blender.exe',
  ].filter(Boolean);
  const pf = 'C:\\Program Files\\Blender Foundation';
  if (existsSync(pf)) {
    for (const v of ['5.3', '5.2', '5.1', '5.0', '4.5', '4.4', '4.3', '4.2']) {
      candidates.push(join(pf, `Blender ${v}`, 'blender.exe'));
    }
  }
  for (const c of candidates) if (existsSync(c)) return c;
  return 'blender'; // PATH にあれば使う
}
