import { watch } from 'vue';
import { useLibraryStore } from '../features/library/store';
import { usePlaybackStore } from '../features/playback/store';
import { useSettingsStore } from '../features/settings/store';
import { playbackApi } from '../services/tauri/playbackApi';
import type { Song } from '../types';
import { isRemoteSong } from '../utils/remoteSong';
import type { PlaySongOptions } from './playerPlayback';

export interface CrossfadeQueue {
  peekNextSong: () => Promise<Song | undefined>;
  takeCrossfadeTarget: (path: string) => PlaySongOptions | undefined;
}

interface Preparation {
  playbackId: number;
  requested: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

const isLocalTrack = (song: Song) => !song.cue_source_path && !isRemoteSong(song);
const PREPARE_AHEAD_MS = 2500;
const MIN_OVERLAP_MS = 250;

export function createPlayerCrossfade(
  queue: CrossfadeQueue,
  play: (song: Song, options: PlaySongOptions) => Promise<void>,
  resolveSong?: (song: Song) => Promise<Song>,
) {
  const playback = usePlaybackStore();
  const library = useLibraryStore();
  const settings = useSettingsStore();
  let pending: Preparation | undefined;

  const cancel = () => {
    const old = pending;
    pending = undefined;
    if (!old) return;
    clearTimeout(old.timer);
    if (old.requested) {
      void playbackApi.prepareCrossfade({ path: '', fromPlaybackId: old.playbackId }).catch(() => {});
    }
  };

  const stopWatch = watch([
    () => settings.settings.audio.crossfadeEnabled,
    () => settings.settings.audio.crossfadeSeconds,
    () => settings.settings.audio.outputMode,
    () => settings.settings.audio.volumeBalance?.enabled,
    () => settings.settings.audio.volumeBalance?.gainOffsetDb,
    () => settings.settings.audio.volumeBalance?.preventClipping,
    () => playback.playMode,
    () => playback.playQueuePaths,
    () => playback.playQueuePaths.length ? null : library.sourceSongPaths,
    () => playback.tempQueuePaths[0],
    () => playback.currentSong?.path,
  ], cancel);

  const prepare = async (job: Preparation, durationMs: number, overlapMs: number) => {
    const candidate = await queue.peekNextSong();
    if (pending !== job || !candidate || !isLocalTrack(candidate)) return;
    const next = resolveSong ? await resolveSong({ ...candidate }) : candidate;
    if (pending !== job || !isLocalTrack(next) || !(next.duration > 0)) return;

    // Leave at least half of a short track free for its other boundary.
    overlapMs = Math.min(overlapMs, next.duration * 500);
    if (overlapMs < MIN_OVERLAP_MS) return;
    const balance = settings.settings.audio.volumeBalance;
    job.requested = true;
    const ready = await playbackApi.prepareCrossfade({
      path: next.path,
      fromPlaybackId: job.playbackId,
      songId: next.id,
      volumeBalanceEnabled: balance?.enabled,
      gainOffsetDb: balance?.gainOffsetDb,
      preventClipping: balance?.preventClipping,
    });
    if (!ready || pending !== job) return;

    const handoff = async () => {
      // Wall time can drift during buffering. Only the decoded media clock
      // may trigger an early handoff, never a projected UI position.
      const position = await playbackApi.getPlaybackProgress().catch(() => NaN);
      if (pending !== job || playback.currentPlaybackId !== job.playbackId || !playback.isPlaying) return;
      const remaining = durationMs - position * 1000;
      if (!Number.isFinite(remaining) || remaining < MIN_OVERLAP_MS) return;
      if (remaining > overlapMs + 10) {
        job.timer = setTimeout(() => void handoff(), Math.min(1000, remaining - overlapMs));
        return;
      }

      const options = queue.takeCrossfadeTarget(next.path);
      if (!options) {
        cancel();
        return;
      }
      // This is the only place that consumes the candidate. No further await
      // before play() marks the old playback ID obsolete and sends the command.
      pending = undefined;
      await play(next, {
        ...options,
        crossfade: { fromPlaybackId: job.playbackId, crossfadeMs: Math.round(Math.min(overlapMs, remaining)) },
      });
    };
    await handoff();
  };

  const update = (durationMs: number) => {
    const audio = settings.settings.audio;
    if (pending || !audio.crossfadeEnabled || audio.outputMode !== 'shared'
      || playback.playMode === 1 || !playback.currentSong || !isLocalTrack(playback.currentSong)
      || !playback.isSongLoaded || !playback.isPlaying || !playback.currentPlaybackId) return;
    const overlapMs = Math.min((audio.crossfadeSeconds ?? 5) * 1000, durationMs / 2);
    if (!(overlapMs >= MIN_OVERLAP_MS) || durationMs - playback.currentTime * 1000 > overlapMs + PREPARE_AHEAD_MS) return;
    pending = { playbackId: playback.currentPlaybackId, requested: false };
    // One attempt per track/queue revision. On failure the normal EOF path
    // still owns auto-next, with its original error handling.
    void prepare(pending, durationMs, overlapMs).catch(() => {});
  };

  return { update, cancel, dispose: () => { stopWatch(); cancel(); } };
}
