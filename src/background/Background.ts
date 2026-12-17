// 背景（グリーン・単色・画像）を切り替えます。
// 画像は利用者が選んだものを PC 内で読み込むだけで、どこにも送信・保存しません。

import * as THREE from 'three';

export type BackgroundKind = 'green' | 'solid' | 'image';

export const GREEN = '#00ff00';

/** これより大きい画像は読み込まない */
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

export class Background {
  private texture: THREE.Texture | null = null;
  private readonly color = new THREE.Color(GREEN);

  constructor(
    private readonly scene: THREE.Scene,
    private readonly aspect: number,
  ) {
    this.scene.background = this.color;
  }

  /** 配信用表示の余白に使う色（単色・グリーンのときはその色、画像のときは黒） */
  get letterboxCss(): string {
    const bg = this.scene.background;
    return bg instanceof THREE.Color ? `#${bg.getHexString()}` : '#000000';
  }

  /** 画像が読み込まれているか */
  get hasImage(): boolean {
    return this.texture !== null;
  }

  setGreen(): void {
    this.color.set(GREEN);
    this.scene.background = this.color;
  }

  setSolid(hex: string): void {
    this.color.set(hex);
    this.scene.background = this.color;
  }

  /** 読み込み済みの画像を背景にします（画像が無ければ false）。 */
  showImage(): boolean {
    if (!this.texture) return false;
    this.scene.background = this.texture;
    return true;
  }

  /** 画像ファイルを読み込んで背景にします。 */
  async loadImage(file: File): Promise<void> {
    if (!file.type.startsWith('image/')) throw new Error('画像ファイル（PNG・JPEG など）を選んでください。');
    if (file.size > MAX_IMAGE_BYTES) throw new Error('画像が大きすぎます（50MB まで）。');

    const url = URL.createObjectURL(file);
    let texture: THREE.Texture;
    try {
      texture = await new THREE.TextureLoader().loadAsync(url);
    } catch {
      throw new Error('画像を読み込めませんでした。別の画像で試してください。');
    } finally {
      URL.revokeObjectURL(url);
    }
    texture.colorSpace = THREE.SRGBColorSpace;
    this.fitCover(texture);

    // 前の画像は解放してから差し替える（メモリを溜めない）
    this.texture?.dispose();
    this.texture = texture;
    this.scene.background = texture;
  }

  /** 画像の縦横比を保ったまま、画面いっぱいに表示する（はみ出た部分は切り取る） */
  private fitCover(texture: THREE.Texture): void {
    const img = texture.image as { width: number; height: number };
    const imageAspect = img.width / img.height;
    texture.repeat.set(1, 1);
    texture.offset.set(0, 0);
    if (imageAspect > this.aspect) {
      texture.repeat.x = this.aspect / imageAspect;
      texture.offset.x = (1 - texture.repeat.x) / 2;
    } else {
      texture.repeat.y = imageAspect / this.aspect;
      texture.offset.y = (1 - texture.repeat.y) / 2;
    }
  }

  dispose(): void {
    this.texture?.dispose();
    this.texture = null;
  }
}
