// AMLL starts scrolling after 10 px. A scroll must never become a fallback tap.
const TAP_MOVE_TOLERANCE = 10
const NATIVE_CLICK_GRACE_MS = 60

// Some WebView2 input paths report a touch as a compatibility mouse event.
// Check the event itself so a real mouse on a touchscreen PC still drags rows.
export const isDirectPointer = (event: PointerEvent & {
  sourceCapabilities?: { firesTouchEvents: boolean } | null
}) => event.pointerType !== 'mouse' || event.sourceCapabilities?.firesTouchEvents === true

const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  '[role="button"]',
  '[data-touch-click]',
].join(',')

type ActivePointer = {
  pointerId: number
  target: Element
  clientX: number
  clientY: number
  moved: boolean
}

type PendingClick = {
  target: Element
  clientX: number
  clientY: number
  timer: ReturnType<typeof setTimeout>
}

const getEventElement = (event: Event): Element | null => {
  const pathTarget = event.composedPath?.().find((item): item is Element => item instanceof Element)
  if (pathTarget) return pathTarget
  return event.target instanceof Element ? event.target : null
}

/**
 * A drag region itself must stay draggable, but real controls nested inside a
 * drag region (for example title-bar buttons) must remain tappable.
 */
const isWindowDragOnlyTarget = (target: Element) => {
  let current: Element | null = target

  while (current) {
    if (current.matches(INTERACTIVE_SELECTOR)) return false
    if (
      current.hasAttribute('data-tauri-drag-region')
      || current.hasAttribute('data-window-drag-handle')
    ) return true
    current = current.parentElement
  }

  return false
}

const targetsMatch = (nativeTarget: Element, pendingTarget: Element) =>
  nativeTarget === pendingTarget
  || nativeTarget.contains(pendingTarget)
  || pendingTarget.contains(nativeTarget)

/**
 * Windows touch hardware is not consistent: WebView2 may expose a tap as a
 * touch/pen pointer, or as a compatibility mouse pointer. Track every primary
 * pointer and synthesize a click only if WebView2 did not emit the matching
 * native click. This keeps ordinary mouse clicks native while covering both
 * classes of touch device.
 */
export const installTouchClickSupport = (root: Document = document) => {
  let activePointer: ActivePointer | null = null
  let pendingClick: PendingClick | null = null
  let swipedPointerId: number | null = null

  const clearPendingClick = () => {
    if (!pendingClick) return
    clearTimeout(pendingClick.timer)
    pendingClick = null
  }

  const cancelTap = () => {
    activePointer = null
    clearPendingClick()
  }

  const handlePointerDown = (event: PointerEvent) => {
    swipedPointerId = null
    if (event.isPrimary === false && isDirectPointer(event)) return cancelTap()
    if (event.isPrimary === false || event.button !== 0) return

    const target = getEventElement(event)
    if (!target || isWindowDragOnlyTarget(target)) return

    clearPendingClick()
    activePointer = {
      pointerId: event.pointerId,
      target,
      clientX: event.clientX,
      clientY: event.clientY,
      moved: false,
    }
  }

  const handlePointerMove = (event: PointerEvent) => {
    if (!activePointer || activePointer.pointerId !== event.pointerId) return
    if (Math.hypot(event.clientX - activePointer.clientX, event.clientY - activePointer.clientY) > TAP_MOVE_TOLERANCE) {
      activePointer.moved = true
    }
  }

  const handlePointerUp = (event: PointerEvent) => {
    if (!activePointer || activePointer.pointerId !== event.pointerId) return

    const pointer = activePointer
    activePointer = null
    if (pointer.moved || Math.hypot(event.clientX - pointer.clientX, event.clientY - pointer.clientY) > TAP_MOVE_TOLERANCE) {
      if (isDirectPointer(event)) swipedPointerId = event.pointerId
      return
    }
    if (!pointer.target.isConnected || pointer.target.closest(':disabled')) return

    clearPendingClick()
    const clientX = event.clientX
    const clientY = event.clientY
    const timer = setTimeout(() => {
      pendingClick = null
      pointer.target.dispatchEvent(new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX,
        clientY,
        detail: 1,
      }))
    }, NATIVE_CLICK_GRACE_MS)

    pendingClick = { target: pointer.target, clientX, clientY, timer }
  }

  const handlePointerCancel = (event: PointerEvent) => {
    if (activePointer?.pointerId === event.pointerId) activePointer = null
  }

  const handleScroll = (event: Event) => {
    if (!activePointer && !pendingClick) return
    const scroller = event.target
    if (!(scroller instanceof Node)) return
    if (activePointer && scroller.contains(activePointer.target)) activePointer.moved = true
    if (pendingClick && scroller.contains(pendingClick.target)) clearPendingClick()
  }

  const handleNativeClick = (event: MouseEvent) => {
    // Edge can still send a native click for a short swipe below its pan threshold.
    if (swipedPointerId !== null && event instanceof PointerEvent
      && event.pointerId === swipedPointerId && event.detail > 0) {
      swipedPointerId = null
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (!pendingClick) return

    const target = getEventElement(event)
    if (!target || !targetsMatch(target, pendingClick.target)) return

    const closeToTap = event.clientX === 0 && event.clientY === 0
      || Math.hypot(event.clientX - pendingClick.clientX, event.clientY - pendingClick.clientY) <= TAP_MOVE_TOLERANCE
    if (closeToTap) clearPendingClick()
  }

  root.addEventListener('contextmenu', cancelTap, true)
  root.addEventListener('scroll', handleScroll, true)
  root.addEventListener('pointerdown', handlePointerDown, true)
  root.addEventListener('pointermove', handlePointerMove, true)
  root.addEventListener('pointerup', handlePointerUp, true)
  root.addEventListener('pointercancel', handlePointerCancel, true)
  root.addEventListener('click', handleNativeClick, true)

  return () => {
    cancelTap()
    root.removeEventListener('contextmenu', cancelTap, true)
    root.removeEventListener('scroll', handleScroll, true)
    root.removeEventListener('pointerdown', handlePointerDown, true)
    root.removeEventListener('pointermove', handlePointerMove, true)
    root.removeEventListener('pointerup', handlePointerUp, true)
    root.removeEventListener('pointercancel', handlePointerCancel, true)
    root.removeEventListener('click', handleNativeClick, true)
  }
}
