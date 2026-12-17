// アプリの起動処理。各部品をつなぎ合わせます。
//
// できること：
//   - カメラの選択・開始・停止（①）
//   - 顔検出（②。Web Worker で実行。GPU → だめなら CPU）
//   - 標準アバターの表示、VRM の読み込み、背景の切り替え（③）
//   - 顔の向き・まばたき・口の動きをアバターに反映。左右反転と正面の基準（④）
//   - 配信用表示モード、耐久テストの記録（⑤）
// ※ 画面（キャンバス）には背景とアバターだけが表示され、カメラの映像は表示されません。

// ↓ 必ず最初に読み込む：外部への通信を止める関所
import { blockedCount, onBlocked } from './security/networkGuard';
import './style.css';
import { CameraManager, describeCameraError } from './camera/CameraManager';
import { FrameSource } from './camera/FrameSource';
import { Renderer, OUTPUT_HEIGHT, OUTPUT_WIDTH } from './avatar/Renderer';
import { AvatarController } from './avatar/AvatarController';
import { DefaultAvatar } from './avatar/DefaultAvatar';
import { VrmAvatar } from './avatar/VrmAvatar';
import type { Avatar } from './avatar/Avatar';
import { Background, type BackgroundKind } from './background/Background';
import { RateCounter } from './diagnostics/Perf';
import { TrackerClient } from './tracking/TrackerClient';
import type { FaceResult } from './tracking/messages';
import { matrixToAngles, RAD2DEG } from './tracking/pose';
import { FaceSolver } from './tracking/FaceSolver';
import { ArmSolver } from './tracking/ArmSolver';
import { ControlPanel } from './ui/ControlPanel';
import { StatsOverlay } from './ui/StatsOverlay';
import { StreamMode } from './ui/StreamMode';
import { SoakLogger } from './diagnostics/SoakLogger';
import { loadSettings, saveSettings, type AppStatus } from './state';
import { LinkSender } from './link/LinkSender';

/** 最後に顔が見えてからこの時間（ms）を過ぎたら「見失った」とみなす */
const FACE_LOST_AFTER_MS = 500;

const settings = loadSettings();
const cameraManager = new CameraManager();
const renderer = new Renderer(document.getElementById('output') as HTMLCanvasElement);
const stats = new StatsOverlay(document.getElementById('stats') as HTMLElement);
const background = new Background(renderer.scene, OUTPUT_WIDTH / OUTPUT_HEIGHT);
const avatarController = new AvatarController();
const faceSolver = new FaceSolver();
const armSolver = new ArmSolver();
/** OBS 用の出力ページ（output.html）へ、顔の動きとアバターを送る（PC 内だけ） */
const link = new LinkSender();

/** 最新の顔検出の結果（数値表示用） */
let latestFace: FaceResult | null = null;
let lastFaceSeenAt = 0;

const panel = new ControlPanel({
  onStart: (cameraId) => void startCamera(cameraId),
  onStop: () => stopCamera(),
  onCameraChange: (cameraId) => {
    settings.cameraId = cameraId;
    saveSettings(settings);
    // 動作中に切り替えたら、そのカメラで開始し直す
    if (status === 'running') void startCamera(cameraId);
  },
  onDelegateChange: (preference) => {
    settings.delegate = preference;
    saveSettings(settings);
    tracker.resetStats();
    tracker.start(preference);
  },
  onVrmFile: (file) => void loadVrm(file),
  onDefaultAvatar: () => {
    useAvatar(new DefaultAvatar());
    link.sendDefaultAvatar();
    panel.setMessage('');
  },
  onBackgroundKind: (kind) => applyBackground(kind),
  onSolidColor: (hex) => {
    settings.solidColor = hex;
    saveSettings(settings);
    if (settings.backgroundKind === 'solid') background.setSolid(hex);
  },
  onBackgroundImage: (file) => void loadBackgroundImage(file),
  onFpsCap: (cap) => {
    settings.fpsCap = cap;
    saveSettings(settings);
  },
  onMirror: (mirror) => {
    settings.mirror = mirror;
    saveSettings(settings);
    faceSolver.reset();
    armSolver.reset();
  },
  onArms: (on) => {
    settings.arms = on;
    saveSettings(settings);
    tracker.poseEnabled = on;
    armSolver.reset();
  },
  onGaze: (on) => {
    settings.gaze = on;
    saveSettings(settings);
  },
  onEmotions: (on) => {
    settings.emotions = on;
    saveSettings(settings);
  },
  onSensitivity: (value) => {
    settings.sensitivity = value;
    saveSettings(settings);
  },
  onCalibrate: () => {
    const raw = faceSolver.lastRawAngles;
    if (!raw || !avatarController.isTracking) {
      panel.setMessage('顔が見えているときに押してください。');
      return;
    }
    settings.offset = { ...raw };
    saveSettings(settings);
    faceSolver.reset();
    panel.setMessage('');
  },
  onCalibrateReset: () => {
    settings.offset = { yaw: 0, pitch: 0, roll: 0 };
    saveSettings(settings);
    faceSolver.reset();
  },
  onStreamMode: () => streamMode.enter(),
  onSoakToggle: () => (soakLogger.isRunning ? soakLogger.stop() : soakLogger.start()),
  onSoakSave: () => soakLogger.save(),
});

const streamMode = new StreamMode(stats);

const soakLogger = new SoakLogger(
  () => ({
    renderFps: renderRate.rate(),
    cameraFps: cameraRate.rate(),
    detectFps: tracker.detected.rate(),
    totalMs: tracker.totalMs.average,
    inferenceMs: tracker.inferenceMs.average,
    latencyGrowthMs: tracker.latency.hasData ? tracker.latency.averageGrowthMs : null,
    latencyGrowthMaxMs: tracker.latency.hasData ? tracker.latency.maxGrowthMs : null,
    dropped: frameSource.stats.dropped,
    detectErrors: tracker.errors,
    faceFoundPercent: 0,
    geometries: renderer.renderer.info.memory.geometries,
    textures: renderer.renderer.info.memory.textures,
    status,
  }),
  () => panel.setSoak(soakLogger.isRunning, soakLogger.hasRows, soakLogger.summary()),
);

// ---- アバター ----
function useAvatar(avatar: Avatar): void {
  renderer.setAvatar(avatar); // 前のアバターはここで解放される
  avatarController.setAvatar(avatar);
  panel.setAvatarInfo(avatar.info);
}

async function loadVrm(file: File): Promise<void> {
  panel.setAvatarLoading(true);
  panel.setMessage('');
  try {
    const avatar = await VrmAvatar.fromFile(file);
    useAvatar(avatar);
    // OBS 用の出力ページにも同じ VRM を読み込ませる（PC 内のサーバーのメモリに一時的に置くだけ）
    try {
      await link.sendVrm(file);
    } catch (err) {
      console.error(err);
      panel.setMessage(err instanceof Error ? err.message : String(err));
    }
  } catch (err) {
    // 読み込めなくても、今のアバターのまま表示を続ける
    console.error(err);
    panel.setMessage(err instanceof Error ? err.message : String(err));
  } finally {
    panel.setAvatarLoading(false);
  }
}

// ---- 背景 ----
function applyBackground(kind: BackgroundKind): void {
  settings.backgroundKind = kind;
  saveSettings(settings);
  panel.setBackgroundKind(kind);
  if (kind === 'green') background.setGreen();
  else if (kind === 'solid') background.setSolid(settings.solidColor);
  else if (!background.showImage()) panel.setMessage('「画像を選ぶ」から背景にする画像を選んでください。');
}

async function loadBackgroundImage(file: File): Promise<void> {
  panel.setMessage('');
  try {
    await background.loadImage(file);
  } catch (err) {
    panel.setMessage(err instanceof Error ? err.message : String(err));
  }
}

// ---- 外部への通信のブロック件数（画面側＋顔検出 Worker 側） ----
let workerBlocked = 0;
const blockedHosts = new Set<string>();
function noteBlocked(url: string): void {
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    // そのまま
  }
  blockedHosts.add(host);
  panel.setBlocked(blockedCount() + workerBlocked, [...blockedHosts]);
}
onBlocked(noteBlocked);

const tracker = new TrackerClient({
  onBlocked: (host) => {
    workerBlocked++;
    noteBlocked(host);
  },
  onStateChange: (state, detail) => panel.setTrackerStatus(state, detail),
  onResult: (result, at) => {
    latestFace = result;
    if (result.hasFace) lastFaceSeenAt = at;
    else if (at - lastFaceSeenAt > FACE_LOST_AFTER_MS) faceSolver.reset(); // 次に見つけたとき古い値を引きずらない
    // 顔の動きをアバター用の値に変換して渡す（顔が無ければ null → アバターは待機の動きへ）
    const face = faceSolver.solve(result, at, {
      mirror: settings.mirror,
      offset: settings.offset,
      gaze: settings.gaze,
      emotions: settings.emotions,
      sensitivity: settings.sensitivity,
    });
    // 腕（姿勢検出の結果）。体が見えていなければ null → アバターは腕を下ろす
    if (face) face.arms = settings.arms ? armSolver.solve(result.arms, at, settings.mirror) : null;
    avatarController.setTracked(face);
    if (face) link.sendFace(face);
  },
});
const frameSource = new FrameSource(tracker);

const renderRate = new RateCounter();
const cameraRate = new RateCounter();
let lastReceived = 0;
let status: AppStatus = 'booting';
/** 開始ボタンの連打などで処理が重ならないようにするための番号 */
let startGeneration = 0;

function setStatus(next: AppStatus): void {
  status = next;
  panel.setStatus(next);
}

async function refreshCameraList(): Promise<void> {
  try {
    const cameras = await cameraManager.listCameras();
    panel.setCameras(cameras, settings.cameraId);
  } catch (err) {
    console.error(err);
  }
}

async function startCamera(cameraId: string | null): Promise<void> {
  const generation = ++startGeneration;
  frameSource.stop();
  tracker.resetStats();
  latestFace = null;
  setStatus('starting');
  panel.setMessage('');
  try {
    const track = await cameraManager.start(cameraId);
    if (generation !== startGeneration) return; // 途中で停止・再開始された
    frameSource.start(track, () => {
      // カメラが抜かれた、または他のアプリに奪われた
      cameraManager.stop();
      latestFace = null;
      setStatus('error');
      panel.setMessage('カメラの映像が途切れました。USBの接続を確認し、もう一度「開始」を押してください。');
    });
    setStatus('running');

    // 許可が出たあとはカメラ名が取れるので、一覧を更新して実際に使っているカメラを選ぶ
    const actualId = track.getSettings().deviceId ?? cameraId;
    settings.cameraId = actualId ?? null;
    saveSettings(settings);
    await refreshCameraList();
  } catch (err) {
    if (generation !== startGeneration) return;
    console.error(err);
    cameraManager.stop();
    setStatus('error');
    panel.setMessage(describeCameraError(err));
  }
}

function stopCamera(): void {
  startGeneration++;
  frameSource.stop();
  cameraManager.stop();
  latestFace = null;
  setStatus('idle');
  panel.setMessage('');
}

/** 顔の状態を1行の文字にまとめる（②の確認用） */
function describeFace(faceFound: boolean | null): string {
  if (faceFound === null) return '顔        -';
  if (!faceFound || !latestFace?.matrix) return '顔        見失い';
  const a = matrixToAngles(latestFace.matrix);
  const b = latestFace.blendshapes;
  const f = (v: number | undefined): string => (v ?? 0).toFixed(2);
  const deg = (rad: number): string => {
    const v = rad * RAD2DEG;
    return `${v >= 0 ? '+' : ''}${v.toFixed(0)}°`;
  };
  return [
    // 本人から見た向き：+ は「自分の左を向く」「下を向く」「自分の左にかしげる」
    `顔の向き  左右 ${deg(a.yaw)}  上下 ${deg(a.pitch)}  傾き ${deg(a.roll)}`,
    `まばたき  左 ${f(b.eyeBlinkLeft)}  右 ${f(b.eyeBlinkRight)}`,
    `口の開き  ${f(b.jawOpen)}  すぼめ ${f(b.mouthPucker)}  笑顔 ${f(((b.mouthSmileLeft ?? 0) + (b.mouthSmileRight ?? 0)) / 2)}`,
    `眉        上げ ${f(b.browInnerUp)}  下げ ${f(((b.browDownLeft ?? 0) + (b.browDownRight ?? 0)) / 2)}`,
  ].join('\n');
}

// ---- 描画ループ（カメラとは独立して、常に背景＋アバターを描き続ける） ----
let lastStatsUpdate = 0;
let lastRenderAt = 0;
function frameLoop(now: number): void {
  requestAnimationFrame(frameLoop);

  // 描画の上限（30fps なら、60Hz の画面では2回に1回だけ描く）。少しの誤差は許す。
  const interval = 1000 / settings.fpsCap;
  if (lastRenderAt !== 0 && now - lastRenderAt < interval - 4) return;
  // 長く止まっていた（ウィンドウが隠れていた等）ときに大きく飛ばないよう、dt は最大 0.1 秒
  const dt = lastRenderAt === 0 ? 0 : Math.min(0.1, (now - lastRenderAt) / 1000);
  lastRenderAt = now;

  avatarController.update(dt);
  renderer.render(dt);
  renderRate.tick(now);

  // カメラから届いたコマ数の増分で、カメラの FPS を数える
  const received = frameSource.stats.received;
  for (let i = lastReceived; i < received; i++) cameraRate.tick(now);
  lastReceived = received;

  // 表示の更新は 0.25 秒ごとで十分
  if (now - lastStatsUpdate > 250) {
    lastStatsUpdate = now;
    const faceFound =
      status === 'running' && tracker.state === 'ready' ? now - lastFaceSeenAt < FACE_LOST_AFTER_MS : null;
    panel.setFaceFound(faceFound);
    panel.setCalibrateEnabled(faceFound === true);
    soakLogger.noteFace(faceFound);
    streamMode.setLetterboxColor(background.letterboxCss);
    panel.setOutputStatus(link.available, link.outputCount);
    stats.update({
      renderFps: renderRate.rate(now),
      cameraFps: cameraRate.rate(now),
      frameSize: tracker.frameSize,
      detectFps: tracker.detected.rate(now),
      totalMs: tracker.totalMs.average,
      inferenceMs: tracker.inferenceMs.average,
      pose: settings.arms ? { fps: tracker.poseRate.rate(now), ms: tracker.poseMs.average } : null,
      delegate: tracker.delegate ?? '-',
      dropped: frameSource.stats.dropped,
      latencyGrowthMs: tracker.latency.hasData ? tracker.latency.averageGrowthMs : null,
      latencyGrowthMaxMs: tracker.latency.hasData ? tracker.latency.maxGrowthMs : null,
      face: describeFace(faceFound),
    });
  }
}

// ---- 起動 ----
function boot(): void {
  // 最初に標準アバターと背景を表示する（カメラより先。起動直後から生映像は出ない）
  useAvatar(new DefaultAvatar());
  link.sendDefaultAvatar(); // 前回の VRM が出力ページに残らないようにする
  panel.setSolidColor(settings.solidColor);
  applyBackground(settings.backgroundKind);
  panel.setFpsCap(settings.fpsCap);
  panel.setMirror(settings.mirror);
  panel.setArms(settings.arms);
  tracker.poseEnabled = settings.arms;
  panel.setExpressionSettings(settings.gaze, settings.emotions, settings.sensitivity);

  panel.setDelegatePreference(settings.delegate);
  // 顔検出のモデルは、カメラ開始を待たずに先に読み込んでおく
  tracker.start(settings.delegate);

  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('error');
    panel.setMessage('このブラウザ、またはこの開き方ではカメラを使えません。start.bat から Chrome で起動してください。');
  } else {
    setStatus('idle');
    cameraManager.onDeviceChange(() => void refreshCameraList());
    void refreshCameraList();
  }
  requestAnimationFrame(frameLoop);
}

// 想定外のエラーでも、画面は背景（＋アバター）のまま。内容はパネルに出す。
window.addEventListener('error', (e) => panel.setMessage(`予期しないエラー: ${e.message}`));
window.addEventListener('unhandledrejection', (e) =>
  panel.setMessage(`予期しないエラー: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`),
);
// ページを閉じるときはカメラを確実に止める
window.addEventListener('pagehide', () => stopCamera());

boot();
