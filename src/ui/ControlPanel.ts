// 操作パネル（右側）の表示と、ボタン操作の受け付けを担当します。

import type { AppStatus } from '../state';
import type { CameraInfo } from '../camera/CameraManager';
import type { DelegatePreference } from '../tracking/messages';
import type { TrackerState } from '../tracking/TrackerClient';
import type { AvatarInfo } from '../avatar/Avatar';
import type { BackgroundKind } from '../background/Background';

const STATUS_TEXT: Record<AppStatus, string> = {
  booting: '起動中…',
  idle: '待機中（カメラ停止）',
  starting: 'カメラを開始しています…',
  running: 'カメラ動作中',
  error: 'エラー',
};

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} が見つかりません`);
  return el as T;
}

export interface ControlPanelHandlers {
  onStart: (cameraId: string | null) => void;
  onStop: () => void;
  onCameraChange: (cameraId: string | null) => void;
  onDelegateChange: (preference: DelegatePreference) => void;
  onVrmFile: (file: File) => void;
  onDefaultAvatar: () => void;
  onBackgroundKind: (kind: BackgroundKind) => void;
  onSolidColor: (hex: string) => void;
  onBackgroundImage: (file: File) => void;
  onFpsCap: (cap: 30 | 60) => void;
  onMirror: (mirror: boolean) => void;
  onArms: (on: boolean) => void;
  onGaze: (on: boolean) => void;
  onEmotions: (on: boolean) => void;
  onSensitivity: (value: number) => void;
  onCalibrate: () => void;
  onCalibrateReset: () => void;
  onStreamMode: () => void;
  onSoakToggle: () => void;
  onSoakSave: () => void;
}

export class ControlPanel {
  private readonly cameraSelect = $<HTMLSelectElement>('camera-select');
  private readonly startButton = $<HTMLButtonElement>('camera-start');
  private readonly stopButton = $<HTMLButtonElement>('camera-stop');
  private readonly statusEl = $<HTMLParagraphElement>('status');
  private readonly messageEl = $<HTMLParagraphElement>('message');
  private readonly trackerStatusEl = $<HTMLParagraphElement>('tracker-status');
  private readonly faceStatusEl = $<HTMLParagraphElement>('face-status');
  private readonly delegateSelect = $<HTMLSelectElement>('delegate-select');
  private readonly avatarInfoEl = $<HTMLParagraphElement>('avatar-info');
  private readonly vrmFile = $<HTMLInputElement>('vrm-file');
  private readonly vrmLoadButton = $<HTMLButtonElement>('vrm-load');
  private readonly defaultAvatarButton = $<HTMLButtonElement>('avatar-default');
  private readonly bgRadios = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="bg-kind"]'));
  private readonly bgSolidRow = $<HTMLDivElement>('bg-solid-row');
  private readonly bgImageRow = $<HTMLDivElement>('bg-image-row');
  private readonly bgColor = $<HTMLInputElement>('bg-color');
  private readonly bgFile = $<HTMLInputElement>('bg-file');
  private readonly bgImageButton = $<HTMLButtonElement>('bg-image-load');
  private readonly fpsCapSelect = $<HTMLSelectElement>('fps-cap');
  private readonly mirrorCheck = $<HTMLInputElement>('mirror');
  private readonly gazeCheck = $<HTMLInputElement>('gaze');
  private readonly emotionsCheck = $<HTMLInputElement>('emotions');
  private readonly armsCheck = $<HTMLInputElement>('arms');
  private readonly sensitivityRange = $<HTMLInputElement>('sensitivity');
  private readonly sensitivityValue = $<HTMLOutputElement>('sensitivity-value');
  private readonly calibrateButton = $<HTMLButtonElement>('calibrate');
  private readonly calibrateResetButton = $<HTMLButtonElement>('calibrate-reset');

  private readonly streamButton = $<HTMLButtonElement>('stream-mode');
  private readonly outputUrl = $<HTMLInputElement>('output-url');
  private readonly outputCopy = $<HTMLButtonElement>('output-copy');
  private readonly outputStatus = $<HTMLParagraphElement>('output-status');
  private readonly soakToggle = $<HTMLButtonElement>('soak-toggle');
  private readonly soakSave = $<HTMLButtonElement>('soak-save');
  private readonly soakStatus = $<HTMLParagraphElement>('soak-status');

  constructor(handlers: ControlPanelHandlers) {
    // ---- 配信用表示・耐久テスト ----
    this.streamButton.addEventListener('click', () => handlers.onStreamMode());

    // ---- OBS（透過） ----
    this.outputUrl.value = `${location.origin}/output.html`;
    this.outputUrl.addEventListener('focus', () => this.outputUrl.select());
    this.outputCopy.addEventListener('click', () => {
      navigator.clipboard.writeText(this.outputUrl.value).then(
        () => {
          this.outputCopy.textContent = 'コピー済み';
          setTimeout(() => (this.outputCopy.textContent = 'コピー'), 1500);
        },
        () => this.outputUrl.select(), // コピーできないときは選択状態にして、Ctrl+C で写せるようにする
      );
    });
    this.soakToggle.addEventListener('click', () => handlers.onSoakToggle());
    this.soakSave.addEventListener('click', () => handlers.onSoakSave());

    // ---- 動きの調整 ----
    this.mirrorCheck.addEventListener('change', () => handlers.onMirror(this.mirrorCheck.checked));
    this.armsCheck.addEventListener('change', () => handlers.onArms(this.armsCheck.checked));
    this.calibrateButton.addEventListener('click', () => handlers.onCalibrate());
    this.calibrateResetButton.addEventListener('click', () => handlers.onCalibrateReset());

    // ---- 表情 ----
    this.gazeCheck.addEventListener('change', () => handlers.onGaze(this.gazeCheck.checked));
    this.emotionsCheck.addEventListener('change', () => handlers.onEmotions(this.emotionsCheck.checked));
    this.sensitivityRange.addEventListener('input', () => {
      const v = Number(this.sensitivityRange.value);
      this.sensitivityValue.textContent = v.toFixed(1);
      handlers.onSensitivity(v);
    });

    // ---- アバター ----
    this.vrmLoadButton.addEventListener('click', () => this.vrmFile.click());
    this.vrmFile.addEventListener('change', () => {
      const file = this.vrmFile.files?.[0];
      this.vrmFile.value = ''; // 同じファイルをもう一度選べるようにする
      if (file) handlers.onVrmFile(file);
    });
    this.defaultAvatarButton.addEventListener('click', () => handlers.onDefaultAvatar());

    // ---- 背景 ----
    for (const radio of this.bgRadios) {
      radio.addEventListener('change', () => {
        if (radio.checked) handlers.onBackgroundKind(radio.value as BackgroundKind);
      });
    }
    this.bgColor.addEventListener('input', () => handlers.onSolidColor(this.bgColor.value));
    this.bgImageButton.addEventListener('click', () => this.bgFile.click());
    this.bgFile.addEventListener('change', () => {
      const file = this.bgFile.files?.[0];
      this.bgFile.value = '';
      if (file) handlers.onBackgroundImage(file);
    });

    // ---- 表示 ----
    this.fpsCapSelect.addEventListener('change', () => handlers.onFpsCap(this.fpsCapSelect.value === '60' ? 60 : 30));

    this.startButton.addEventListener('click', () => handlers.onStart(this.selectedCameraId));
    this.stopButton.addEventListener('click', () => handlers.onStop());
    this.cameraSelect.addEventListener('change', () => handlers.onCameraChange(this.selectedCameraId));
    this.delegateSelect.addEventListener('change', () =>
      handlers.onDelegateChange(this.delegateSelect.value === 'CPU' ? 'CPU' : 'auto'),
    );
  }

  /** 外部への通信をブロックした件数と宛先を表示する */
  setBlocked(count: number, hosts: string[]): void {
    const el = document.getElementById('blocked-status');
    if (!el) return;
    el.textContent = count === 0
      ? '外部への通信のブロック：0 件'
      : `外部への通信のブロック：${count} 件（宛先：${hosts.join(', ')}）`;
  }

  setSoak(running: boolean, hasRows: boolean, summary: string): void {
    this.soakToggle.textContent = running ? '記録を停止' : '記録を開始';
    this.soakSave.disabled = !hasRows;
    if (summary) this.soakStatus.textContent = summary;
  }

  /** OBS 用の出力ページの接続状況 */
  setOutputStatus(available: boolean, count: number): void {
    let text: string;
    if (!available) text = '出力ページ：使えません（start.bat から起動してください）';
    else if (count === 0) text = '出力ページ：未接続（OBS にブラウザソースを追加すると「接続中」になります）';
    else text = `出力ページ：接続中（${count} 件）`;
    if (this.outputStatus.textContent !== text) this.outputStatus.textContent = text;
    this.outputStatus.classList.toggle('ok', available && count > 0);
  }

  setMirror(mirror: boolean): void {
    this.mirrorCheck.checked = mirror;
  }

  setArms(on: boolean): void {
    this.armsCheck.checked = on;
  }

  setExpressionSettings(gaze: boolean, emotions: boolean, sensitivity: number): void {
    this.gazeCheck.checked = gaze;
    this.emotionsCheck.checked = emotions;
    this.sensitivityRange.value = String(sensitivity);
    this.sensitivityValue.textContent = sensitivity.toFixed(1);
  }

  /** 顔が見えているときだけ「正面の基準を取る」を押せるようにする */
  setCalibrateEnabled(enabled: boolean): void {
    this.calibrateButton.disabled = !enabled;
  }

  setAvatarInfo(info: AvatarInfo): void {
    const features = info.features ? `\n表情：${info.features}` : '';
    this.avatarInfoEl.textContent = `${info.name}\n作者：${info.author}\n利用条件：${info.license}${features}`;
  }

  setAvatarLoading(loading: boolean): void {
    this.vrmLoadButton.disabled = loading;
    this.defaultAvatarButton.disabled = loading;
    this.vrmLoadButton.textContent = loading ? '読み込み中…' : 'VRM を読み込む';
  }

  setBackgroundKind(kind: BackgroundKind): void {
    for (const radio of this.bgRadios) radio.checked = radio.value === kind;
    this.bgSolidRow.hidden = kind !== 'solid';
    this.bgImageRow.hidden = kind !== 'image';
  }

  setSolidColor(hex: string): void {
    this.bgColor.value = hex;
  }

  setFpsCap(cap: 30 | 60): void {
    this.fpsCapSelect.value = String(cap);
  }

  setDelegatePreference(preference: DelegatePreference): void {
    this.delegateSelect.value = preference;
  }

  setTrackerStatus(state: TrackerState, detail: string): void {
    this.trackerStatusEl.textContent = detail;
    const cls = state === 'ready' ? 'running' : state === 'error' ? 'error' : 'starting';
    this.trackerStatusEl.className = `status status-${cls}`;
  }

  /** 顔が見えているかの表示。null はカメラ停止中など「判定しない」状態。 */
  setFaceFound(found: boolean | null): void {
    if (found === null) {
      this.faceStatusEl.textContent = '顔：-';
      this.faceStatusEl.className = 'face-status';
    } else if (found) {
      this.faceStatusEl.textContent = '顔：検出中';
      this.faceStatusEl.className = 'face-status face-found';
    } else {
      this.faceStatusEl.textContent = '顔：見失っています';
      this.faceStatusEl.className = 'face-status face-lost';
    }
  }

  get selectedCameraId(): string | null {
    return this.cameraSelect.value || null;
  }

  /** カメラの一覧を表示します。preferredId があればそれを選びます。 */
  setCameras(cameras: CameraInfo[], preferredId: string | null): void {
    this.cameraSelect.replaceChildren();
    if (cameras.length === 0) {
      this.cameraSelect.append(new Option('カメラが見つかりません', ''));
      return;
    }
    // ID が空 ＝ まだ許可されていない状態。この場合は「既定のカメラ」として扱う
    const hasIds = cameras.some((c) => c.deviceId);
    if (!hasIds) {
      this.cameraSelect.append(new Option('既定のカメラ（開始すると一覧が表示されます）', ''));
      return;
    }
    for (const cam of cameras) {
      this.cameraSelect.append(new Option(cam.label, cam.deviceId));
    }
    if (preferredId && cameras.some((c) => c.deviceId === preferredId)) {
      this.cameraSelect.value = preferredId;
    }
  }

  setStatus(status: AppStatus): void {
    this.statusEl.textContent = STATUS_TEXT[status];
    this.statusEl.className = `status status-${status}`;
    const busy = status === 'starting' || status === 'booting';
    const running = status === 'running';
    this.startButton.disabled = busy || running;
    this.stopButton.disabled = !running && status !== 'starting';
    this.cameraSelect.disabled = busy;
  }

  setMessage(text: string): void {
    this.messageEl.textContent = text;
  }
}
