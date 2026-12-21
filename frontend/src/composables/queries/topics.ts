// =============================================================================
// VELO Frontend -- the topics a client comes with, on Pinia Colada (FE-383)
// =============================================================================
//
// `GET /api/v1/topics` is read by the master application, the master's profile
// edit and the calendar's filter, and only where the instance asks masters for
// topics (settings `master_topics_enabled`, BE-314 decision 77): the list alone
// does not say so -- an instance keeps one for other uses too.
//
// staleTime 0: an admin adds and hides topics while the app stays open, so
// every mount and every return to the app asks again; the cached list stays on
// screen meanwhile.
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import { defineQueryOptions, useQuery } from '@pinia/colada'
import { getTopics } from '@/api/topics'
import type { TopicRef } from '@/api/types'
import { useAppSettings } from '@/composables/queries/appSettings'
import { keys } from '@/composables/queries/keys'
import { screenQueryState } from '@/composables/queries/screenState'

/** Query options of the shown topics. */
export const shownTopicsQuery = defineQueryOptions({
  key: keys.topics.shown(),
  query: async (): Promise<TopicRef[]> => (await getTopics()).topics,
  staleTime: 0,
})

/** What a screen needs from the topics. */
export interface Topics {
  /** The instance asks masters for topics, or the server has just said it does. */
  asked: ComputedRef<boolean>
  /**
   * Whether the screen draws its topics block: asked for, and there is something
   * to show in it -- the list, a loader or a failure. An empty list draws
   * nothing.
   */
  shown: ComputedRef<boolean>
  /** The list as last answered; empty when not asked for. */
  list: ComputedRef<TopicRef[]>
  /** A list has been answered (empty or not). */
  loaded: ComputedRef<boolean>
  /** No list yet and a request is in flight. */
  loading: ComputedRef<boolean>
  /** No list, the last request failed and none is running. */
  failed: ComputedRef<boolean>
  /** Ask again (the retry of a failed load, or after a refusal that names a hidden topic). */
  reload: () => Promise<unknown>
}

/**
 * The shown topics, where the instance asks masters for them.
 *
 * @param options - `when`: whether this reader has any use for them (the profile
 *   edit of someone who is not a master has none). `refused`: the server has
 *   refused for lack of topics while the settings here still said none are asked
 *   for (they keep their starting value while they cannot be read).
 */
export function useTopics({
  when = () => true,
  refused = () => false,
}: { when?: () => boolean; refused?: () => boolean } = {}): Topics {
  const settings = useAppSettings()
  const asked = computed(() => when() && (settings.value.master_topics_enabled || refused()))
  const query = useQuery(() => ({ ...shownTopicsQuery, enabled: asked.value }))
  const { loading, failed } = screenQueryState(query)
  const list = computed(() => (asked.value ? (query.data.value ?? []) : []))
  return {
    asked,
    shown: computed(() => asked.value && (loading.value || failed.value || list.value.length > 0)),
    list,
    loaded: computed(() => query.data.value !== undefined),
    loading,
    failed,
    reload: () => query.refetch(),
  }
}
