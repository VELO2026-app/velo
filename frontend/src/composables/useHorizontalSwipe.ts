// VELO Frontend -- useHorizontalSwipe (FE-300)
//
// A horizontal swipe on an element: the handlers go on the element in the template
// (`@pointerdown`, `@pointerup`, `@pointercancel`), so nothing global is registered and
// nothing needs cleaning. The element takes `touch-action: pan-y`, so the browser keeps the
// vertical scroll and still delivers the pointer events of a sideways move.
//
//   const swipe = useHorizontalSwipe({ onSwipe: (dir) => go(dir), enabled: () => onIntro.value })
//   <div @pointerdown="swipe.onPointerdown" @pointerup="swipe.onPointerup" @pointercancel="swipe.onPointercancel">

/** Distance, in px, a swipe must cover to count. */
export const SWIPE_MIN_DISTANCE = 48

/** How much further sideways than up or down a swipe must go: a diagonal drag is a scroll. */
export const SWIPE_DOMINANCE = 1.5

/** The way a swipe turns a carousel: `next` (to the left) or `prev` (to the right). */
export type SwipeDirection = 'next' | 'prev'

/**
 * The direction of a pointer move, or `null` when it is too short or too diagonal.
 *
 * @param dx - Horizontal distance from the start (negative = to the left).
 * @param dy - Vertical distance from the start.
 * @returns `next` for a swipe to the left (the next slide), `prev` for one to the right.
 */
export function swipeDirection(dx: number, dy: number): SwipeDirection | null {
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE) return null
  if (Math.abs(dx) < SWIPE_DOMINANCE * Math.abs(dy)) return null
  return dx < 0 ? 'next' : 'prev'
}

/** What `useHorizontalSwipe` needs: the callback and an optional gate. */
export interface HorizontalSwipeOptions {
  /** Called once per swipe that counts. */
  onSwipe: (direction: SwipeDirection) => void
  /** Read on every start: false ignores the gesture (a screen that is not a carousel right now). */
  enabled?: () => boolean
}

/**
 * Pointer handlers that turn a sideways drag into `onSwipe`.
 *
 * @param options - The callback and the optional gate.
 * @returns The three handlers to put on the swiped element.
 */
export function useHorizontalSwipe(options: HorizontalSwipeOptions): {
  onPointerdown: (event: PointerEvent) => void
  onPointerup: (event: PointerEvent) => void
  onPointercancel: () => void
} {
  let start: { x: number; y: number; id: number } | null = null

  return {
    onPointerdown(event) {
      if (!event.isPrimary || options.enabled?.() === false) return
      start = { x: event.clientX, y: event.clientY, id: event.pointerId }
    },
    onPointerup(event) {
      const from = start
      start = null
      if (!from || from.id !== event.pointerId) return
      const direction = swipeDirection(event.clientX - from.x, event.clientY - from.y)
      if (direction) options.onSwipe(direction)
    },
    onPointercancel() {
      start = null
    },
  }
}
