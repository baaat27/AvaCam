# 使用しているライブラリとライセンス

AvaCam が使っているライブラリ、モデル、ツールの一覧です。
バージョンは、2026年12月16日時点で `npm install` によって入ったものです。

## アプリの実行に使うもの（利用者の PC で動くもの）

| 名前 | バージョン | ライセンス | 用途 | 配布元 |
|---|---|---|---|---|
| three（Three.js） | 0.187.0 | MIT | 3D の描画 | https://github.com/mrdoob/three.js |
| @pixiv/three-vrm | 3.6.1 | MIT | VRM の読み込みと操作 | https://github.com/pixiv/three-vrm |
| @mediapipe/tasks-vision | 1.4.0 | Apache-2.0 | 顔の検出（Face Landmarker）と姿勢の検出（Pose Landmarker） | https://www.npmjs.com/package/@mediapipe/tasks-vision |
| 顔検出モデル `face_landmarker.task`（float16 / 1） | - | Apache-2.0（※下記の注意を参照） | 顔の位置・向き・表情の推定 | https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task |
| 姿勢検出モデル（高精度版）`pose_landmarker_full.task`（float16 / latest、2026-12-17 取得、SHA-256 `4eaa5eb7…dcec4ad`） | - | Apache-2.0（※下記の注意を参照） | 肩・ひじ・手首・手の位置の推定（腕を動かす。GPU のとき） | https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task |
| 姿勢検出モデル（軽量版）`pose_landmarker_lite.task`（float16 / latest、2026-12-17 取得、SHA-256 `59929e1d…690d574a`） | - | Apache-2.0（※下記の注意を参照） | 同上（CPU のとき） | https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task |

@pixiv/three-vrm が内部で使う、次のパッケージもすべて **MIT** ライセンス（バージョン 3.6.1）です。

- @pixiv/three-vrm-core
- @pixiv/three-vrm-materials-hdr-emissive-multiplier
- @pixiv/three-vrm-materials-mtoon
- @pixiv/three-vrm-materials-v0compat
- @pixiv/three-vrm-node-constraint
- @pixiv/three-vrm-springbone
- @pixiv/types-vrm-0.0
- @pixiv/types-vrmc-vrm-1.0
- @pixiv/types-vrmc-materials-hdr-emissive-multiplier-1.0
- @pixiv/types-vrmc-materials-mtoon-1.0
- @pixiv/types-vrmc-node-constraint-1.0
- @pixiv/types-vrmc-springbone-1.0
- @pixiv/types-vrmc-springbone-extended-collider-1.0
- @pixiv/types-vrmc-springbone-limit-1.0

## 開発とビルドにだけ使うもの（アプリには含まれない）

| 名前 | バージョン | ライセンス |
|---|---|---|
| vite | 8.4.4 | MIT |
| typescript | 7.0.2 | Apache-2.0 |
| @types/three | 0.187.0 | MIT |

## 注意事項

### MediaPipe（Apache License 2.0）

- `public/mediapipe/wasm/` に同梱している MediaPipe の実行ファイルには、ライセンス文（`LICENSE`）と `NOTICE` を一緒に置いています。`npm install` のときに自動でコピーされます。
- MediaPipe の `NOTICE` には、**「MediaPipe Tasks の API は、性能と利用状況の統計を Google に送信する」** と書かれています（映像などの入力データは送信しないとも書かれています）。実際に、起動から約60秒後に `odml.pa.googleapis.com` への送信が試みられることを確認しました。
  AvaCam は「外部に送信しない」という要件を守るため、次の2つの方法でこの送信を**止めています**。止めた件数と宛先は、操作パネルの一番下に表示されます。
  1. 通信制限（CSP）：画面と顔検出 Worker の両方で、自分の PC 以外への通信を禁止しています（[vite.config.ts](vite.config.ts) と [index.html](index.html)）。
  2. プログラムの関所：外部への通信を、送信する前にプログラムの側でも拒否しています（[src/security/networkGuard.ts](src/security/networkGuard.ts)）。

### 顔検出モデル `face_landmarker.task` のライセンス

- MediaPipe のモデルカードには Apache License 2.0 と記載されています（モデルに含まれる BlazeFace などのモデルカード）。
- ただし、**モデルのまとめファイル（.task）全体に対して、Google が公式にライセンスを明記した文書は確認できませんでした。** Google の開発者フォーラムでも、まとめファイル全体の扱いと、再配布の際に必要な表記について質問が出ており、2026年12月時点で公式の回答はありません。
- 個人で使う分には問題になりにくいと考えられますが、**このアプリを他の人に配布する場合**は、[Face Landmarker の公式ガイド](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker)にあるモデルカードを確認してください。

### 姿勢検出モデル `pose_landmarker_full.task`・`pose_landmarker_lite.task` のライセンス

- MediaPipe のモデルカード（BlazePose GHUM 3D）には Apache License 2.0 と記載されています。
- 顔検出モデルと同じく、**まとめファイル（.task）全体に対して Google が公式にライセンスを明記した文書は確認できませんでした。** 他の人に配布する場合は、[Pose Landmarker の公式ガイド](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker)にあるモデルカードを確認してください。

### VRM モデル

- このアプリには VRM モデルを同梱していません。利用者が読み込む VRM には、それぞれの作者が決めた利用条件があります。読み込むと、操作パネルに作者と利用条件（VRM の情報に書かれているもの）が表示されるので、配信などに使ってよいか確認してください。

### 標準アバター

- 標準アバター（[src/avatar/DefaultAvatar.ts](src/avatar/DefaultAvatar.ts)）は、外部の素材を使わずに Three.js の基本図形だけで作った、このアプリのオリジナルです。
- オリジナル VRM（`npm run avatar` で作る `models/avacam-original.vrm`）も、[tools/avatar/](tools/avatar/) のスクリプトが計算で組み立てる、このアプリのオリジナルです（外部の素材は使っていません）。作成には利用者の PC にインストールされた Blender（GPL）を道具として使いますが、Blender の一部を同梱・配布するものではありません。
- リアル寄りの VRM（`npm run avatar:real` で作る `models/avacam-real.vrm`）は、次のものから作っています。いずれも AvaCam の配布物には含めず、利用者の PC の中で組み立てます。
  - [MPFB](https://extensions.blender.org/add-ons/mpfb/)（MakeHuman の Blender 版、GPL-3.0-or-later）：体と顔を作る道具として使います。
  - [MakeHuman system assets](https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html)（CC0）：肌・目・眉・まつ毛・歯・舌・服（スーツ・カジュアル服）。
  - [faceunits01](https://static.makehumancommunity.org/assets/assetpacks/faceunits01.html)（Mika Suominen 作、CC0）：表情 52 種類の元データ。
  - 服違い（`npm run avatar:real -- 種類` で作る `models/avacam-real-*.vrm`）も同じ MakeHuman system assets（CC0）の服を使います。服の模様にある MakeHuman のロゴは使わず、無地に塗り直しています。帽子・マフラー・手袋は [tools/avatar/mpfb/outfits.py](tools/avatar/mpfb/outfits.py) が計算で作るオリジナルです。
  - 髪と揺れもの用の骨は [tools/avatar/mpfb/build_mpfb.py](tools/avatar/mpfb/build_mpfb.py) が計算で作るオリジナルです。顔は架空の人物で、実在の人物には似せていません。
