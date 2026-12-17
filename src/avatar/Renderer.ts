// 出力キャンバスへの描画（Three.js）を担当します。
// このキャンバスに描くのは「背景」と「アバター」だけで、カメラの映像は描きません。

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { Avatar, AvatarLighting } from './Avatar';

export const OUTPUT_WIDTH = 1280;
export const OUTPUT_HEIGHT = 720;
/** 標準の明るさ（標準アバター向け） */
const DEFAULT_LIGHTING: AvatarLighting = { key: 0.9, ambient: 0.45 };

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private avatar: Avatar | null = null;
  private readonly tmp = new THREE.Vector3();
  private readonly keyLight: THREE.DirectionalLight;
  private readonly ambientLight: THREE.AmbientLight;
  /** 映り込み用の景色（必要になったときに一度だけ作る。PC 内で計算するだけ） */
  private environmentMap: THREE.Texture | null = null;

  /**
   * @param transparent true なら背景を透明にする（OBS 用の出力ページで使う）
   */
  constructor(canvas: HTMLCanvasElement, options: { transparent?: boolean } = {}) {
    const transparent = options.transparent ?? false;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: transparent,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
    });
    if (transparent) this.renderer.setClearColor(0x000000, 0);
    // 出力サイズは常に 1280×720（OBS で扱いやすい固定サイズ）
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(OUTPUT_WIDTH, OUTPUT_HEIGHT, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.camera = new THREE.PerspectiveCamera(30, OUTPUT_WIDTH / OUTPUT_HEIGHT, 0.1, 20);
    this.frameHead(new THREE.Vector3(0, 1.45, 0));

    // 照明：正面やや上からの光＋全体を明るくする光
    this.keyLight = new THREE.DirectionalLight(0xffffff, Math.PI * DEFAULT_LIGHTING.key);
    this.keyLight.position.set(0.5, 2.5, 2);
    this.scene.add(this.keyLight);
    this.ambientLight = new THREE.AmbientLight(0xffffff, Math.PI * DEFAULT_LIGHTING.ambient);
    this.scene.add(this.ambientLight);
  }

  /** 表示するアバターを差し替えます。前のアバターはここで解放します。 */
  setAvatar(avatar: Avatar): void {
    if (this.avatar && this.avatar !== avatar) this.avatar.dispose();
    this.avatar = avatar;
    this.scene.add(avatar.object);
    const light = avatar.lighting ?? DEFAULT_LIGHTING;
    this.keyLight.intensity = Math.PI * light.key;
    this.ambientLight.intensity = Math.PI * light.ambient;
    this.applyEnvironment(light.environment ?? 0);
    this.frameHead(avatar.getHeadPosition(this.tmp));
  }

  /**
   * リアル寄りのモデル用に、まわりの景色の映り込みと色の調整をかけます。
   * 背景（単色・画像）にはかからないので、グリーンバックの色は変わりません。
   */
  private applyEnvironment(strength: number): void {
    if (strength > 0) {
      if (!this.environmentMap) {
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        const room = new RoomEnvironment();
        this.environmentMap = pmrem.fromScene(room, 0.04).texture;
        room.dispose();
        pmrem.dispose();
      }
      this.scene.environment = this.environmentMap;
      this.scene.environmentIntensity = strength;
      this.renderer.toneMapping = THREE.NeutralToneMapping;
    } else {
      this.scene.environment = null;
      this.renderer.toneMapping = THREE.NoToneMapping;
    }
  }

  /** 胸から上が収まるように、カメラの位置を合わせます。 */
  private frameHead(head: THREE.Vector3): void {
    // 縦の視野 30° で、およそ 0.7m の高さ（頭の上〜胸）が映る距離
    const viewHeight = 0.7;
    const distance = viewHeight / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const centerY = head.y - 0.13;
    this.camera.position.set(head.x, centerY, head.z + distance);
    this.camera.lookAt(head.x, centerY, head.z);
  }

  /** 1コマ描画します。dt は前回からの経過時間（秒）。 */
  render(dt: number): void {
    this.avatar?.update(dt);
    this.renderer.render(this.scene, this.camera);
  }
}
