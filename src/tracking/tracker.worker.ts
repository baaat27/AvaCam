/// <reference lib="webworker" />
// 顔検出（MediaPipe Face Landmarker）を、画面とは別の処理（Web Worker）で実行します。
// こうすることで、検出に時間がかかっても画面の描画は止まりません。
// （腕のための姿勢検出は、顔検出を遅くしないよう別の Worker（pose.worker.ts）で同時に行います）
//
// - 必要なファイル（wasm とモデル）はすべてアプリに同梱したものを読み込みます。外部には通信しません。
// - 受け取った画像は検出が終わったらすぐに解放し、どこにも保存しません。

// ↓ 必ず最初に読み込む：外部への通信を止める関所（MediaPipe の利用統計の送信を止める）
import { onBlocked } from '../security/networkGuard';
import { FaceLandmarker, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import { loadFileset } from './mediapipeFiles';
import type { Delegate, DelegatePreference, FaceResult, FromWorker, ToWorker } from './messages';

declare const self: DedicatedWorkerGlobalScope;

let landmarker: FaceLandmarker | null = null;
let delegate: Delegate = 'CPU';
let lastTimestamp = 0;
let consecutiveErrors = 0;
let initArgs: { wasmBase: string; modelPath: string } | null = null;

function post(msg: FromWorker): void {
  self.postMessage(msg);
}

// 外部への通信をブロックしたら、画面側に知らせる（宛先のホスト名だけ）
onBlocked((url) => {
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    // そのまま
  }
  post({ type: 'blocked', host });
});

async function create(d: Delegate, wasmBase: string, modelPath: string): Promise<FaceLandmarker> {
  return FaceLandmarker.createFromOptions(await loadFileset(wasmBase), {
    baseOptions: { modelAssetPath: modelPath, delegate: d },
    runningMode: 'VIDEO',
    numFaces: 1,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
}

async function init(preference: DelegatePreference, wasmBase: string, modelPath: string): Promise<void> {
  initArgs = { wasmBase, modelPath };
  let gpuError: string | undefined;
  if (preference === 'auto') {
    try {
      landmarker = await create('GPU', wasmBase, modelPath);
      delegate = 'GPU';
      post({ type: 'ready', delegate });
      return;
    } catch (err) {
      gpuError = err instanceof Error ? err.message : String(err);
      console.warn('[tracker] GPU では起動できなかったため CPU に切り替えます:', gpuError);
    }
  }
  try {
    landmarker = await create('CPU', wasmBase, modelPath);
    delegate = 'CPU';
    post({ type: 'ready', delegate, gpuError });
  } catch (err) {
    post({ type: 'init-error', message: err instanceof Error ? err.message : String(err) });
  }
}

function toFaceResult(r: FaceLandmarkerResult): FaceResult {
  const matrix = r.facialTransformationMatrixes?.[0]?.data;
  const categories = r.faceBlendshapes?.[0]?.categories ?? [];
  const hasFace = (r.faceLandmarks?.length ?? 0) > 0;
  const blendshapes: Record<string, number> = {};
  for (const c of categories) blendshapes[c.categoryName] = c.score;
  return {
    hasFace,
    matrix: hasFace && matrix ? Array.from(matrix) : null,
    blendshapes: hasFace ? blendshapes : {},
  };
}

/** GPU で検出エラーが続いたら、CPU で作り直す */
async function fallbackToCpu(reason: string): Promise<void> {
  if (!initArgs || delegate === 'CPU') return;
  landmarker?.close();
  landmarker = null;
  try {
    landmarker = await create('CPU', initArgs.wasmBase, initArgs.modelPath);
    delegate = 'CPU';
    consecutiveErrors = 0;
    post({ type: 'delegate-changed', delegate, reason });
  } catch (err) {
    post({ type: 'init-error', message: err instanceof Error ? err.message : String(err) });
  }
}

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    await init(msg.preference, msg.wasmBase, msg.modelPath);
    return;
  }

  if (msg.type === 'detect') {
    const { id, image } = msg;
    try {
      if (!landmarker) throw new Error('顔検出の準備ができていません');
      // MediaPipe は時刻が必ず増えていく必要がある
      const now = performance.now();
      lastTimestamp = Math.max(now, lastTimestamp + 1);
      const t0 = performance.now();
      const r = landmarker.detectForVideo(image, lastTimestamp);
      const inferenceMs = performance.now() - t0;
      consecutiveErrors = 0;
      post({ type: 'result', id, result: toFaceResult(r), inferenceMs });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      post({ type: 'detect-error', id, message });
      consecutiveErrors++;
      if (consecutiveErrors >= 5 && delegate === 'GPU') await fallbackToCpu(message);
    } finally {
      // 画像は検出が終わったらすぐ解放する（メモリを溜めない）
      image.close();
    }
  }
};
