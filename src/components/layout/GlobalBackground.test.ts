import { describe, expect, it } from 'vitest';

import source from './GlobalBackground.vue?raw';

describe('GlobalBackground low power rendering', () => {
  it('freezes dynamic background work while main window rendering is low power', () => {
    expect(source).toContain('useRenderingPower');
    expect(source).toContain('showPlayerDetail.value || isMainWindowLowPower.value');
    expect(source).toContain('global-background--low-power');
    expect(source).toContain('animation-play-state: paused !important;');
    expect(source).toContain(':paused="reduceDynamicEffects"');
  });

  it('only resets customMediaReady when displayPath or mediaType changes', () => {
    expect(source).toContain('const isPathChanged =');
    expect(source).toContain('if (isPathChanged) {');
    expect(source).toContain('customMediaReady.value = false;');
  });
});
