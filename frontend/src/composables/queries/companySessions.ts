// =============================================================================
// VELO Frontend -- the sessions a company pays for an employee (FE-387)
// =============================================================================
//
// One entry for the profile card and for the practice page's "limit used up"
// (useCompanyDue, with the price preview that says who pays).
// A booking, a cancellation or a waitlist confirmation moves the remainder, so
// those rows of ./invalidation.ts reach it.
//
// staleTime 0: the company's admin changes the limit, and a session's outcome
// returns a seat, without this app's own write. Every visit asks again.
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import { defineQueryOptions, useQuery } from '@pinia/colada'
import { getMyCompanySessions } from '@/api/companySessions'
import type { CompanySessionsItem, PracticeResponse, PreviewPurchaseResponse } from '@/api/types'
import { keys } from '@/composables/queries/keys'
import { practicePayerQuery } from '@/composables/queries/packages'
import { screenQueryState, type ScreenQueryState } from '@/composables/queries/screenState'

/** Query options for the companies of the caller (`GET /company-sessions/me`). */
export const myCompanySessionsQuery = defineQueryOptions((enabled: boolean) => ({
  key: keys.companySessions.mine(),
  query: (): Promise<CompanySessionsItem[]> => getMyCompanySessions(),
  staleTime: 0,
  enabled,
}))

/** What a screen reads from the caller's company sessions. */
export interface MyCompanySessions extends ScreenQueryState {
  /** One entry per company the caller is an employee of; empty until the first answer. */
  companies: ComputedRef<CompanySessionsItem[]>
  /** The last request failed over a held answer and none is running: it may be out of date. */
  refreshFailed: ComputedRef<boolean>
  /** Ask again now. Never rejects: a failure lands on the entry. */
  retry: () => Promise<void>
}

/**
 * The caller's companies for a screen. `failed` is about having NOTHING to
 * show (screenQueryState) and is not "no company".
 *
 * @param enabled - whether this screen has anything to ask about
 */
export function useMyCompanySessions(enabled: () => boolean): MyCompanySessions {
  const query = useQuery(() => myCompanySessionsQuery(enabled()))
  return {
    ...screenQueryState(query),
    companies: computed(() => query.data.value ?? []),
    refreshFailed: computed(
      () =>
        query.data.value !== undefined &&
        query.error.value != null &&
        query.asyncStatus.value === 'idle',
    ),
    retry: async () => {
      await query.refetch().catch(() => {})
    },
  }
}

/**
 * What a company changes about one practice's price for the viewer: `covered`
 * -- the company pays it; `spent` -- it is the person's to pay because the
 * company's limit is used up.
 */
export type CompanyDue = 'covered' | 'spent'

/** What the practice page reads about the company's part in its price. */
export interface PracticeCompanyDue {
  /** null -- the company plays no part, or the answer is not in yet. */
  due: ComputedRef<CompanyDue | null>
  /** The server's price preview the words stand on. */
  quote: ComputedRef<PreviewPurchaseResponse | null>
}

/**
 * Who pays a booking of the practice as far as a company is concerned. The
 * decision and the price are the preview's; the company list only names the
 * reason of a price the person pays at their own company's practice.
 *
 * @param practice - the practice on screen, null until it is read
 * @param enabled - whether this screen has anything to ask about
 */
export function useCompanyDue(
  practice: () => PracticeResponse | null,
  enabled: () => boolean,
): PracticeCompanyDue {
  const preview = useQuery(() =>
    practicePayerQuery({ practiceId: practice()?.id ?? '', enabled: enabled() }),
  )
  const { companies } = useMyCompanySessions(() => enabled() && !!practice()?.school_id)
  const quote = computed(() => (enabled() ? (preview.data.value ?? null) : null))
  const due = computed((): CompanyDue | null => {
    const answer = quote.value
    if (!answer) return null
    if (answer.company_school_id) return 'covered'
    // A package pays: the used-up limit costs the person no money here.
    if (answer.package_id) return null
    const own = companies.value.find((item) => item.school_id === practice()?.school_id)
    // Only a counted limit runs out: no limit pays all, 0 pays events alone.
    return own?.session_limit ? 'spent' : null
  })
  return { due, quote }
}
