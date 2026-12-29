import { describe, expect, it } from 'vitest';
import { migrateFooterSettings } from '../../features/settings/footer';

describe('PlayerFooter pin state', () => {
  it('keeps the existing main and detail pin preferences independent', () => {
    const saved = new Map([['footer_pinned_main', 'false'], ['footer_pinned_detail', 'true']]);
    const { behavior } = migrateFooterSettings(key => saved.get(key) ?? null, true);
    expect(behavior.main.autoHide).toBe(true);
    expect(behavior.detail.autoHide).toBe(false);
  });
});
