import { readonly, shallowRef } from 'vue';
import { open } from '@tauri-apps/plugin-dialog';
import { tauriInvoke } from '../services/tauri/invoke';
import type { PreparedCustomBackgroundImage } from '../services/tauri/contracts';

export type CustomBackgroundMediaType = 'image' | 'video';
export type CustomBackgroundPreparationConsumer = 'global-background' | 'custom-skin-preview' | 'player-background';

export async function selectCustomBackgroundFile(includeVideo = false): Promise<string | null> {
  const filters = [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }];
  if (includeVideo) filters.push({ name: '视频', extensions: ['mp4', 'webm'] });

  const selected = await open({ multiple: false, filters });
  return typeof selected === 'string' ? selected : null;
}

const backgroundCacheResetVersion = shallowRef(0);
export const customBackgroundCacheResetVersion = readonly(backgroundCacheResetVersion);
export const notifyCustomBackgroundCacheCleared = () => {
  backgroundCacheResetVersion.value += 1;
};

const preparationRequestIds = new Map<CustomBackgroundPreparationConsumer, number>();

// Keep ordering across component remounts and WebView reloads. The backend
// owns and bounds the pending work.
const nextPreparationRequestId = (consumer: CustomBackgroundPreparationConsumer) => {
  const storageKey = `lycia.custom-background.request.${consumer}`;
  let previous = preparationRequestIds.get(consumer) ?? 0;
  try {
    const stored = Number(sessionStorage.getItem(storageKey));
    if (Number.isSafeInteger(stored) && stored > previous) previous = stored;
  } catch {
    // The in-memory counter still works when session storage is unavailable.
  }
  const requestId = Math.max(previous + 1, Date.now() * 1024);
  preparationRequestIds.set(consumer, requestId);
  try {
    sessionStorage.setItem(storageKey, String(requestId));
  } catch {
    // Storage is optional, including in non-browser callers.
  }
  return requestId;
};

export const isCustomBackgroundRequestSuperseded = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)) === 'CUSTOM_BACKGROUND_REQUEST_SUPERSEDED';

export const cancelCustomBackgroundImage = (consumerId: CustomBackgroundPreparationConsumer) =>
  tauriInvoke('cancel_custom_background_image', {
    consumerId,
    requestId: nextPreparationRequestId(consumerId),
  });

const VIDEO_EXTENSIONS = new Set(['mp4', 'webm']);
export const CUSTOM_BACKGROUND_VIDEO_MAX_PIXELS = 3840 * 2160;
export const CUSTOM_BACKGROUND_VIDEO_MAX_EDGE = 3840;

export interface CustomBackgroundRenderTarget {
  width: number;
  height: number;
  devicePixelRatio: number;
}

const CUSTOM_BACKGROUND_DOWNSCALE_BLUR_THRESHOLD = 4;

export function optimizeCustomBackgroundRenderTarget(
  target: CustomBackgroundRenderTarget,
  blurCssPixels: number,
): CustomBackgroundRenderTarget {
  if (blurCssPixels < CUSTOM_BACKGROUND_DOWNSCALE_BLUR_THRESHOLD || target.devicePixelRatio <= 1) {
    return target;
  }

  const quantize = (value: number) => Math.max(256, Math.ceil(value / 64) * 64);
  return {
    width: quantize(target.width / target.devicePixelRatio),
    height: quantize(target.height / target.devicePixelRatio),
    devicePixelRatio: 1,
  };
}

export function getCustomBackgroundRenderTarget(): CustomBackgroundRenderTarget {
  const devicePixelRatio = Math.max(1, window.devicePixelRatio || 1);
  const quantize = (value: number) => Math.max(256, Math.ceil(value / 64) * 64);
  return {
    width: quantize(window.screen.width * devicePixelRatio),
    height: quantize(window.screen.height * devicePixelRatio),
    devicePixelRatio,
  };
}

export function prepareCustomBackgroundImage(
  path: string,
  options: {
    target?: CustomBackgroundRenderTarget;
    blurCssPixels?: number;
    consumerId?: CustomBackgroundPreparationConsumer;
  } = {},
): Promise<PreparedCustomBackgroundImage> {
  const blurCssPixels = Math.max(0, options.blurCssPixels ?? 0);
  const target = optimizeCustomBackgroundRenderTarget(
    options.target ?? getCustomBackgroundRenderTarget(),
    blurCssPixels,
  );
  return tauriInvoke('prepare_custom_background_image', {
    sourcePath: path,
    targetWidth: target.width,
    targetHeight: target.height,
    blurRadius: blurCssPixels * target.devicePixelRatio,
    ...(options.consumerId ? {
      consumerId: options.consumerId,
      requestId: nextPreparationRequestId(options.consumerId),
    } : {}),
  });
}

export function isCustomBackgroundVideoWithinLimit(width: number, height: number) {
  return width > 0
    && height > 0
    && Math.max(width, height) <= CUSTOM_BACKGROUND_VIDEO_MAX_EDGE
    && width * height <= CUSTOM_BACKGROUND_VIDEO_MAX_PIXELS;
}

export function resolveCustomBackgroundMediaType(
  path: string,
  mediaType?: CustomBackgroundMediaType,
): CustomBackgroundMediaType {
  if (mediaType === 'video' || mediaType === 'image') {
    return mediaType;
  }

  const extension = path.split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase() ?? '';
  return VIDEO_EXTENSIONS.has(extension) ? 'video' : 'image';
}

export interface CustomBackgroundMediaMetadata {
  width: number;
  height: number;
}

export function loadCustomBackgroundMediaMetadata(
  src: string,
  mediaType: CustomBackgroundMediaType,
): Promise<CustomBackgroundMediaMetadata> {
  if (mediaType === 'image') {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error('无法加载所选图片'));
      image.src = src;
    });
  }

  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const cleanup = () => {
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
    };

    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      cleanup();
      if (isCustomBackgroundVideoWithinLimit(width, height)) {
        resolve({ width, height });
      } else if (width > 0 && height > 0) {
        reject(new Error('视频分辨率超过 4K，请选择不高于 3840×2160 的视频'));
      } else {
        reject(new Error('无法读取视频画面尺寸'));
      }
    };
    video.onerror = () => {
      // load() clears MediaError, so capture it before releasing the source.
      const errorCode = video.error?.code;
      cleanup();
      let message = '无法加载所选视频，请确认文件存在且可读取';
      if (errorCode === 1) {
        message = '视频加载已中断，请重新选择文件';
      } else if (errorCode === 3) {
        message = '视频解码失败，请选择 H.264 MP4 或 VP8/VP9 WebM 文件';
      } else if (errorCode === 4) {
        // Unsupported sources also include blocked or inaccessible URLs.
        message = '视频文件无法读取或格式不受支持，请选择 H.264 MP4 或 VP8/VP9 WebM 文件';
      }
      reject(new Error(message));
    };
    video.src = src;
    video.load();
  });
}
