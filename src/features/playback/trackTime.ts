import type { Song } from '../../types';

export function trackDurationMs(song: Song) {
  const start = song.cue_start_offset ?? 0;
  const end = song.cue_end_offset;
  if (song.cue_source_path && end != null && end > start) return end - start;
  return Math.round(song.duration * 1000);
}

export function clampTrackTime(seconds: number | undefined, durationMs: number) {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return 0;
  return durationMs > 0 ? Math.min(seconds, durationMs / 1000) : seconds;
}
