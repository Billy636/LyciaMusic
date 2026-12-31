import { compileScript, parse } from '@vue/compiler-sfc';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Vue from 'vue';
import type { VNode } from 'vue';

import { useSidebarNavigationPath } from '../../composables/useSidebarNavigationPath';
import * as sidebarNavigation from '../../features/settings/sidebarNavigation';
import source from './SidebarNavigation.vue?raw';

const { descriptor, errors } = parse(source, { filename: 'SidebarNavigation.vue' });
const compiled = compileScript(descriptor, {
  id: 'sidebar-settings-transition-test',
  inlineTemplate: true,
  templateOptions: { compilerOptions: { hoistStatic: false } },
});
const executable = transpileModule(compiled.content, {
  compilerOptions: { target: ScriptTarget.ES2020, module: ModuleKind.CommonJS },
}).outputText;
type Render = (context: { $emit: ReturnType<typeof vi.fn> }, cache: unknown[]) => VNode;
const exports: { default?: { setup: (props: object, context: { expose: () => void; emit: ReturnType<typeof vi.fn> }) => Render } } = {};
new Function('require', 'exports', executable)((moduleId: string) => {
  if (moduleId === 'vue') return { ...Vue, onBeforeUnmount: Vue.onScopeDispose };
  if (moduleId === '../../features/settings/sidebarNavigation') return sidebarNavigation;
  if (moduleId === './SidebarNavigationIcon.vue') return { default: 'svg' };
  throw new Error(`Unexpected SidebarNavigation.vue dependency: ${moduleId}`);
}, exports);

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach(dispose => dispose()));

function textContent(node: VNode): string {
  if (typeof node.children === 'string') return node.children;
  return Array.isArray(node.children)
    ? node.children.filter(Vue.isVNode).map(textContent).join('')
    : '';
}

function items(root: VNode): VNode[] {
  const nodes: VNode[] = [];
  const visit = (node: unknown) => {
    if (!Vue.isVNode(node)) return;
    if (node.type === 'button') nodes.push(node);
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  visit(root);
  return nodes;
}

function createNavigation(initialPath: string) {
  const routePath = Vue.ref(initialPath);
  const scope = Vue.effectScope();
  const currentPath = scope.run(() => useSidebarNavigationPath(() => routePath.value))!;
  cleanup.push(() => scope.stop());
  const props = Vue.reactive({
    sidebar: {
      showLocalMusic: true,
      showArtists: true,
      showPlaylistLibrary: true,
      showAlbums: true,
      showFavorites: true,
      showRecent: true,
      showFolders: true,
      showStatistics: true,
    },
    currentViewMode: 'all',
    currentPath: currentPath.value,
    isDragActive: false,
  });
  const context = { $emit: vi.fn() };
  const render = scope.run(() => exports.default!.setup(props, { expose: () => {}, emit: context.$emit }))!;
  const tree = () => {
    props.currentPath = currentPath.value;
    return render(context, []);
  };
  const navigate = async (path: string) => {
    routePath.value = path;
    await Vue.nextTick();
  };
  return { tree, navigate };
}

describe('sidebar selection during settings transitions', () => {
  it('compiles the real navigation script and template', () => {
    expect(errors).toEqual([]);
  });

  it.each([
    ['/', '本地音乐'],
    ['/artists', '歌手'],
    ['/favorites', '我的收藏'],
    ['/playlists', '歌单'],
  ])('preserves the %s selection throughout settings entry', async (path, label) => {
    const navigation = createNavigation(path);
    const selected = () => items(navigation.tree())
      .filter(node => node.props?.['aria-current'] === 'page')
      .map(textContent);

    expect(selected()).toEqual([label]);
    for (const settingsPath of ['/settings', '/settings/theme']) {
      await navigation.navigate(settingsPath);
      expect(selected()).toEqual([label]);
    }

    await navigation.navigate('/albums');
    expect(selected()).toEqual(['专辑']);
  });
});
