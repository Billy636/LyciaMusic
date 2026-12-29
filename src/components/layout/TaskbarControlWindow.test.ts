import { describe, expect, it } from 'vitest';

import source from './TaskbarControlWindow.vue?raw';

describe('taskbar player main window toggle', () => {
  it('uses the cover to request the shared main window visibility action', () => {
    expect(source).toContain('aria-label="显示或收起主窗口"');
    expect(source).toContain('@click.stop="sendAction(\'toggle-main-window\')"');
  });
});

describe('taskbar player lyrics', () => {
  it('passes timed lyrics to the lyric line and provides a fallback', () => {
    expect(source).toContain('{{ songTitle }}');
    expect(source).toContain('<TaskbarLyricLine');
    expect(source).toContain(':words="currentLyric.words"');
    expect(source).toContain('lyricFallbackText');
  });

  it('keeps playback controls available on hover and keyboard focus without retaining mouse focus', () => {
    expect(source).toContain('.taskbar-player.controls-hovered .taskbar-controls');
    expect(source).toContain('.taskbar-player:has(.taskbar-control:focus-visible) .taskbar-controls');
    for (const action of ['prev-song', 'toggle-play', 'next-song']) {
      expect(source).toMatch(new RegExp(`@mousedown\\.prevent\\s+@click\\.stop="sendAction\\('${action}'\\)"`));
    }
  });

  it('uses a local clock only while visible and rejects playback ticks for another song', () => {
    expect(source).toContain('TASKBAR_PLAYER_PLAYBACK_EVENT');
    expect(source).toContain('payload.songPath !== (currentSong.value?.path ?? null)');
    expect(source).toContain('!isVisible.value || !isPlaying.value || document.hidden');
    expect(source).toContain("document.removeEventListener('visibilitychange', onDocumentVisibilityChange)");
    expect(source).not.toContain('useLyrics(');
  });
});
