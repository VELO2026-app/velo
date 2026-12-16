// =============================================================================
// VELO Frontend -- first-screen gate: the first screen paints ONCE, finished
// =============================================================================
// On a cold start the splash is already up for the auth round-trip. Handing
// over the moment auth resolves used to show the first screen being BUILT:
//   1. the router was still resolving (redirect '/' -> zone dashboard, lazy
//      shell + screen chunks): an empty frame between the splash and the
//      shell;
//   2. the screen mounted empty: an invisible skeleton held space, the
//      answer then glided the block's height and faded the content in, the
//      stats flipped from placeholders to numbers, the check-in banner and
//      the bell dot popped in;
//   3. the dock gained the schools tab (i18n:tabs.schools) when the membership probe answered
//      (every icon shifted);
//   4. the Telegram safe-area insets could still be arriving.
// This keeps the splash a moment longer instead -- until the route is
// resolved and, at most FIRST_SCREEN_DATA_CAP_MS more, until that screen's
// data (TAB_DATA_WARMERS), its shell's tab set and the viewport insets are
// in. The screen then mounts with everything in place: no skeleton, no
// fade, no glide (VLoadingSwap shows cached content without motion). On a
// slow link the cap hands over anyway and the screen loads as before.
//
// The route itself has no such cap: there is no screen to hand over to until
// its code is in. A chunk that hangs would keep the splash for ever, so after
// FIRST_SCREEN_STALL_MS `firstScreenStalled` tells App.vue to offer a retry
// over it (FE-474); the wait goes on, and a late chunk still opens the app.
// =============================================================================

import { ref } from 'vue'
import type { Router } from 'vue-router'
import { TAB_DATA_WARMERS } from '@/router/dataPrefetch'
import { viewportSettled } from '@/platform/telegram-sdk'
import { dropWarmupChunkError } from '@/platform/chunk-reload'

/** The longest the splash waits for the first screen's data after auth. */
export const FIRST_SCREEN_DATA_CAP_MS = 1000

/** How long the first route may take to resolve before the person is offered a retry. */
export const FIRST_SCREEN_STALL_MS = 20_000

/** The first route is still not resolved, past FIRST_SCREEN_STALL_MS. */
export const firstScreenStalled = ref(false)

/** Shell-level facts the dock depends on, per zone. */
async function warmShell(path: string): Promise<void> {
  const zone = path.split('/')[1]
  if (zone !== 'user' && zone !== 'master') return
  const { ensureSchoolsHub } = await import('@/composables/queries/schools')
  await ensureSchoolsHub()
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Resolves when the first screen can paint in its final layout (capped). */
export async function firstScreenReady(
  router: Router,
  cap = FIRST_SCREEN_DATA_CAP_MS,
): Promise<void> {
  const stall = setTimeout(() => {
    firstScreenStalled.value = true
  }, FIRST_SCREEN_STALL_MS)
  try {
    await router.isReady()
  } catch {
    return // a failed first navigation: nothing to wait for
  } finally {
    clearTimeout(stall)
    firstScreenStalled.value = false
  }
  const path = router.currentRoute.value.path
  const warm = TAB_DATA_WARMERS[path]
  const tasks: Promise<unknown>[] = [viewportSettled(), warmShell(path).catch(dropWarmupChunkError)]
  if (warm) tasks.push(warm().catch(dropWarmupChunkError))
  await Promise.race([Promise.all(tasks), delay(cap)])
}
