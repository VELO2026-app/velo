// =============================================================================
// VELO Frontend -- writing a list filter into the URL (FE-271)
// =============================================================================

import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

/**
 * The route query of a list screen and how a filter changes it: the other
 * marks stay (tab, scope), the page goes back to the first.
 */
export function useFilterQuery() {
  const route = useRoute()
  const router = useRouter()
  /** Set marks of the query; `undefined` removes one. */
  const set = (marks: Record<string, string | undefined>): void => {
    const next = { ...route.query }
    delete next.page
    for (const [name, value] of Object.entries(marks)) {
      if (value === undefined) delete next[name]
      else next[name] = value
    }
    void router.replace({ query: next })
  }
  return { query: computed(() => route.query), set }
}
