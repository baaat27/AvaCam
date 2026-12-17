/// <reference lib="webworker" />
// 腕を動かすための姿勢検出（MediaPipe Pose Landmarker）を、顔検出とは別の Worker で実行します。
// 顔検出と同時に動くので、腕を動かしても顔の動きは遅くなりません（腕は、検出できた速さで更新されます）。
//
// - GPU が使えるときは高精度版、使えないときは軽量版のモデルを使います（どちらもアプリに同梱）。
// - 受け取った画像は検出が終わったらすぐに解放し、どこにも保存しません。外部には通信しません。

// ↓ 必ず最初に読み込む：外部への通信を止める関所
import { onBlocked } from '../security/networkGuard';
import { PoseLandmarker, type PoseLandmarkerResult } from '@mediapipe/tasks-vision';
import { loadFileset } from './mediapipeFiles';
import { ARM_POINT_ORDER, type ArmLandmarks, type Delegate, type FromPoseWorker, type ToPoseWorker } from './messages';

declare const self: DedicatedWorkerGlobalScope;

let landmarker: PoseLandmarker | null = null;
let delegate: Delegate = 'CPU';
let lastTimestamp = 0;
let consecutiveErrors = 0;
let initArgs: { wasmBase: string; modelPath: string; liteModelPath: string } | null = null;

function post(msg: FromPoseWorker): void {
  self.postMessage(msg);
}

onBlocked((url) => {
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    // そのまま
  }
  post({ type: 'blocked', host });
});

async function create(d: Delegate, wasmBase: string, modelPath: string): Promise<PoseLandmarker> {
  return PoseLandmarker.createFromOptions(await loadFileset(wasmBase), {
    baseOptions: { modelAssetPath: modelPath, delegate: d },
    runningMode: 'VIDEO',
    numPoses: 1,
    outputSegmentationMasks: false,
  });
}

async function createCpu(): Promise<void> {
  if (!initArgs) return;
  landmarker = await create('CPU', initArgs.wasmBase, initArgs.liteModelPath);
  delegate = 'CPU';
}

function toArms(r: PoseLandmarkerResult, aspect: number): ArmLandmarks | null {
  const world = r.worldLandmarks?.[0];
  const image = r.landmarks?.[0];
  if (!world || !image) return null;
  const points: number[] = [];
  const imagePoints: number[] = [];
  const visibility: number[] = [];
  for (const i of ARM_POINT_ORDER) {
    const w = world[i];
    const p = image[i];
    if (!w || !p) return null;
    points.push(w.x, w.y, w.z);
    imagePoints.push(p.x, p.y);
    // 画面の外にある点は、確からしさを下げる（画面の端より外は推測なので）
    const inside = p.x > -0.02 && p.x < 1.02 && p.y > -0.02 && p.y < 1.02;
    visibility.push(inside ? (p.visibility ?? w.visibility ?? 0) : 0);
  }
  return { points, image: imagePoints, aspect, visibility };
}

self.onmessage = async (e: MessageEvent<ToPoseWorker>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    initArgs = { wasmBase: msg.wasmBase, modelPath: msg.modelPath, liteModelPath: msg.liteModelPath };
    try {
      if (msg.preference === 'auto') {
        try {
          // GPU なら高精度版
          landmarker = await create('GPU', msg.wasmBase, msg.modelPath);
          delegate = 'GPU';
        } catch {
          await createCpu();
        }
      } else {
        await createCpu();
      }
      post({ type: 'ready', delegate });
    } catch (err) {
      post({ type: 'init-error', message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.type === 'detect') {
    const { id, image } = msg;
    try {
      if (!landmarker) throw new Error('姿勢検出の準備ができていません');
      const now = performance.now();
      lastTimestamp = Math.max(now, lastTimestamp + 1);
      const t0 = performance.now();
      const arms = toArms(landmarker.detectForVideo(image, lastTimestamp), image.width / image.height);
      consecutiveErrors = 0;
      post({ type: 'result', id, arms, inferenceMs: performance.now() - t0 });
    } catch (err) {
      post({ type: 'detect-error', id, message: err instanceof Error ? err.message : String(err) });
      // GPU でエラーが続いたら、CPU（軽量版）で作り直す
      if (++consecutiveErrors >= 5 && delegate === 'GPU') {
        landmarker?.close();
        landmarker = null;
        try {
          await createCpu();
          consecutiveErrors = 0;
        } catch {
          // 次のコマでもエラーになり、画面側で腕を下ろした姿勢になる
        }
      }
    } finally {
      image.close();
    }
  }
};
