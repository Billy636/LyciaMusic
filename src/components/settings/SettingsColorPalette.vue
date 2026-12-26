<script setup lang="ts">
import { computed, ref } from 'vue';
import { Plus } from 'lucide-vue-next';
import { clampPercent, hsvToHex, rgbToHsv } from './colorPicker';

const props = defineProps<{ pickerId?: string; label: string; colors: string[]; value: string }>();
const emit = defineEmits<{ select: [color: string] }>();
const custom = computed(() => !props.colors.includes(props.value.toLowerCase()));
const dialog = ref<HTMLDialogElement>();
const hex = ref('');
const valid = computed(() => /^#[0-9a-f]{6}$/i.test(hex.value));
const hsv = ref({ h: 0, s: 0, v: 0 });

function syncHex() {
  if (!valid.value) return;
  const rgb = parseInt(hex.value.slice(1), 16);
  hsv.value = rgbToHsv(rgb >> 16, (rgb >> 8) & 255, rgb & 255);
}

function open() {
  hex.value = props.value;
  syncHex();
  dialog.value?.showModal();
}

function syncHsv() {
  const { h, s, v } = hsv.value;
  hex.value = hsvToHex(h, s, v);
}

function pick(event: PointerEvent) {
  const area = event.currentTarget as HTMLElement;
  if (event.type === 'pointerdown') area.setPointerCapture(event.pointerId);
  if (!area.hasPointerCapture(event.pointerId)) return;
  const rect = area.getBoundingClientRect();
  hsv.value.s = clampPercent((event.clientX - rect.left) / rect.width * 100);
  hsv.value.v = clampPercent((rect.bottom - event.clientY) / rect.height * 100);
  syncHsv();
}

function apply() {
  if (!valid.value) return;
  emit('select', hex.value.toLowerCase());
  dialog.value?.close();
}
</script>

<template>
  <div class="swatches" role="group" :aria-label="label">
    <button v-for="color in colors" :key="color" type="button" :style="{ backgroundColor: color }"
      :aria-pressed="color === value.toLowerCase()" :aria-label="label + ' ' + color"
      :title="color" @click="emit('select', color)" />
    <button :id="pickerId" type="button" class="custom" :aria-pressed="custom" :title="'自定义' + label"
      :aria-label="'自定义' + label" :style="custom ? { background: value } : undefined" @click="open">
      <Plus :size="14" :stroke-width="3" />
    </button>
  </div>
  <Teleport to="body">
    <dialog ref="dialog" :aria-label="'自定义' + label" @click.self="dialog?.close()">
      <form @submit.prevent="apply">
        <strong>自定义{{ label }}</strong>
        <div class="plane" :style="{ backgroundColor: 'hsl(' + hsv.h + ' 100% 50%)' }"
          @pointerdown.prevent="pick" @pointermove="pick">
          <i :style="{ left: hsv.s + '%', bottom: hsv.v + '%' }" />
        </div>
        <input  :value="hsv.h" type="range" min="0" max="360" aria-label="色相" @input="hsv.h = ($event.target as HTMLInputElement).valueAsNumber; syncHsv()" />
        <label>
          <span :style="{ backgroundColor: valid ? hex : value }" />
          HEX
          <input :value="hex" type="text" maxlength="7" placeholder="#RRGGBB" :aria-invalid="!valid" @input="hex = ($event.target as HTMLInputElement).value.trim(); syncHex()" />
        </label>
        <footer>
          <button type="button" @click="dialog?.close()">取消</button>
          <button type="submit" :disabled="!valid">确定</button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
.swatches { display:flex; flex-wrap:wrap; align-items:center; gap:14px; padding:5px; }
button { cursor:pointer; }
.swatches button, label span { width:22px; height:22px; border-radius:50%; border:1px solid #8884; }
.swatches button { position:relative; }
/* Keep selection independent of the global button:focus outline reset. */
.swatches button::after {
  content:'';
  position:absolute;
  inset:-5px;
  border:2px solid transparent;
  border-radius:inherit;
}
.swatches button[aria-pressed=true]::after { border-color:currentColor; }
.swatches button:focus-visible::after { outline:1px dashed currentColor; outline-offset:1px; }
.swatches button:hover { transform:scale(1.09); }
.custom { display:grid; place-items:center; background:conic-gradient(#ff6464,#ffc451,#6ad998,#599cfa,#c379f5,#ff6464); }
.custom svg { color:white; filter:drop-shadow(0 1px 2px #0009); }
dialog { position:fixed; inset:0; margin:auto; width:310px; max-width:calc(100vw - 32px); max-height:calc(100dvh - 32px); overflow:auto; border-radius:16px; background:white; color:#1f2937; box-shadow:0 14px 50px #0003; }
.dark dialog { background:#24262b; color:#fafafa; }
dialog::backdrop { background:#0005; }
form { display:grid; grid-template-columns:minmax(0,1fr); gap:16px; padding:20px; font-size:14px; }
.plane { position:relative; height:clamp(90px,30vh,160px); border-radius:8px; touch-action:none; cursor:crosshair; background-image:linear-gradient(transparent,black),linear-gradient(to right,white,transparent); }
i { position:absolute; width:14px; height:14px; border:2px solid white; border-radius:50%; box-shadow:0 0 3px black; transform:translate(-50%,50%); pointer-events:none; }
input[type=range] { appearance:none; height:12px; border-radius:10px; background:linear-gradient(to right,red,yellow,lime,cyan,blue,magenta,red); cursor:pointer; }
input[type=range]::-webkit-slider-thumb { appearance:none; width:16px; height:16px; border-radius:50%; border:3px solid white; box-shadow:0 0 4px #0008; }
label,footer { display:flex; align-items:center; gap:10px; }
input[type=text], footer button { border:1px solid #8885; padding:6px 14px; border-radius:8px; }
input[type=text] { min-width:0; flex:1; font-family:monospace; }
footer { justify-content:flex-end; }
footer button[type=submit] { background:var(--panel-surface-accent); color:white; }
.dark footer button[type=submit] { color:#111; }
footer button:disabled { opacity:.4; cursor:default; }
</style>
