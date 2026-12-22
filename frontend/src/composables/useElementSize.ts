// =============================================================================
// VELO Frontend -- useElementSize: an element's size, kept live (FE-197)
// =============================================================================

import { onScopeDispose, readonly, ref, watch, type Ref } from 'vue'

/**
 * The content size of an element in px, kept live with ResizeObserver while
 * the calling scope exists. Zeros before the element is there and where the
 * browser has no observer.
 */
export function useElementSize(
  element: Ref<HTMLElement | null>,
): Readonly<Ref<{ readonly width: number; readonly height: number }>> {
  const size = ref({ width: 0, height: 0 })
  if (typeof ResizeObserver === 'undefined') return readonly(size)
  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return
    const { width, height } = entry.contentRect
    size.value = { width, height }
  })
  watch(
    element,
    (next, old) => {
      if (old) observer.unobserve(old)
      if (next) observer.observe(next)
    },
    { immediate: true, flush: 'post' },
  )
  onScopeDispose(() => observer.disconnect())
  return readonly(size)
}
