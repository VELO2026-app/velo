// =============================================================================
// VELO Frontend -- usePageRestored (FE-281)
// =============================================================================
//
// `pageshow` with `persisted` is the browser saying "this page came back from
// its back/forward cache"; a first load fires `pageshow` too, with
// `persisted` false, and must not run the handler.
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { usePageRestored } from './usePageRestored'

let wrapper: VueWrapper | null = null

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

/** `pageshow` as a browser fires it: `persisted` says whether the page came from the cache. */
function pageShow(persisted: boolean): void {
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }))
}

function mountWith(handler: () => void): VueWrapper {
  wrapper = mount(
    defineComponent({
      setup() {
        usePageRestored(handler)
        return () => null
      },
    }),
  )
  return wrapper
}

describe('usePageRestored', () => {
  it('runs the handler when the page is restored from the cache, each time', () => {
    const handler = vi.fn()
    mountWith(handler)
    pageShow(true)
    pageShow(true)
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it('does not run it on an ordinary pageshow (a first load)', () => {
    const handler = vi.fn()
    mountWith(handler)
    pageShow(false)
    expect(handler).not.toHaveBeenCalled()
  })

  it('stops listening when the screen goes away', () => {
    const handler = vi.fn()
    mountWith(handler).unmount()
    wrapper = null
    pageShow(true)
    expect(handler).not.toHaveBeenCalled()
  })
})
