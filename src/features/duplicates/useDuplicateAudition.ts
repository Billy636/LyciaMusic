import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue';
import { usePlayerCore } from '../../composables/playerCore';
import { useToast } from '../../composables/toast';
import type { TauriCommandMap } from '../../services/tauri/contracts';
import { tauriInvoke } from '../../services/tauri/invoke';
import { usePlaybackStore } from '../playback/store';
import { useSettingsStore } from '../settings/store';
import type { DuplicateSong } from './types';

type Request = TauriCommandMap['duplicate_audition']['payload']['request'];
const send = (request: Request) => tauriInvoke('duplicate_audition', { request });

export function useDuplicateAudition() {
  const playback = usePlaybackStore();
  const settings = useSettingsStore();
  const { showToast } = useToast();
  const currentPath = ref<string>();
  const playingPath = ref<string>();
  const position = ref(0);
  const duration = ref(0);
  const switching = ref(false);
  const auditioning = computed(() => !!currentPath.value);
  let resume: { path: string | null; id: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  let generation = 0;

  // Serialize transport changes so leaving the page or confirming a file
  // operation also waits for an in-flight decoder open to finish.
  function enqueue(task: () => Promise<void>) {
    clearTimeout(timer);
    const id = ++generation;
    switching.value = true;
    pending = pending.then(async () => {
      try {
        await task();
      } catch (error) {
        showToast(`试听失败：${error instanceof Error ? error.message : String(error)}`, 'error');
        await close();
      } finally {
        if (generation === id) {
          switching.value = false;
          if (playingPath.value) poll(id);
        }
      }
    });
    return pending;
  }

  async function close() {
    if (currentPath.value) {
      try { await send({ action: 'stop' }); }
      catch { showToast('无法确认试听已停止，请检查播放状态', 'error'); }
    }
    currentPath.value = playingPath.value = undefined;
    duration.value = position.value = 0;
    const previous = resume;
    resume = undefined;
    if (previous && !playback.isPlaying && playback.currentPlaybackId === previous.id
      && playback.currentSongPath === previous.path) {
      await usePlayerCore().playbackDomain.togglePlay();
    }
  }

  function stopAudition() {
    return enqueue(close);
  }

  function poll(id: number) {
    timer = setTimeout(async () => {
      try {
        const status = await send({ action: 'status' });
        if (id !== generation) return;
        if (status.finished) return void stopAudition();
        position.value = status.position;
        poll(id);
      } catch {
        if (id === generation) void stopAudition();
      }
    }, 200);
  }

  async function change(request: Request) {
    const status = await send(request);
    if (status.finished) return close();
    position.value = status.position;
    playingPath.value = status.playing ? currentPath.value : undefined;
  }

  function audition(song: DuplicateSong) {
    return enqueue(async () => {
      if (settings.settings.audio.outputMode === 'wasapiExclusive') {
        showToast('请先在音频输出中切换到共享模式再试听', 'info');
        return;
      }
      if (currentPath.value === song.path) {
        return change({ action: playingPath.value ? 'pause' : 'resume' });
      }
      if (playback.isPlaying) {
        resume = { path: playback.currentSongPath, id: playback.currentPlaybackId };
        await usePlayerCore().playbackDomain.pauseSong();
      }
      currentPath.value = song.path;
      duration.value = song.duration;
      const restart = song.duration > 0 && position.value >= song.duration;
      await change({ action: 'play', path: song.path, position: restart ? 0 : undefined });
    });
  }

  function seekTo(seconds: number) {
    return enqueue(async () => {
      if (!currentPath.value || !Number.isFinite(seconds)) return;
      await change({
        action: 'play', path: currentPath.value, paused: !playingPath.value,
        position: Math.min(duration.value, Math.max(0, seconds)),
      });
    });
  }

  watch(() => [playback.isPlaying, playback.currentPlaybackId, playback.currentSongPath, playback.seekRevision] as const,
    ([playing, id, path, seek], [, oldId, oldPath, oldSeek]) => {
      if (!playing && oldId === id && oldPath === path && oldSeek === seek) return;
      if (!currentPath.value && !resume) return;
      resume = undefined;
      void stopAudition();
    }, { flush: 'sync' });
  onDeactivated(stopAudition);
  onBeforeUnmount(stopAudition);
  return { playingPath, switching, audition, stopAudition, auditioning, position, seekTo, duration, currentPath };
}
