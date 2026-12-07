// =============================================================================
// VELO Frontend -- a screen whose code did not load (FE-362)
// =============================================================================
//
// The screens are lazy routes. When a chunk of one (or a chunk it imports) fails,
// the navigation is dropped, and WebKit keeps refusing the file
// (platform/chunk-reload.ts). So:
//
//   a navigation inside the app -> the screen that was asked for is loaded as a
//     new page, the build's files asked for again first: the person lands where
//     they tapped, on the current build. Only when the server answers; otherwise
//     the app stays and says so;
//   the first navigation of a page -> one silent reload (the same window as
//     every reload nobody asked for), then the "try again" screen.
//
// No loop: a new page's own failure is a first navigation, and those are
// bounded by the window. App.vue reads the two refs.
// =============================================================================

import { ref } from 'vue'
import {
  isNavigationFailure,
  NavigationFailureType,
  START_LOCATION,
  type RouteLocationNormalized,
  type Router,
} from 'vue-router'
import {
  chunkNavigation,
  hostChunkPage,
  takeChunkError,
  type ChunkPage,
} from '@/platform/chunk-reload'

/** The first screen of this page could not be loaded: show "try again". */
export const firstScreenFailed = ref(false)

/** Counts the navigations dropped because the server did not answer. */
export const unreachableNavigations = ref(0)

/**
 * Recover from a navigation whose screen did not load. Install it before the
 * other hooks: its beforeEach must see a navigation as soon as it starts.
 */
export function installChunkRecovery(router: Router, page: ChunkPage = hostChunkPage): void {
  /** Where the newest navigation goes; what an older one does late is dropped. */
  let latest: RouteLocationNormalized | null = null
  router.beforeEach((to) => {
    latest = to
    chunkNavigation('running')
  })
  router.afterEach((_to, _from, failure) => {
    if (!failure) firstScreenFailed.value = false
    // Cancelled by a newer navigation: that one is still running.
    if (!isNavigationFailure(failure, NavigationFailureType.cancelled)) chunkNavigation('done')
  })
  router.onError((error, to, from) => {
    const lostChunk = takeChunkError(error)
    // The person has gone elsewhere since.
    if (to !== latest) return
    chunkNavigation(lostChunk ? 'failed' : 'done')
    if (!lostChunk) return
    if (from === START_LOCATION) {
      if (!page.reloadOnce()) firstScreenFailed.value = true
      return
    }
    void openAsNewPage(to)
  })

  async function openAsNewPage(to: RouteLocationNormalized): Promise<void> {
    const href = router.resolve(to.fullPath).href
    const answers = await page.answers(href)
    if (to !== latest) return
    if (!answers) {
      unreachableNavigations.value += 1
      return
    }
    await page.refresh()
    if (to === latest) page.open(href)
  }
}
