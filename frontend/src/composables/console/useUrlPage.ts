// =============================================================================
// VELO Frontend -- the page of a console table, in the URL
// =============================================================================
//
// The page rides `?page=`, so a reload and the back button land on it. A value
// that is not a positive whole number is page 1, and page 1 leaves no `page`
// in the URL.
// =============================================================================

import { computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

/** The page (1-based) in `?page=`; anything that is not a positive whole number is page 1. */
export function useUrlPage() {
  const route = useRoute()
  const router = useRouter()
  const page = computed<number>(() => {
    const n = Number(route.query.page)
    return Number.isInteger(n) && n >= 1 ? n : 1
  })
  return {
    page,
    /** Go to a page; page 1 leaves no `page` in the URL. */
    setPage: (next: number): void => {
      void router.replace({ query: { ...route.query, page: next > 1 ? String(next) : undefined } })
    },
  }
}

/**
 * `useUrlPage` kept inside its list: once the last page is known, a page past
 * it (a stale link, a list that shrank) is replaced by the last one.
 */
export function useClampedPage() {
  const { page, setPage } = useUrlPage()
  return {
    page,
    setPage,
    /** @param lastPage - the last page the list has; undefined while unknown */
    clampTo: (lastPage: () => number | undefined): void => {
      watch(
        () => [page.value, lastPage()] as const,
        ([current, last]) => {
          if (last !== undefined && current > last) setPage(last)
        },
        { immediate: true },
      )
    },
  }
}
