// リアル寄りの VRM を作るための MPFB と MakeHuman の素材を、tools/avatar/mpfb/blender-user に入れます。
//   npm run avatar:real:setup で実行します。
// 先に、次の 3 つの zip を tools/avatar/mpfb/downloads に保存しておいてください（README を参照）:
//   add-on-mpfb-v*.zip, makehuman_system_assets_cc0.zip, faceunits01.zip
// これらは GitHub には置いていません（MPFB は GPL、素材は容量が大きいため）。

import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const downloads = join(here, 'downloads');
const target = process.env.AVACAM_MPFB_DIR ?? join(here, 'blender-user');
const addonDir = join(target, 'extensions', 'user_default', 'mpfb');
const dataDir = join(target, 'extensions', '.user', 'user_default', 'mpfb', 'data');

const files = existsSync(downloads) ? readdirSync(downloads) : [];
const addon = files.filter((f) => /^add-on-mpfb-v.*\.zip$/i.test(f)).sort().pop();
const needed = [
  ['MPFB（add-on-mpfb-v….zip）', addon],
  ['MakeHuman の素材（makehuman_system_assets_cc0.zip）', files.find((f) => f === 'makehuman_system_assets_cc0.zip')],
  ['表情の素材（faceunits01.zip）', files.find((f) => f === 'faceunits01.zip')],
];
const missing = needed.filter(([, f]) => !f);
if (missing.length) {
  console.error('次のファイルが tools/avatar/mpfb/downloads にありません:');
  for (const [label] of missing) console.error(`  - ${label}`);
  console.error('README の「リアル寄りの VRM を作る準備」の手順でダウンロードしてください。');
  process.exit(1);
}

function unzip(zip, dest) {
  mkdirSync(dest, { recursive: true });
  // Windows 10 以降に入っている tar で zip を展開する
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = spawnSync(tar, ['-xf', join(downloads, zip), '-C', dest], { stdio: 'inherit' });
  if (r.error || r.status !== 0) {
    console.error(`${zip} を展開できませんでした。`);
    process.exit(1);
  }
  console.log(`展開しました: ${zip}`);
}

unzip(addon, addonDir);
unzip('makehuman_system_assets_cc0.zip', dataDir);
unzip('faceunits01.zip', dataDir);
console.log(`準備ができました（${target}）。npm run avatar:real でアバターを作れます。`);
