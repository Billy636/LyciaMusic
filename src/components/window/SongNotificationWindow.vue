<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event';
import SongNotificationCard from './SongNotificationCard.vue';
import { MAIN_WINDOW_LABEL } from '../../windowLabels';
import {
  SONG_NOTIFICATION_DISMISSED_EVENT,
  SONG_NOTIFICATION_PRESENTED_EVENT,
  SONG_NOTIFICATION_READY_EVENT,
  SONG_NOTIFICATION_STATE_EVENT,
  type SongNotificationStatePayload,
} from '../../features/songNotification/shared';

const FADE_DURATION_MS = 160;
const notification = shallowRef<SongNotificationStatePayload | null>(null);
const visible = ref(false);
let mounted = true;
let generation = 0;
let dismissedId: number | null = null;
let unlistenState: UnlistenFn | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimers() {
  if (expiryTimer !== null) clearTimeout(expiryTimer);
  if (dismissTimer !== null) clearTimeout(dismissTimer);
  expiryTimer = null;
  dismissTimer = null;
}

function dismiss(id = notification.value?.id) {
  if (id === undefined || notification.value?.id !== id || dismissedId === id) return;
  clearTimers();
  const revision = ++generation;
  dismissedId = id;
  visible.value = false;
  dismissTimer = setTimeout(() => {
    dismissTimer = null;
    if (!mounted || revision !== generation || notification.value?.id !== id) return;
    void emitTo(MAIN_WINDOW_LABEL, SONG_NOTIFICATION_DISMISSED_EVENT, { id })
      .catch(error => console.error('Failed to dismiss song notification:', error));
  }, FADE_DURATION_MS);
}

async function present(payload: SongNotificationStatePayload) {
  const previous = notification.value;
  if (!mounted || (previous && payload.id < previous.id)) return;

  document.documentElement.classList.toggle('dark', payload.isDarkTheme);
  if (previous?.id === payload.id) {
    notification.value = { ...payload, expiresAt: previous.expiresAt };
    return;
  }

  clearTimers();
  const revision = ++generation;
  dismissedId = null;
  notification.value = payload;
  visible.value = true;
  expiryTimer = setTimeout(() => dismiss(payload.id), Math.max(0, payload.expiresAt - Date.now()));

  await nextTick();
  // Hidden native windows can pause animation frames, so preparation stays bounded.
  await new Promise<void>(resolve => {
    const fallback = setTimeout(resolve, 48);
    requestAnimationFrame(() => {
      clearTimeout(fallback);
      resolve();
    });
  });
  if (!mounted || revision !== generation || !visible.value) return;
  await emitTo(MAIN_WINDOW_LABEL, SONG_NOTIFICATION_PRESENTED_EVENT, { id: payload.id });
}

onMounted(async () => {
  try {
    const unlisten = await listen<SongNotificationStatePayload>(SONG_NOTIFICATION_STATE_EVENT, event => {
      void present(event.payload).catch(error => console.error('Failed to present song notification:', error));
    });
    if (!mounted) {
      unlisten();
      return;
    }
    unlistenState = unlisten;
    await emitTo(MAIN_WINDOW_LABEL, SONG_NOTIFICATION_READY_EVENT);
  } catch (error) {
    console.error('Failed to initialize song notification:', error);
  }
});

onBeforeUnmount(() => {
  mounted = false;
  generation++;
  clearTimers();
  unlistenState?.();
});
</script>

<template>
  <div class="notification-window" :class="{ visible, preview: notification?.mode === 'upcoming' || notification?.mode === 'hover' }" role="status" :aria-hidden="!visible">
    <SongNotificationCard v-if="notification" :key="notification.id" :card="notification.style"
      :title="notification.title" :artist="notification.artist" :cover="notification.coverUrl"
      :mode="notification.mode" :hint="notification.hint"
      @close="dismiss()" />
  </div>
</template>

<style scoped>
.notification-window { width: 100vw; height: 100vh; opacity: 0; transition: opacity 160ms; }
.visible { opacity: 1; }
.visible.preview { transition: none; }
</style>
