import { computed, shallowRef, watch, type Ref } from 'vue';
import { extractCoverColorProfile, type CoverColorProfile } from '../../composables/colorExtraction';
import { useRenderingPower } from '../../composables/renderingPower';
import { useThemeSettings } from '../../composables/useThemeSettings';
import { usePlaybackStore } from '../../features/playback/store';
import { normalizePlayerBackgroundSettings } from '../../features/settings/playerBackground';

export const ARTWORK_FADE_MS = 360;

export interface ImmersiveArtwork {
  path: string;
  src: string;
  profile?: CoverColorProfile;
  initial: boolean;
}

export function usePlayerBackgroundSource() {
  const playback = usePlaybackStore();
  const { theme } = useThemeSettings();
  const playerBackground = computed(() => normalizePlayerBackgroundSettings(theme.value));
  const usesMistBackground = computed(() => theme.value.dynamicBgType === 'mist'
    && theme.value.mode !== 'custom' && theme.value.windowMaterial === 'none');
  const coverPending = computed(() => Boolean(playback.currentSong && playback.currentCoverPath
    && playback.currentCoverPath !== playback.currentSong.path
    && playback.currentCoverPath !== playback.currentSong.cue_source_path));
  const matchingCoverSrc = computed(() => playback.currentSong && playback.currentCoverPath && !coverPending.value
    ? playback.currentCover : '');
  return { playerBackground, usesMistBackground, coverPending, matchingCoverSrc };
}

// Publish one snapshot for the two sides. The full-resolution image can load
// independently without ever holding up a song change or recoloring the page.
export function useImmersiveArtwork(active: Ref<boolean>) {
  const playback = usePlaybackStore();
  const { isMainWindowLowPower } = useRenderingPower();
  const { playerBackground, usesMistBackground, coverPending, matchingCoverSrc } = usePlayerBackgroundSource();
  const artwork = shallowRef<ImmersiveArtwork | null>(null);
  const needsProfile = computed(() => {
    const { playerBackgroundMode: mode, playerBackgroundPalette: palette } = playerBackground.value;
    return mode === 'gradient' || mode === 'soft' ? palette === 'cover' : mode === 'original' && usesMistBackground.value;
  });

  const request = computed(() => active.value && !isMainWindowLowPower.value ? {
    path: playback.currentSong?.path ?? '',
    src: matchingCoverSrc.value,
    pending: coverPending.value,
    sample: needsProfile.value,
  } : null);

  watch([active, request], async ([open, next], _, onCleanup) => {
    if (!open) {
      artwork.value = null;
      return;
    }
    // Hold the visible scene while minimized or while the player still exposes
    // the previous track's thumbnail. A confirmed missing cover clears it.
    if (!next || (next.pending && artwork.value)) return;
    let stale = false;
    onCleanup(() => { stale = true; });
    const { path, src } = next;
    const profile = next.sample ? await extractCoverColorProfile(src).catch(() => ({ colors: [] })) : undefined;
    if (!stale) artwork.value = { path, src, profile, initial: !artwork.value };
  }, { immediate: true });

  return artwork;
}
