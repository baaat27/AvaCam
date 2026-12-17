// MediaPipe の実行ファイル（wasm）の場所を用意します。顔検出・姿勢検出の Worker で共通に使います。

import { FilesetResolver } from '@mediapipe/tasks-vision';

let loadCount = 0;

/**
 * このアプリの Worker は「モジュール形式」なので、wasm もモジュール形式の方を使う（第2引数 true）。
 * 読み込み用スクリプトは同じ URL だと2回目以降は実行されず、2つ目の検出（CPU への作り直しなど）が
 * 「ModuleFactory not set」で失敗するため、毎回 URL の末尾に番号を付けて読み直させる（中身は同じ PC 内のファイル）。
 */
export async function loadFileset(wasmBase: string) {
  const f = await FilesetResolver.forVisionTasks(wasmBase, true);
  return { ...f, wasmLoaderPath: `${f.wasmLoaderPath}?load=${++loadCount}` };
}
