// 画面側と顔検出 Worker の間でやり取りするメッセージの形を、ここで一か所にまとめて決めます。

/** 顔検出をどこで実行するか */
export type Delegate = 'GPU' | 'CPU';

/** 利用者が選べる実行方式（auto = GPU を試して、ダメなら CPU） */
export type DelegatePreference = 'auto' | 'CPU';

/** 1コマ分の顔検出の結果 */
export interface FaceResult {
  /** 顔が見つかったか */
  hasFace: boolean;
  /**
   * 顔の向きと位置を表す 4×4 行列（16個の数、列優先）。
   * 顔が見つからなかったときは null。
   */
  matrix: number[] | null;
  /** 表情の値（例: eyeBlinkLeft, jawOpen …）。0〜1。顔が無いときは空。 */
  blendshapes: Record<string, number>;
  /**
   * 腕の位置。null は「体が見つからなかった」、省略（undefined）は「このコマでは姿勢検出をしなかった」。
   */
  arms?: ArmLandmarks | null;
}

/**
 * 姿勢検出で求めた、肩・ひじ・手首・手の位置（本人の左右。MediaPipe の名前のまま）。
 * 並び順は ARM_POINTS と同じ。
 */
export interface ArmLandmarks {
  /** 「ワールド座標」（メートル。x: 画像の右、y: 下、z: カメラから遠ざかる方向）。1点につき [x, y, z] */
  points: number[];
  /** 画像の中の位置（0〜1。x: 右、y: 下）。1点につき [x, y]。奥行き以外はこちらの方が正確 */
  image: number[];
  /** 画像の横÷縦 */
  aspect: number;
  /** 各点が画面に写っている確からしさ（0〜1） */
  visibility: number[];
}

/** ArmLandmarks の並び順（MediaPipe Pose の番号） */
export const ARM_POINTS = {
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftPinky: 17,
  rightPinky: 18,
  leftIndex: 19,
  rightIndex: 20,
} as const;
export const ARM_POINT_ORDER = Object.values(ARM_POINTS);

// ---- 画面 → Worker ----
export type ToWorker =
  | { type: 'init'; preference: DelegatePreference; wasmBase: string; modelPath: string }
  | { type: 'detect'; id: number; image: ImageBitmap };

// ---- Worker → 画面 ----
export type FromWorker =
  | { type: 'ready'; delegate: Delegate; gpuError?: string }
  | { type: 'init-error'; message: string }
  | { type: 'result'; id: number; result: FaceResult; inferenceMs: number }
  | { type: 'detect-error'; id: number; message: string }
  | { type: 'delegate-changed'; delegate: Delegate; reason: string }
  /** 外部への通信をブロックした（host は宛先のホスト名） */
  | { type: 'blocked'; host: string };

// ---- 画面 ⇔ 姿勢検出（腕）の Worker ----
export type ToPoseWorker =
  | {
      type: 'init';
      preference: DelegatePreference;
      wasmBase: string;
      /** 高精度版（GPU のとき） */
      modelPath: string;
      /** 軽量版（CPU のとき） */
      liteModelPath: string;
    }
  | { type: 'detect'; id: number; image: ImageBitmap };

export type FromPoseWorker =
  | { type: 'ready'; delegate: Delegate }
  | { type: 'init-error'; message: string }
  /** arms が null なら、体が見つからなかった */
  | { type: 'result'; id: number; arms: ArmLandmarks | null; inferenceMs: number }
  | { type: 'detect-error'; id: number; message: string }
  | { type: 'blocked'; host: string };
