// =============================================================================
// VELO Frontend -- who an announcement goes to (FE-367, demo build)
// =============================================================================
//
// The state behind AudiencePicker: the kind of audience, the company or the
// direction picked for it, the lists to pick from, and how many people that
// reaches with the chosen channels. The companies are the active ones of the
// companies source (api/adminCompanies.ts); the directions are the active ones
// of the real method catalog. The count is asked again with every change and on
// every return to the window; a failed refresh keeps the count on screen and is
// told once for each target. Nothing is sent while the count is unknown.
// =============================================================================

import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { useQuery } from '@pinia/colada'
import { t } from '@/locales'
import type {
  AnnouncementAudience,
  AnnouncementChannel,
  AnnouncementTarget,
} from '@/api/adminAnnouncements'
import {
  adminTaxonomyQuery,
  announcementCompaniesQuery,
  announcementReachQuery,
  onFailedRequest,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { directionDisplayLabel } from '@/utils/practiceOptions'

/** The audiences, in the order the form offers them. */
export const AUDIENCES: readonly AnnouncementAudience[] = ['all', 'masters', 'company', 'direction']

/** The channels, in the order the form offers them. */
export const CHANNELS: readonly AnnouncementChannel[] = ['telegram', 'in_app']

/** One thing to pick from. */
export interface AudienceOption {
  value: string
  label: string
}

/** What AudiencePicker reads, and the picks it makes. */
export interface AnnouncementAudienceState {
  audience: Readonly<Ref<AnnouncementAudience>>
  companyId: Readonly<Ref<string>>
  directionId: Readonly<Ref<string>>
  /** Pick the kind of audience; a value that is none is ignored. */
  pick: (value: string) => void
  pickCompany: (id: string) => void
  pickDirection: (id: string) => void
  /** Why the audience is not accepted; empty when it is. */
  error: Ref<string>
  companies: ComputedRef<AudienceOption[]>
  directions: ComputedRef<AudienceOption[]>
  /** The list of the picked kind could not be read. */
  listFailed: ComputedRef<boolean>
  retryList: () => void
  /** The line under the picker: how many get it, or why that is not known. */
  reachText: ComputedRef<string>
  /** The count could not be read: the line offers to ask again. */
  reachFailed: ComputedRef<boolean>
  retryReach: () => void
  /** The target as the API takes it; null until it is complete. */
  target: ComputedRef<AnnouncementTarget | null>
  /** How many get it; null while that is not known. */
  recipients: ComputedRef<number | null>
  /** The audience in words, for the confirmation. */
  name: ComputedRef<string>
  /** Whether it can be sent to; the reason goes into `error`. */
  check: () => boolean
}

/** The audience of the announcement being written, for the channels picked. */
export function useAnnouncementAudience(
  channels: Readonly<Ref<AnnouncementChannel[]>>,
): AnnouncementAudienceState {
  const toast = useToast()

  const audience = ref<AnnouncementAudience>('all')
  const companyId = ref('')
  const directionId = ref('')
  const error = ref('')

  const companiesQuery = useQuery(() => announcementCompaniesQuery(audience.value === 'company'))
  const directionsQuery = useQuery(() => ({
    ...adminTaxonomyQuery(),
    enabled: audience.value === 'direction',
  }))
  const companies = computed(() =>
    (companiesQuery.data.value ?? []).map((c) => ({ value: c.id, label: c.name })),
  )
  const directions = computed(() =>
    (directionsQuery.data.value ?? [])
      .filter((d) => d.is_active)
      .map((d) => ({ value: d.id, label: directionDisplayLabel(d.value, d.label) })),
  )
  const listQuery = computed(() =>
    audience.value === 'company'
      ? companiesQuery
      : audience.value === 'direction'
        ? directionsQuery
        : null,
  )
  const companiesState = screenQueryState(companiesQuery)
  const directionsState = screenQueryState(directionsQuery)
  const listFailed = computed(
    () =>
      (audience.value === 'company' && companiesState.failed.value) ||
      (audience.value === 'direction' && directionsState.failed.value),
  )

  const target = computed<AnnouncementTarget | null>(() => {
    if (channels.value.length === 0) return null
    const base = { audience: audience.value, channels: channels.value }
    if (audience.value === 'company') {
      return companyId.value ? { ...base, company_id: companyId.value } : null
    }
    if (audience.value === 'direction') {
      return directionId.value ? { ...base, direction_id: directionId.value } : null
    }
    return base
  })

  const reachQuery = useQuery(() =>
    announcementReachQuery({
      target: target.value ?? { audience: 'all', channels: [] },
      enabled: target.value !== null,
    }),
  )
  const reachState = screenQueryState(reachQuery)
  onFailedRequest(
    reachQuery,
    (e) => {
      if (reachQuery.data.value !== undefined) {
        toast.error(extractApiError(e, t('console.mail.extras.countFailed')))
      }
    },
    () => JSON.stringify(target.value),
  )

  const recipients = computed(() =>
    target.value === null ? null : (reachQuery.data.value?.recipients ?? null),
  )
  // What was said about the count no longer holds once the count changes. The
  // other reasons stand only while nothing is picked, where there is no count to
  // change; a reason independent of the count would need to be kept here.
  watch(recipients, () => {
    error.value = ''
  })

  const reachText = computed(() => {
    if (channels.value.length === 0) return t('console.mail.extras.pickChannel')
    if (audience.value === 'company' && !companyId.value) {
      return t('console.mail.extras.pickCompany')
    }
    if (audience.value === 'direction' && !directionId.value) {
      return t('console.mail.extras.pickDirection')
    }
    if (reachState.failed.value) return t('console.mail.extras.countFailed')
    const count = recipients.value
    if (count === null) return t('console.mail.extras.counting')
    if (count === 0) return t('console.mail.extras.nobody')
    if (audience.value === 'masters') return t('console.mail.extras.reach.masters', count)
    if (audience.value === 'company') return t('console.mail.extras.reach.employees', count)
    return t('console.mail.extras.reach.participants', count)
  })

  const name = computed(() => {
    if (audience.value === 'company') {
      const label = companies.value.find((c) => c.value === companyId.value)?.label ?? ''
      return t('console.mail.extras.toCompany', { name: label })
    }
    if (audience.value === 'direction') {
      const label = directions.value.find((d) => d.value === directionId.value)?.label ?? ''
      return t('console.mail.extras.toDirection', { name: label })
    }
    return t(`console.mail.audience.${audience.value}`)
  })

  function pick(value: string): void {
    // VSegment hands a plain string.
    const next = AUDIENCES.find((a) => a === value)
    if (next === undefined) return
    audience.value = next
    error.value = ''
  }

  function pickCompany(id: string): void {
    companyId.value = id
    error.value = ''
  }

  function pickDirection(id: string): void {
    directionId.value = id
    error.value = ''
  }

  function check(): boolean {
    if (audience.value === 'company' && !companyId.value) {
      error.value = t('console.mail.extras.errors.companyRequired')
    } else if (audience.value === 'direction' && !directionId.value) {
      error.value = t('console.mail.extras.errors.directionRequired')
    } else if (target.value !== null && recipients.value === null) {
      error.value = t('console.mail.extras.errors.countUnknown')
    } else if (recipients.value === 0) {
      error.value = t('console.mail.extras.nobody')
    } else {
      error.value = ''
    }
    return error.value === ''
  }

  return {
    audience,
    companyId,
    directionId,
    pick,
    pickCompany,
    pickDirection,
    error,
    companies,
    directions,
    listFailed,
    retryList: () => void listQuery.value?.refetch(),
    reachText,
    reachFailed: computed(() => target.value !== null && reachState.failed.value),
    retryReach: () => void reachQuery.refetch(),
    target,
    recipients,
    name,
    check,
  }
}
