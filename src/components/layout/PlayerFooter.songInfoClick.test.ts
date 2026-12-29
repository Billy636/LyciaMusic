import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Vue from 'vue';
import type { VNode } from 'vue';

import * as footerSettings from '../../features/settings/footer';
import * as freeFooterLayout from '../../features/settings/freeFooterLayout';
import source from './PlayerFooter.vue?raw';

const { descriptor } = parse(source);
const template = compileTemplate({
  source: descriptor.template!.content,
  filename: 'PlayerFooter.vue',
  id: 'footer-song-info-click',
  compilerOptions: { mode: 'function' },
});
const render = new Function('Vue', template.code)({
  ...Vue,
  resolveComponent: (name: string) => name,
  resolveDirective: () => ({}),
  withDirectives: (node: VNode) => node,
}) as (context: Record<string, unknown>, cache: unknown[]) => VNode;
const script = transpileModule(compileScript(descriptor, { id: 'footer-song-info-click' }).content, {
  compilerOptions: { target: ScriptTarget.ES2020, module: ModuleKind.CommonJS },
}).outputText;

class TestElement {
  constructor(readonly selector: string) {}

  matches(selectors: string) {
    return selectors.split(',').some(selector => selector.trim() === this.selector);
  }

  setPointerCapture() {}
  hasPointerCapture() { return false; }

  getBoundingClientRect() {
    return { left: 0, width: 300, bottom: 100, height: 100 };
  }
}

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).forEach(dispose => dispose());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setupFooter(withSong = true, expanded = false) {
  vi.useFakeTimers();
  vi.stubGlobal('Element', TestElement);
  vi.stubGlobal('window', { innerWidth: 1440, removeEventListener: vi.fn() });
  const song = { path: 'demo.flac', name: 'demo.flac', title: 'Demo title', artist: 'Demo artist', duration: 180 };
  const currentSong = Vue.ref(withSong ? song : null);
  const showPlayerDetail = Vue.ref(expanded);
  const togglePlayerDetail = vi.fn(() => { showPlayerDetail.value = !showPlayerDetail.value; });
  const controller = {
    currentSong, showPlayerDetail, togglePlayerDetail, currentCover: Vue.ref(''),
    isPlaying: Vue.ref(false), volume: Vue.ref(50), currentTime: Vue.ref(30),
    playMode: Vue.ref(0), showPlaylist: Vue.ref(false),
    togglePlay: vi.fn(), nextSong: vi.fn(), prevSong: vi.fn(),
    handleVolume: vi.fn().mockResolvedValue(undefined), handleVolumeWheel: vi.fn(), toggleMute: vi.fn(),
    toggleMode: vi.fn(), togglePlaylist: vi.fn(), seekTo: vi.fn().mockResolvedValue(undefined),
    formatDuration: (value: number) => String(value),
  };
  const toggleFavorite = vi.fn();
  const footer = Vue.ref(footerSettings.createDefaultFooterSettings());
  const modules: Record<string, unknown> = {
    '../../features/settings/navigation': { useSettingsNavigationStore: () => ({ activeSection: 'general', personalizationPage: null }) },
    vue: { ...Vue, onMounted: vi.fn(), onUnmounted: Vue.onScopeDispose },
    'vue-router': { useRoute: () => ({ path: '/' }) },
    'lucide-vue-next': { X: 'X' },
    '../../features/songNotification/signals': { vSwitchHover: {} },
    '../../features/settings/store': {
      useSettingsStore: () => ({ settings: { audio: { volumeBalance: { enabled: false } } } }),
    },
    '../../features/settings/footer': footerSettings,
    '../../features/settings/freeFooterLayout': freeFooterLayout,
    '../../features/settings/useFooterSettings': {
      useFooterSettings: () => ({ footer }),
    },
    '../../services/tauri/playbackApi': {},
    './footerPresentation': {
      footerCoverVisible: Vue.ref(true), footerCoverAnchor: Vue.ref(null), footerLivePresentation: Vue.shallowRef(),
    },
    '@tauri-apps/api/event': { listen: vi.fn().mockResolvedValue(vi.fn()) },
    '../../features/playback/usePlaybackController': { usePlaybackController: () => controller },
    '../../features/collections/useLibraryCollections': { useLibraryCollections: () => ({ isFavorite: () => false, toggleFavorite }) },
    '../../composables/lyrics': { useLyrics: () => ({ showDesktopLyrics: Vue.ref(false), showLyricsPlayerSettingsPanel: Vue.ref(false) }) },
    '../../features/highlights/useSongHighlights': { useSongHighlights: () => ({ addMarker: vi.fn(), formatMarkerTime: String, errorMessage: String }) },
    '../../composables/toast': { useToast: () => ({ showToast: vi.fn() }) },
  };
  const exports: { default?: { setup: (props: object, context: { expose: () => void }) => Record<string, any> } } = {};
  new Function('require', 'exports', script)((name: string) => {
    if (name.endsWith('.vue')) return { default: name };
    if (!(name in modules)) throw new Error(`Unexpected PlayerFooter dependency: ${name}`);
    return modules[name];
  }, exports);
  const scope = Vue.effectScope();
  const setup = scope.run(() => exports.default!.setup({}, { expose: () => {} }))!;
  cleanup.push(() => scope.stop());

  const root = () => render(Vue.proxyRefs(setup), []);
  const find = (match: (node: VNode) => boolean) => {
    const visit = (node: VNode): VNode | undefined => {
      if (match(node)) return node;
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          if (!Vue.isVNode(child)) continue;
          const result = visit(child);
          if (result) return result;
        }
      }
    };
    const node = visit(root());
    if (!node) throw new Error('Missing footer control');
    return node.props!;
  };
  const click = (...selectors: string[]) => {
    const path = selectors.map(selector => new TestElement(selector));
    const event = { target: path[0], composedPath: () => path, stopPropagation: vi.fn() };
    root().props!.onClick(event);
    return event;
  };
  return { setup, controller, toggleFavorite, click, find, settings: footer.value };
}

describe('PlayerFooter song detail navigation', () => {
  it('opens detail once from song text without stopping propagation', () => {
    const footer = setupFooter();
    const event = footer.click('span', 'div', 'footer');

    expect(footer.controller.showPlayerDetail.value).toBe(true);
    expect(footer.controller.togglePlayerDetail).toHaveBeenCalledOnce();
    expect(event.stopPropagation).not.toHaveBeenCalled();
  });

  it('does nothing without a song', () => {
    const footer = setupFooter(false);
    footer.click('footer');
    expect(footer.controller.togglePlayerDetail).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves exactly one cover toggle from expanded=%s', expanded => {
    const footer = setupFooter(true, expanded);
    footer.find(node => node.type === 'FooterSongInfo').onToggle();
    expect(footer.controller.togglePlayerDetail).toHaveBeenCalledOnce();
    expect(footer.controller.showPlayerDetail.value).toBe(!expanded);
  });

  it('keeps a favorite SVG click out of detail navigation', async () => {
    const footer = setupFooter();
    footer.settings.main.find(item => item.id === 'favorite')!.position = 'left';
    await footer.find(node => node.props?.id === 'favorite').onActivate({});
    const event = footer.click('path', 'svg', 'button', 'footer');

    expect(footer.toggleFavorite).toHaveBeenCalledExactlyOnceWith(footer.controller.currentSong.value);
    expect(footer.controller.togglePlayerDetail).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
  });

  it('keeps playback actions independent from detail navigation', async () => {
    const footer = setupFooter();
    const actions = {
      mode: 'toggleMode', previous: 'prevSong', play: 'togglePlay', next: 'nextSong',
      queue: 'togglePlaylist', volume: 'toggleMute',
    } as const;
    for (const [id, action] of Object.entries(actions)) {
      await footer.find(node => node.props?.id === id).onActivate({});
      expect(footer.controller[action]).toHaveBeenCalledOnce();
    }
    expect(footer.controller.togglePlayerDetail).not.toHaveBeenCalled();
  });

  it('retains progress and volume pointer operations without opening detail', () => {
    const footer = setupFooter();
    footer.setup.popup.value = 'volume';
    for (const ref of ['progressBarRef', 'volumeBarRef']) {
      const slider = footer.find(node => node.props?.ref === ref);
      footer.setup[ref].value = new TestElement('[role="slider"]');
      slider.onPointerdown({ clientX: 150, clientY: 25, button: 0, isPrimary: true, pointerId: 1, preventDefault: vi.fn() });
      footer.setup.onGlobalPointerUp();
      footer.click('div', '[role="slider"]', 'footer');
    }

    expect(footer.controller.seekTo).toHaveBeenCalledExactlyOnceWith(90);
    expect(footer.controller.handleVolume).toHaveBeenCalledExactlyOnceWith({ target: { value: '75' } });
    expect(footer.controller.togglePlayerDetail).not.toHaveBeenCalled();
    expect(footer.setup.isDraggingProgress.value).toBe(false);
    expect(footer.setup.isDraggingVolume.value).toBe(false);
  });
});
