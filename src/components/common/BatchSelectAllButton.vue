<script setup lang="ts">
import { ListChecks } from 'lucide-vue-next';

defineProps<{ allSelected: boolean; disabled?: boolean }>();
defineEmits<{ click: [] }>();
</script>

<template>
  <button
    type="button"
    :aria-pressed="allSelected"
    :disabled="disabled"
    class="flex items-center gap-1 whitespace-nowrap rounded bg-gray-100 px-4 py-1.5 text-sm text-gray-700 transition hover:bg-gray-200 active:scale-95 disabled:opacity-50 dark:bg-white/10 dark:text-gray-200 dark:hover:bg-white/20"
    @click="$emit('click')"
  >
    <ListChecks class="h-4 w-4" aria-hidden="true" />
    {{ allSelected ? '取消全选' : '全选' }}
  </button>
</template>
