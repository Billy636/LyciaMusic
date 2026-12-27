import { describe, expect, it } from 'vitest';

import lyricLine from './TaskbarLyricLine.vue?raw';
import source from './TaskbarControlWindow.vue?raw';

describe('taskbar player main window toggle', () => {
  it('uses the cover to request the shared main window visibility action', () => {
    expect(source).toContain(':title="coverTitle"');
    expect(source).toContain('@click.stop="sendAction(\'toggle-main-window\')"');
  });
});

describe('taskbar player lyrics', () => {
  it('renders a muted title above timed words and falls back when lyrics are unavailable', () => {
    expect(source).toContain('{{ songTitle }}');
    expect(source).toContain('v-else-if="currentLyric"');
    expect(lyricLine).toContain('getTaskbarLyricWordProgress(word, playbackTime)');
    expect(lyricLine).toContain('--word-progress');
    expect(source).toContain('? fallbackText : lyricFallbackText');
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
