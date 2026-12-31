import { nextTick } from 'vue';
import { Channel } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import type { ImmersiveHandoff, ViewportChange } from '../../services/tauri/contracts';

// The native transition needs only the colors of the existing artwork.
// Never capture controls, lyrics, other windows or a full-size framebuffer.
function backdrop(): string {
  const root = document.querySelector<HTMLElement>('.player-detail');
  const background = root?.querySelector('[data-immersive-background]');
  const palette = background?.querySelector<HTMLCanvasElement>('.player-color-canvas');
  const mist = background?.querySelector<HTMLElement>('.mist-background');
  const cover = root?.querySelector<HTMLElement>('.shared-cover');
  const thumb = cover?.querySelector<HTMLImageElement>('.cover-rotation-surface img');
  const image = background?.querySelector<HTMLImageElement>('img');
  const canvas = document.createElement('canvas');
  const w = canvas.width = 64;
  const h = canvas.height = 36;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '';

  // Sample the same center crop as object-fit: cover. The full-screen
  // layer has the monitor's aspect ratio, even when starting windowed.
  function artwork(source: HTMLImageElement, extent: number, blur: number, opacity: number) {
    if (!ctx) return;
    const ratio = (screen.width / screen.height) * extent / w;
    const sw = Math.min(source.naturalWidth, source.naturalHeight * ratio);
    const sh = Math.min(source.naturalHeight, source.naturalWidth / ratio);
    ctx.save();
    ctx.filter = `blur(${blur}px)`;
    ctx.globalAlpha = opacity;
    ctx.drawImage(source, (source.naturalWidth - sw) / 2, (source.naturalHeight - sh) / 2,
      sw, sh, -blur, -blur, extent + blur * 2, h + blur * 2);
    ctx.restore();
  }

  function paintBackground(context: CanvasRenderingContext2D, includeImages: boolean) {
    context.globalCompositeOperation = 'destination-over';
    if (palette?.width && palette.height) context.drawImage(palette, 0, 0, w, h);
    else if (includeImages && image?.naturalWidth) artwork(image, w, 4, 0.65);
    else if (includeImages && !mist && thumb?.naturalWidth) artwork(thumb, w, 5, 0.65);
    context.fillStyle = mist ? getComputedStyle(mist).backgroundColor : '#202939';
    context.fillRect(0, 0, w, h);
    context.globalCompositeOperation = 'source-over';
  }

  try {
    if (thumb?.naturalWidth && cover?.classList.contains('shared-cover--edge-to-edge')) {
      // Keep the artwork in place as it falls out of focus. Fade its edge
      // into the same palette that is already behind the lyrics.
      const extent = w * cover.getBoundingClientRect().width / innerWidth;
      artwork(thumb, extent, 1.2, 0.96);
      const mask = ctx.createLinearGradient(0, 0, extent, 0);
      mask.addColorStop(0.32, 'black');
      mask.addColorStop(1, 'transparent');
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = mask;
      ctx.fillRect(0, 0, w, h);
    }
    paintBackground(ctx, true);
    // Local asset URLs can be displayable but unreadable by a canvas.
    return encode(ctx);
  } catch {
    canvas.width = w;
    paintBackground(ctx, false);
    return encode(ctx);
  }

  function encode(context: CanvasRenderingContext2D) {
    const shade = context.createLinearGradient(0, 0, w, h);
    shade.addColorStop(0, 'rgba(5,8,17,0.14)');
    shade.addColorStop(1, 'rgba(5,8,17,0.55)');
    context.fillStyle = shade;
    context.fillRect(0, 0, w, h);
    const pixels = context.getImageData(0, 0, w, h).data;
    // Windows uses top-down BGRX pixels. Only 9 KiB per switch.
    for (let i = 0; i < pixels.length; i += 4) {
      const red = pixels[i];
      pixels[i] = pixels[i + 2];
      pixels[i + 2] = red;
    }
    return btoa(String.fromCharCode(...pixels));
  }
}

export async function playWindowsMotion(
  entering: boolean,
  operation: (transition?: ImmersiveHandoff) => Promise<void>,
  setFullscreen: (value: boolean) => void,
) {
  let image = '';
  try {
    image = backdrop();
  } catch (error) {
    console.warn('Unable to prepare fullscreen backdrop', error);
  }
  if (!image) return operation();

  let active = true;
  let frame = 0;
  const handoff = new Channel<ViewportChange>(async (change) => {
    if (!active) return;
    setFullscreen(entering);
    await nextTick();
    // On high refresh displays two callbacks can arrive before WebView2
    // commits the new surface. Count only time spent at the destination size.
    let stableSince: number | undefined;
    const presented = (now: number) => {
      if (!active) return;
      const matches = Math.abs(innerWidth * devicePixelRatio - change.width) < 3
        && Math.abs(innerHeight * devicePixelRatio - change.height) < 3;
      stableSince = matches ? (stableSince ?? now) : undefined;
      if (stableSince !== undefined && now - stableSince >= 40) {
        void emit(change.ready, true).catch(() => undefined);
      } else {
        frame = requestAnimationFrame(presented);
      }
    };
    if (active) frame = requestAnimationFrame(presented);
  });
  try {
    await operation({ handoff, backdrop: image });
  } finally {
    active = false;
    cancelAnimationFrame(frame);
  }
}
