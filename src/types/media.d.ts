// Chrome が対応している「MediaStreamTrackProcessor」の型定義です。
// TypeScript の標準の型定義にまだ含まれていないため、ここで補います。
// これを使うと、<video> 要素を使わずにカメラのコマ（VideoFrame）を直接受け取れます。

interface MediaStreamTrackProcessorInit {
  track: MediaStreamTrack;
  maxBufferSize?: number;
}

declare class MediaStreamTrackProcessor {
  constructor(init: MediaStreamTrackProcessorInit);
  readonly readable: ReadableStream<VideoFrame>;
}
