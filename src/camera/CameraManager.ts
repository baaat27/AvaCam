// カメラの一覧取得・開始・停止を担当します。
// ここで取得した映像（MediaStream）は画面には一切表示しません。

export interface CameraInfo {
  deviceId: string;
  label: string;
}

/** 利用者に見せるための、分かりやすいエラーメッセージに変換します。 */
export function describeCameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
      return 'カメラの使用が許可されていません。アドレスバー左のアイコンから「カメラ」を「許可」にして、もう一度「開始」を押してください。';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return '選んだカメラが見つかりません。USBの接続を確認し、カメラを選び直してください。';
    case 'NotReadableError':
    case 'AbortError':
      return 'カメラを開けませんでした。OBS・Zoom・Teams など、ほかのアプリがカメラを使っていないか確認してください。';
    case 'SecurityError':
      return 'この開き方ではカメラを使えません。start.bat から起動してください。';
    default:
      return `カメラでエラーが発生しました（${err instanceof Error ? err.message : String(err)}）。`;
  }
}

export class CameraManager {
  private stream: MediaStream | null = null;

  /** つながっているカメラの一覧を返します（許可前は名前が空になることがあります）。 */
  async listCameras(): Promise<CameraInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput')
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `カメラ ${i + 1}` }));
  }

  /** カメラの抜き差しを監視します。 */
  onDeviceChange(handler: () => void): void {
    navigator.mediaDevices.addEventListener('devicechange', handler);
  }

  /**
   * カメラを開始して、映像のトラックを返します。
   * 顔検出には 640×480 程度で十分なので、処理を軽くするためその大きさを希望します。
   */
  async start(deviceId: string | null): Promise<MediaStreamTrack> {
    this.stop();
    const video: MediaTrackConstraints = {
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 30, max: 30 },
    };
    if (deviceId) video.deviceId = { exact: deviceId };

    this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    const track = this.stream.getVideoTracks()[0];
    if (!track) {
      this.stop();
      throw new Error('映像のトラックが取得できませんでした。');
    }
    return track;
  }

  /** カメラを止めます（カメラのランプも消えます）。 */
  stop(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
