import { compileTemplate, parse } from '@vue/compiler-sfc';
import { describe, expect, it } from 'vitest';
import * as Vue from 'vue';
import type { VNode } from 'vue';

import brandSource from './AppBrand.vue?raw';
import sidebarSource from './SidebarBrand.vue?raw';

const compile = (source: string, filename: string) => {
  const { descriptor } = parse(source);
  return compileTemplate({
    source: descriptor.template!.content,
    filename,
    id: filename,
    compilerOptions: { mode: 'function' },
  });
};

const brand = compile(brandSource, 'AppBrand.vue');
const sidebar = compile(sidebarSource, 'SidebarBrand.vue');
const render = (compiled: ReturnType<typeof compile>) =>
  (new Function('Vue', compiled.code)({
    ...Vue,
    resolveComponent: (name: string) => name,
  }) as (context: Record<string, unknown>, cache: unknown[]) => VNode)({}, []);

describe('AppBrand', () => {
  it('compiles both the shared brand and its sidebar wrapper', () => {
    expect(brand.errors).toEqual([]);
    expect(sidebar.errors).toEqual([]);
  });

  it('uses the actual app icon beside the complete Lycia Player wordmark', () => {
    const root = render(brand);
    const [icon, labels] = root.children as VNode[];

    expect(icon?.type).toBe('img');
    expect(icon?.props?.src).toBe('/app.png');
    expect(icon?.props?.alt).toBe('');
    expect(icon?.props?.draggable).toBe('false');
    const names = (labels.children as VNode[])
      .map(node => node.children)
      .filter((text): text is string => typeof text === 'string');
    expect(names.map(text => text.trim())).toContain('Lycia Player');
  });

  it('reuses the shared brand without intercepting sidebar dragging', () => {
    expect(render(brand).props?.class.split(' ')).toContain('pointer-events-none');
    const root = render(sidebar);
    const children = root.children as VNode[];

    expect(root.props).toHaveProperty('data-tauri-drag-region');
    expect(children.filter(node => node.type === 'AppBrand')).toHaveLength(1);
    expect(sidebarSource).toContain("import AppBrand from './AppBrand.vue'");
    expect(sidebarSource).not.toContain('<img');
    expect(sidebarSource).not.toContain('ycia Player');
  });
});
