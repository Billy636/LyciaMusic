import {
  TASKBAR_PLAYER_MIN_LEFT_OFFSET,
  TASKBAR_PLAYER_PANEL_HEIGHT,
  type RectPhysical,
  type TaskbarTrayGeometry,
} from './shared';

export interface TaskbarHorizontalPosition {
  /** 可拖动的左边界（底栏最左端）。 */
  minX: number;
  /** 可拖动的右边界（窗口贴右端时的左边缘）。 */
  maxX: number;
  /** 默认停靠位置：底栏最左端。 */
  baseX: number;
  y: number;
  height: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function isValidRect(rect: RectPhysical) {
  return [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)
    && rect.right > rect.left && rect.bottom > rect.top;
}

// Rust reports the player window's scale, which may still belong to a different
// monitor during a DPI transition. The native taskbar geometry belongs to primary.
export function resolveTaskbarPositionScaleFactor(
  geometry: TaskbarTrayGeometry,
  primaryScaleFactor?: number,
) {
  if (typeof primaryScaleFactor === 'number' && Number.isFinite(primaryScaleFactor) && primaryScaleFactor > 0) {
    return primaryScaleFactor;
  }
  return Number.isFinite(geometry.scale_factor) && geometry.scale_factor > 0
    ? geometry.scale_factor : 1;
}

// All values returned here use logical pixels. Sharing this calculation keeps
// manual dragging, automatic positioning and the settings alignment action alike.
export function resolveTaskbarHorizontalPosition(
  geometry: TaskbarTrayGeometry,
  width: number,
  scaleFactor: number,
): TaskbarHorizontalPosition | null {
  const physical = geometry.taskbar_rect_physical;
  if (!isValidRect(physical) || !Number.isFinite(width) || width <= 0
    || !Number.isFinite(scaleFactor) || scaleFactor <= 0) return null;

  const left = physical.left / scaleFactor;
  const top = physical.top / scaleFactor;
  const right = physical.right / scaleFactor;
  const bottom = physical.bottom / scaleFactor;
  if (right - left <= bottom - top) return null;

  const minX = Math.ceil(left);
  const rightBound = Math.max(minX, Math.floor(right - width));

  // Keep fractional DIPs until the final conversion back to physical pixels.
  return {
    minX,
    maxX: rightBound,
    baseX: minX,
    y: top,
    height: bottom - top,
  };
}

/** 偏移量表示窗口左边缘相对底栏最左端的距离。
 * 下限允许把窗口完全缩进桌面左边界（TASKBAR_PLAYER_MIN_LEFT_OFFSET）；
 * margin 仅放大右侧上限，允许往右藏边。 */
export function clampTaskbarLeftOffset(
  offset: number,
  position: TaskbarHorizontalPosition,
  margin = 0,
) {
  const safeOffset = Number.isFinite(offset) ? Math.round(offset) : 0;
  const screenLimit = Math.max(0, Math.floor(position.maxX - position.minX) + margin);
  return clamp(safeOffset, TASKBAR_PLAYER_MIN_LEFT_OFFSET, screenLimit);
}

/** 当前屏幕工作区的逻辑纵向边界（不含任务栏）。 */
export interface TaskbarWorkAreaBounds {
  top: number;
  bottom: number;
}

// 播控条是固定锚点。下方放不下时选空间较大的一侧，必要时只压缩面板。
export function resolveTaskbarPanelLayout(
  anchorY: number,
  barHeight: number,
  workArea: TaskbarWorkAreaBounds | null,
  scale: number,
) {
  if (!workArea) return { above: anchorY >= TASKBAR_PLAYER_PANEL_HEIGHT, height: TASKBAR_PLAYER_PANEL_HEIGHT };
  const up = Math.round((anchorY - workArea.top) * scale);
  const down = Math.round((workArea.bottom - anchorY - barHeight) * scale);
  const full = Math.round(TASKBAR_PLAYER_PANEL_HEIGHT * scale);
  const above = down < full && up > down;
  return { above, height: clamp(above ? up : down, 0, full) / scale };
}
