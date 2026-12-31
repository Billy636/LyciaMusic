<script setup lang="ts">
import '@applemusic-like-lyrics/core/style.css';
import { onMainWindowExit } from '../../composables/mainWindowExit';
import { usePlayerCore } from '../../composables/playerCore';
import { onMounted, onUnmounted } from 'vue';

import { useImportedLyricsFonts } from '../../composables/useImportedLyricsFonts';
import { useSettings } from '../../features/settings/useSettings';
import MainShell from '../layout/MainShell.vue';
import StartupUpdateNotice from '../overlays/StartupUpdateNotice.vue';

const { settings } = useSettings();
let unlistenCloseRequested: (() => void) | null = null;

useImportedLyricsFonts();

onMounted(async () => {
  unlistenCloseRequested = await onMainWindowExit(
    () => settings.value.closeToTray,
    usePlayerCore().lifecycle.prepareExit,
  );
});

onUnmounted(() => {
  unlistenCloseRequested?.();
  unlistenCloseRequested = null;
});
</script>

<template>
  <MainShell />
  <StartupUpdateNotice />
</template>
