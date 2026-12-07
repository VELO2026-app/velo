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
  /** The navigation under way (the last to pass beforeEach). */
  let running: RouteLocationNormalized | null = null
  /** Where the person asked to be last; what an older request does late is dropped. */
  let latest: RouteLocationNormalized | null = null
  router.beforeEach((to) => {
    running = latest = to
    chunkNavigation('running')
  })
  router.afterEach((to, _from, failure) => {
    if (!failure) firstScreenFailed.value = false
    // The screen the person is on, asked for again: no beforeEach ran for it,
    // and whatever is still under way is abandoned.
    const again = isNavigationFailure(failure, NavigationFailureType.duplicated)
    if (again) latest = to
    // Only the running one's end counts (a cancelled older one is not it); a
    // guard that redirects back to the current screen ends it as `again` too.
    if (to === running || (again && to.redirectedFrom)) chunkNavigation('done')
  })
  router.onError((error, to, from) => {
    const lostChunk = takeChunkError(error)
    // An older navigation than the running one: that one decides.
    if (to !== running) return
    // What has failed so far is this navigation's own.
    chunkNavigation(lostChunk ? 'failed' : 'done')
    if (!lostChunk) return
    if (to !== latest) {
      chunkNavigation('done')
      return
    }
    if (from === START_LOCATION) {
      if (!page.reloadOnce()) firstScreenFailed.value = true
      return
    }
    void openAsNewPage(to)
  })

  async function openAsNewPage(to: RouteLocationNormalized): Promise<void> {
    if (await leaveFor(to)) return
    // Staying: failures of the screen the person is on are heard again.
    if (to === running) chunkNavigation('done')
  }

  /** Open `to` as a new page; false when the app stays. */
  async function leaveFor(to: RouteLocationNormalized): Promise<boolean> {
    const href = router.resolve(to.fullPath).href
    const answers = await page.answers(href)
    if (to !== latest) return false
    if (!answers) {
      unreachableNavigations.value += 1
      return false
    }
    await page.refresh()
    if (to !== latest) return false
    page.open(href)
    return true
  }
}
