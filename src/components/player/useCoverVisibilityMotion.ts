import { nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';

const DURATION = 560;

// AMLL already virtualizes its lines. The light renderer keeps the entire song
// mounted, so only copy the rows in its viewport, including their word masks.
function copyVisibleContent(frame: HTMLElement) {
  const stack = frame.querySelector<HTMLElement>('.light-lyrics-stack');
  if (!stack?.parentElement) return frame.cloneNode(true) as HTMLElement;

  const viewport = stack.parentElement.getBoundingClientRect();
  const copy = (element: Element): HTMLElement => {
    if (!element.contains(stack)) return element.cloneNode(true) as HTMLElement;
    const shell = element.cloneNode(false) as HTMLElement;
    if (element !== stack) {
      for (const child of element.children) shell.append(copy(child));
      return shell;
    }
    shell.style.paddingBlock = '0';
    for (const line of stack.children) {
      const rect = line.getBoundingClientRect();
      if (rect.bottom <= viewport.top) continue;
      if (rect.top >= viewport.bottom) break;
      if (!shell.childElementCount) {
        const offset = rect.top + (rect.height - line.clientHeight) / 2 - viewport.top;
        shell.style.transform = `translateY(${offset}px)`;
      }
      shell.append(line.cloneNode(true));
    }
    return shell;
  };
  return copy(frame);
}

export function useCoverVisibilityMotion(
  visible: Ref<boolean>,
  active: () => boolean,
  readAnchor: () => number,
) {
  const contentFrame = ref<HTMLElement | null>(null);
  const switchingCover = ref(false);
  let stop: (() => void) | undefined;

  watch([visible, active], async ([show, open], [wasShown, wasOpen]) => {
    const frame = contentFrame.value;
    const column = frame?.parentElement;
    if (show === wasShown || !open || !wasOpen || !frame || !column || document.hidden
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      stop?.();
      return;
    }

    // Measure the current visual position before cancelling a previous move.
    // Vue lays out the new width once, so long lines don't rewrap every frame.
    const from = frame.getBoundingClientRect();
    const anchor = readAnchor();
    const previous = from.width > 0 && !switchingCover.value ? copyVisibleContent(frame) : null;
    stop?.();
    switchingCover.value = true;
    const animations: Animation[] = [];
    const finish = () => {
      if (stop !== finish) return;
      clearTimeout(deadline);
      animations.forEach(animation => animation.cancel());
      previous?.remove();
      switchingCover.value = false;
      stop = undefined;
    };
    // Hidden WebViews can stop advancing the animation timeline.
    const deadline = setTimeout(finish, DURATION + 100);
    stop = finish;
    await nextTick();
    if (stop !== finish || !from.width) return;

    const to = frame.getBoundingClientRect();
    const dx = from.left - to.left + (from.width - to.width) * anchor;
    const previousLeft = from.left - dx - column.getBoundingClientRect().left;
    const motion = column.animate([{ translate: `${dx}px` }, { translate: '0px' }], {
      duration: DURATION,
      easing: show ? 'cubic-bezier(.22,.62,.2,1)' : 'cubic-bezier(.34,0,.16,1)',
    });
    animations.push(motion);
    motion.onfinish = finish;

    // Dissolve the old line breaks into the live renderer on the same moving
    // layer. The inert copy owns no Vue instance, events or playback clock.
    if (previous) {
      previous.inert = true;
      previous.setAttribute('aria-hidden', 'true');
      Object.assign(previous.style, {
        position: 'absolute', width: `${from.width}px`, top: '0',
        left: `${previousLeft}px`, mixBlendMode: 'plus-lighter',
      });
      column.append(previous);
      const fade = previous.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 210, easing: 'ease-in-out', fill: 'forwards',
      });
      fade.onfinish = () => previous.remove();
      animations.push(fade, frame.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 210, easing: 'ease-in-out', fill: 'backwards',
      }));
    }
  });

  onBeforeUnmount(() => stop?.());
  return { contentFrame, switchingCover };
}
