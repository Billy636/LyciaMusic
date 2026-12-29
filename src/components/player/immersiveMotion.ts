import { nextTick } from 'vue';
import { Channel } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import type { ImmersiveHandoff, ViewportChange, ViewportRect } from '../../services/tauri/contracts';

type SwitchWindow = (transition?: ImmersiveHandoff) => Promise<boolean>;
type Box = { x: number; y: number; width: number; height: number };
type Geometry = { box: Box };
type Layer = Geometry & { node: HTMLElement };
type Layout = { width: number; height: number; layers: Map<string, Geometry> };
type ReturnLayout = { layout: Layout; region: ViewportRect; signature: string };

// A full-screen window may be moved to another display, or switch between the
// edge-to-edge and centered artwork while open. Never fly back to stale bounds.
function signature() {
  const page = document.querySelector<HTMLElement>('.player-detail');
  return [window.screenX, window.screenY, innerWidth, innerHeight, devicePixelRatio,
    page?.classList.contains('player-detail--immersive'),
    page?.style.getPropertyValue('--player-cover-scale'),
    page?.querySelector('.shared-cover')?.getAttribute('aria-pressed')].join(':');
}

function measure() {
  const layers = new Map<string, Layer>();
  function add(key: string, node: HTMLElement | null) {
    if (!node) return;
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height) return;
    layers.set(key, { node, box });
  }
  const page = document.querySelector<HTMLElement>('.player-detail');
  const footer = document.querySelector<HTMLElement>('.player-footer');
  if (page) {
    add('background', page.querySelector('[data-immersive-background]'));
    add('cover', page.querySelector('.shared-cover'));
    add('title', page.querySelector('[data-immersive-title]'));
    page.querySelectorAll<HTMLElement>('[data-immersive-control]').forEach(button =>
      add('control-' + button.dataset.immersiveControl, button));
  }
  if (footer) {
    add('progress', footer.querySelector('.footer-progress'));
    add('spectrum', footer.querySelector('[data-immersive-spectrum]'));
    add('info', footer.querySelector('.footer-info-area'));
    footer.querySelectorAll<HTMLElement>('.footer-free-button[data-footer-action]').forEach(button =>
      add('button-' + button.dataset.footerAction, button));
  }
  const viewport = page?.querySelector('.detail-viewport')?.getBoundingClientRect();
  return { width: viewport?.width || innerWidth, height: viewport?.height || innerHeight, layers };
}

function savedLayout(): Layout {
  const { width, height, layers } = measure();
  return { width, height, layers: new Map(Array.from(layers, ([key, { box }]) => [key, { box }])) };
}

// Temporarily expose the uncropped artwork behind its existing overflow mask.
// Counter-scale the two axes so that object-fit:cover remains uniform even
// when the source and destination aspect ratios straddle the artwork ratio.
function fitArtwork(node: HTMLElement, full: Box, small: Box, motion: Motion) {
  const images = node.querySelectorAll<HTMLImageElement>('.cover-tilt-surface > .cover-rotation-surface img');
  for (const img of images) {
    const { naturalWidth: w, naturalHeight: h } = img;
    if (!w || !h) continue;
    const fit = Math.max(full.width / w, full.height / h);
    const width = w * fit;
    const height = h * fit;
    const { width: oldW, height: oldH, left, top, maxWidth } = img.style;
    Object.assign(img.style, {
      maxWidth: 'none', width: width + 'px', height: height + 'px',
      left: (full.width - width) / 2 + 'px', top: (full.height - height) / 2 + 'px',
    });
    motion.restore.push(() => Object.assign(img.style, { width: oldW, height: oldH, left, top, maxWidth }));
    const frames = Array.from({ length: 17 }, (_, i) => {
      const sx = 1 + (small.width / full.width - 1) * (1 - i / 16);
      const sy = 1 + (small.height / full.height - 1) * (1 - i / 16);
      const uniform = Math.max(full.width * sx / width, full.height * sy / height);
      return { scale: (uniform / sx) + ' ' + (uniform / sy) };
    });
    motion.add(img, frames);
  }
}

// Animate the actual containing block for text. A transformed fullscreen
// line still wraps at fullscreen width, even when it looks window-sized.
// Container units resolve font sizes, padding and line breaks in this box.
function layoutText(motion: Motion, layout: Layout, full: Layout, left: number, top: number) {
  const viewport = document.querySelector<HTMLElement>('.player-detail .detail-viewport');
  const columns = viewport?.querySelector<HTMLElement>('.detail-columns');
  if (!viewport || !columns) return;
  const paddingTop = getComputedStyle(columns).paddingTop;
  motion.add(viewport, [
    { width: layout.width + 'px', height: layout.height + 'px', transform: 'translate3d(' + left + 'px,' + top + 'px,0)' },
    { width: full.width + 'px', height: full.height + 'px', transform: 'translate3d(0,0,0)' },
  ]);
  if (paddingTop !== '0px') motion.add(columns, [{ paddingTop: '0px' }, { paddingTop }]);
}

class Motion {
  readonly restore: (() => void)[] = [];
  private readonly animations: Animation[] = [];
  private duration = 0;
  constructor(private readonly entering: boolean) {}

  add(node: HTMLElement, frames: Keyframe[], composite: CompositeOperation = 'replace') {
    // Construct a held first frame, so no layer can briefly autoplay while
    // the remaining layers are still being measured or attached.
    const effect = new KeyframeEffect(node, this.entering ? frames : frames.reverse(), {
      duration: this.duration,
      easing: this.entering ? 'cubic-bezier(.22,.65,.24,1)' : 'cubic-bezier(.32,.05,.23,1)',
      fill: 'both', composite,
    });
    const animation = new Animation(effect, document.timeline);
    animation.currentTime = 0;
    this.animations.push(animation);
  }

  prepare({ layout, region: [x, y, w, h] }: ReturnLayout) {
    const full = measure();
    const root = document.getElementById('app');
    if (!root || !full.layers.has('background')) throw new Error('Player is no longer visible');
    // Expanding a maximized window only travels a taskbar's height.
    const travel = Math.min(1, Math.max(0, 1 - Math.min(w, h)) * 3);
    this.duration = this.entering ? 185 + 145 * travel : 165 + 115 * travel;
    const left = x * full.width;
    const top = y * full.height;
    // Match the saved CSS dimensions exactly, including fractional pixels at
    // non-integer Windows display scaling. Preserve the native crop on DPI changes.
    const width = Math.abs(w * full.width - layout.width) < 1 ? layout.width : w * full.width;
    const height = Math.abs(h * full.height - layout.height) < 1 ? layout.height : h * full.height;
    layoutText(this, layout, full, left, top);
    const radius = w >= .99 ? 0 : 8;
    this.add(root, [
      { clipPath: 'inset(' + [top, full.width - left - width, full.height - top - height, left]
        .map(n => n + 'px').join(' ') + ' round ' + radius + 'px)' },
      { clipPath: 'inset(0px 0px 0px 0px round 0px)' },
    ]);
    for (const [key, { node, box }] of full.layers) {
      const before = layout.layers.get(key);
      if (!before) {
        this.add(node, [{ opacity: 0 }, { opacity: getComputedStyle(node).opacity }]);
        continue;
      }
      const a = before.box;
      const small = {
        x: left + a.x * width / layout.width,
        y: top + a.y * height / layout.height,
        width: a.width * width / layout.width,
        height: a.height * height / layout.height,
      };
      if (key === 'cover' && node.classList.contains('shared-cover--edge-to-edge')) {
        fitArtwork(node, box, small, this);
      }
      const stretch = key === 'background' || key === 'cover' || key === 'progress' || key === 'spectrum';
      const sx = stretch ? small.width / box.width : 1;
      const sy = stretch ? small.height / box.height : 1;
      let dx = small.x - box.x + (small.width - box.width) / 2;
      if (key === 'info') {
        // Keep left-aligned labels pinned to the leading edge, not the text box center.
        dx = small.x - box.x + box.width * (sx - 1) / 2;
      }
      const dy = small.y - box.y + (small.height - box.height) / 2;
      this.add(node, [
        { transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + sx + ',' + sy + ')' },
        { transform: 'translate3d(0,0,0) scale(1,1)' },
      ], 'add');
    }
  }

  async play() {
    // The document timeline is shared by all effects. Start on a fresh
    // frame so native resize / IPC time can't eat the start of the curve.
    await frame();
    const start = document.timeline.currentTime;
    for (const animation of this.animations) {
      if (start == null) animation.play();
      else animation.startTime = start;
    }
    // A minimized WebView may stop ticking the animation timeline.
    let timer: number | undefined;
    try {
      await Promise.race([
        Promise.allSettled(this.animations.map(animation => animation.finished)),
        new Promise<void>(resolve => { timer = window.setTimeout(resolve, 500); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  clear() {
    this.animations.splice(0).forEach(animation => animation.cancel());
    this.restore.splice(0).forEach(undo => undo());
  }
}

const frame = () => new Promise<void>(resolve => {
  const id = requestAnimationFrame(() => { clearTimeout(timeout); resolve(); });
  const timeout = window.setTimeout(() => { cancelAnimationFrame(id); resolve(); }, 24);
});

export function createImmersiveMotion() {
  let previous: ReturnLayout | undefined;

  return async (entering: boolean, operation: SwitchWindow, setFullscreen: (value: boolean) => void, enabled: boolean) => {
    // Keep geometry only. A song change can replace the lyric and artwork nodes.
    const target = entering ? undefined : previous;
    previous = undefined;
    if (!enabled || (!entering && target?.signature !== signature())) {
      await operation();
      return;
    }
    const layout = entering ? savedLayout() : undefined;
    const motion = new Motion(entering);
    let active = true;
    let prepared = false;

    // Ignore intermediate WM_SIZE events (e.g. restoring a maximized window).
    // Keep the final animation pose until the real client area matches it.
    const releaseOnResize = () => {
      if (!active || !target || Math.abs(innerWidth - target.layout.width) >= 2 ||
          Math.abs(innerHeight - target.layout.height) >= 2) return;
      motion.clear();
      setFullscreen(false);
    };

    const prepareViewport = async (change: ViewportChange) => {
      let ready = false;
      try {
        if (!active) return;
        if (change.presenting) {
          // This callback runs after Windows has made the WebView visible.
          // The frame between these callbacks paints the held starting pose.
          if (prepared || !entering) {
            await frame();
            await frame();
            ready = active && !document.hidden;
          }
          return;
        }
        if (entering) setFullscreen(true);
        await nextTick();
        const atTarget = () =>
          Math.abs(innerWidth * devicePixelRatio - change.width) < 3 &&
          Math.abs(innerHeight * devicePixelRatio - change.height) < 3;
        for (let i = 0; i < 5 && active && !atTarget(); i++) await frame();
        if (!active || !atTarget()) return;
        if (!layout) {
          motion.clear();
          setFullscreen(false);
          await nextTick();
          await frame();
          ready = active;
          return;
        }
        // Let ResizeObserver finish lyric and toolbar measurements.
        await frame();
        if (!active || !atTarget()) return;
        previous = { layout, region: change.source, signature: signature() };
        motion.prepare(previous);
        prepared = true;
        ready = true;
      } catch (error) {
        motion.clear();
        console.warn('Unable to prepare immersive layers', error);
      } finally {
        await emit(change.ready, ready).catch(() => undefined);
      }
    };

    try {
      if (target) {
        try {
          motion.prepare(target);
          await motion.play();
          window.addEventListener('resize', releaseOnResize);
        } catch (error) {
          motion.clear();
          console.warn('Unable to animate restored layout', error);
          await operation();
          return;
        }
      }
      const ready = await operation({ handoff: new Channel(prepareViewport), crop: target?.region });
      active = false;
      if (entering && ready && prepared) {
        await motion.play().catch(error => console.warn('Unable to play immersive motion', error));
      } else {
        previous = undefined;
      }
    } finally {
      active = false;
      window.removeEventListener('resize', releaseOnResize);
      motion.clear();
      if (!entering || !prepared) previous = undefined;
    }
  };
}
