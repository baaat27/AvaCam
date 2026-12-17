// 操作画面（index.html）と OBS 用の出力ページ（output.html）のあいだで、PC 内だけでやり取りする内容です。
//
// やり取りは、この PC の開発サーバー（127.0.0.1:5173）を中継して行います。外部には送りません。
// 送るのは「顔の動きの数値」と「どのアバターを使うか」だけで、カメラの映像は送りません。

import type { TrackedFace } from '../tracking/FaceSolver';

/** 顔の動きの数値（操作画面 → 出力ページ） */
export const EV_FACE = 'avacam:face';
/** 使うアバター（操作画面 → サーバー → 出力ページ） */
export const EV_AVATAR = 'avacam:avatar';
/** 出力ページが「今のアバターを教えて」と頼む（出力ページ → サーバー） */
export const EV_HELLO = 'avacam:hello';
/** 出力ページが動いていることの合図（出力ページ → 操作画面） */
export const EV_OUTPUT_ALIVE = 'avacam:output-alive';

/** VRM ファイルを一時的に渡す場所（サーバーのメモリ内だけに置き、ディスクには保存しない） */
export const VRM_ENDPOINT = '/avacam/vrm';

export interface FaceMessage {
  face: TrackedFace;
}

export type AvatarMessage = { kind: 'default' } | { kind: 'vrm'; id: number; name: string };

export interface OutputAliveMessage {
  /** 出力ページごとの識別番号（ページを開くたびに変わる） */
  id: string;
}
