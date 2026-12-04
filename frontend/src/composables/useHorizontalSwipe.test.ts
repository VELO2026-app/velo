// =============================================================================
// VELO Frontend -- useHorizontalSwipe tests (FE-300)
// =============================================================================

import { describe, it, expect, vi } from 'vitest'
import {
  swipeDirection,
  useHorizontalSwipe,
  SWIPE_MIN_DISTANCE,
  type SwipeDirection,
} from '@/composables/useHorizontalSwipe'

/** A pointer event as the handlers read it. */
function pointer(x: number, y: number, extra: Partial<PointerEvent> = {}): PointerEvent {
  return { clientX: x, clientY: y, pointerId: 1, isPrimary: true, ...extra } as PointerEvent
}

describe('swipeDirection', () => {
  it.each<[string, number, number, SwipeDirection | null]>([
    ['a long move to the left is the next slide', -80, 5, 'next'],
    ['a long move to the right is the previous slide', 80, -5, 'prev'],
    ['a move shorter than the minimum is a tap or a jitter', SWIPE_MIN_DISTANCE - 1, 0, null],
    ['the minimum itself counts', -SWIPE_MIN_DISTANCE, 0, 'next'],
    ['a diagonal drag is a scroll', 60, 55, null],
    ['a mostly sideways drag with some slope still counts', -90, 40, 'next'],
  ])('%s', (_name, dx, dy, expected) => {
    expect(swipeDirection(dx, dy)).toBe(expected)
  })
})

describe('useHorizontalSwipe', () => {
  it('reports a swipe once, from the pointer down to the pointer up', () => {
    const onSwipe = vi.fn()
    const swipe = useHorizontalSwipe({ onSwipe })

    swipe.onPointerdown(pointer(200, 100))
    swipe.onPointerup(pointer(100, 104))
    swipe.onPointerup(pointer(0, 104)) // no new start: nothing

    expect(onSwipe).toHaveBeenCalledTimes(1)
    expect(onSwipe).toHaveBeenCalledWith('next')
  })

  it('a cancelled gesture (the browser took it for a scroll) reports nothing', () => {
    const onSwipe = vi.fn()
    const swipe = useHorizontalSwipe({ onSwipe })

    swipe.onPointerdown(pointer(200, 100))
    swipe.onPointercancel()
    swipe.onPointerup(pointer(100, 100))

    expect(onSwipe).not.toHaveBeenCalled()
  })

  it('ignores a second finger and an up from another pointer', () => {
    const onSwipe = vi.fn()
    const swipe = useHorizontalSwipe({ onSwipe })

    swipe.onPointerdown(pointer(200, 100, { isPrimary: false }))
    swipe.onPointerup(pointer(100, 100))
    swipe.onPointerdown(pointer(200, 100))
    swipe.onPointerup(pointer(100, 100, { pointerId: 2 }))

    expect(onSwipe).not.toHaveBeenCalled()
  })

  it('a disabled gate swallows the gesture, an enabled one lets it through', () => {
    const onSwipe = vi.fn()
    let enabled = false
    const swipe = useHorizontalSwipe({ onSwipe, enabled: () => enabled })

    swipe.onPointerdown(pointer(200, 100))
    swipe.onPointerup(pointer(100, 100))
    expect(onSwipe).not.toHaveBeenCalled()

    enabled = true
    swipe.onPointerdown(pointer(100, 100))
    swipe.onPointerup(pointer(200, 100))
    expect(onSwipe).toHaveBeenCalledWith('prev')
  })
})
