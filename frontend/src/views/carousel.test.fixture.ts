// =============================================================================
// VELO Frontend -- onboarding carousel gestures for screen tests (FE-300)
// =============================================================================
// Both onboarding screens turn their slides by a swipe and by the dots slider.

import { nextTick } from 'vue'

async function flush(): Promise<void> {
  for (let i = 0; i < 3; i++) await nextTick()
}

/**
 * The dots as the one slider control the slides are turned with.
 *
 * @param root - The mounted screen.
 * @returns The slider element; throws when the dots are not a control.
 */
export function dotsSlider(root: ParentNode | null): HTMLElement {
  const el = root?.querySelector<HTMLElement>('[role="slider"]')
  if (!el) throw new Error('the dots are not an interactive slider')
  return el
}

/**
 * A key pressed on the dots.
 *
 * @param root - The mounted screen.
 * @param key - The `KeyboardEvent.key`.
 */
export async function pressOnDots(root: ParentNode | null, key: string): Promise<void> {
  dotsSlider(root).dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  )
  await flush()
}

/** One pointer event of the finger that swipes. */
function point(target: Element, type: string, x: number): void {
  target.dispatchEvent(
    Object.assign(new Event(type, { bubbles: true }), {
      clientX: x,
      clientY: 100,
      pointerId: 1,
      isPrimary: true,
    }),
  )
}

/**
 * A sideways drag as the pointer events of one finger.
 *
 * @param target - The slide.
 * @param fromX - Where the finger goes down.
 * @param toX - Where it comes up.
 * @param leaves - The pointer leaves the slide in between (a mouse dragged outside).
 */
export async function swipe(
  target: Element | null,
  fromX: number,
  toX: number,
  { leaves = false }: { leaves?: boolean } = {},
): Promise<void> {
  if (!target) throw new Error('nothing to swipe on')
  point(target, 'pointerdown', fromX)
  if (leaves) target.dispatchEvent(new Event('pointerleave'))
  point(target, 'pointerup', toX)
  await flush()
}
