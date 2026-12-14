<!--
  VELO Frontend -- HeldFactsPanel (FE-392, FE-439)

  The payment facts the app did not apply and keeps for a person: a list on the
  left, the open fact (what it means, what to do, who and what invoice, the
  payment number at the agent) next to it. The main case is a second payment of
  a paid invoice: the money is not credited and the admin gives the whole
  payment back by hand at the agent, with its number in front of them.

  THE MARK "refund made" records that the admin gave the money back; it moves no
  money. The open fact offers it where the server says the fact takes one
  (`refundable`), shows who marked it and when, and lets it be taken back. A role
  that only views Finance reads a mark that is there and is offered nothing.
  While such a fact has no mark the card also says the money goes back to the
  person; a marked one never reads as money to give back again.

  The reason filter, "what is left to refund", the page and the open fact ride
  the URL (`?reason=`, `?refund=left`, `?page=`, `?fact=<id>`). Without a fact, a
  wide window opens the first of the page and a narrow one shows the list until
  one is picked. THE MARK MUST LAND ON THE FACT THAT WAS READ: the fact opened by
  itself is held while the list's filters and page stay, the fact being marked is
  named in the URL, and a fact the URL names but the page does not hold (it moved
  to another page, or left the list) is not replaced by another one -- a wide
  window says it is gone, a narrow one falls back to the list. One exception:
  under "left to refund" the fact just marked leaves the list and its card stays,
  from the server's answer, so the mark can be read and taken back.

  The fact is a third party's: a currency or a time that cannot be written shows
  as a dash, the row and the tab stay.

  Data: api/velpayHeldFacts.ts (BE-330). Background refetch keeps the list on
  screen; a failed one is told once.
-->

<template>
  <ConsoleSplit
    :list-width="layout.listWidth(400, 320)"
    :pane="layout.pane.value"
    data-testid="finance-held"
  >
    <template #list>
      <div class="held-column">
        <VSelect
          flush
          outlined
          :model-value="reason"
          :options="reasonChoices"
          :aria-label="t('console.finance.held.filter')"
          @update:model-value="setReason"
        />
        <VSegment
          compact
          :model-value="refund"
          :options="refundChoices"
          :aria-label="t('console.finance.held.refundFilter')"
          @update:model-value="setRefund"
        />
        <ConsoleCard class="held-list" data-testid="held-list">
          <ConsoleLoading v-if="loading" />

          <VEmptyState
            v-else-if="failed"
            icon="warning"
            :title="t('console.finance.held.loadFailed')"
            :description="errorText"
          >
            <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
          </VEmptyState>

          <VEmptyState
            v-else-if="items.length === 0"
            icon="success"
            :title="t(`console.finance.held.${emptyKey}.title`)"
            :description="
              reason === 'all'
                ? t(`console.finance.held.${emptyKey}.text`)
                : t(`console.finance.held.${emptyKey}.filtered`)
            "
          />

          <template v-else>
            <ul class="held-list__items" :aria-label="t('console.finance.held.listLabel')">
              <li v-for="item in items" :key="item.id">
                <button
                  type="button"
                  class="held-row"
                  :class="{ 'held-row--selected': item.id === selected?.id }"
                  :aria-current="item.id === selected?.id ? 'true' : undefined"
                  data-testid="held-row"
                  @click="open(item)"
                >
                  <span class="held-row__top">
                    <ConsoleBadge :tone="HELD_REASON_TONES[item.reason]">
                      {{ t(`console.finance.held.reasons.${item.reason}.label`) }}
                    </ConsoleBadge>
                    <span class="held-row__time">{{ formatStamp(item.held_at, zone) }}</span>
                  </span>
                  <span class="held-row__title">{{ personName(item) }}</span>
                  <span class="held-row__bottom">
                    <span class="held-row__amount">{{ factMoney(item) }}</span>
                    <ConsoleBadge
                      v-if="item.refunded_at"
                      tone="success"
                      data-testid="held-row-mark"
                    >
                      {{ t('console.finance.held.mark.badge') }}
                    </ConsoleBadge>
                  </span>
                </button>
              </li>
            </ul>
            <ConsolePager
              :page="page"
              :page-size="ADMIN_HELD_FACTS_PAGE_SIZE"
              :total="total"
              :shown="items.length"
              @update:page="setPage"
            />
          </template>
        </ConsoleCard>
      </div>
    </template>

    <template #detail>
      <VButton
        v-if="layout.single.value"
        class="held-back"
        variant="ghost"
        size="sm"
        data-testid="held-back"
        @click="factInUrl.clear"
      >
        ‹ {{ t('console.finance.held.back') }}
      </VButton>

      <ConsoleCard v-if="selected" :key="selected.id" class="held-detail" data-testid="held-detail">
        <header class="held-detail__head">
          <ConsoleBadge :tone="HELD_REASON_TONES[selected.reason]">
            {{ t(`console.finance.held.reasons.${selected.reason}.label`) }}
          </ConsoleBadge>
          <span class="held-detail__time">
            {{ t('console.finance.held.heldAt', { time: fullStamp(selected.held_at) }) }}
          </span>
        </header>

        <p class="held-detail__meaning" data-testid="held-meaning">
          {{ t(`console.finance.held.reasons.${selected.reason}.meaning`) }}
        </p>
        <p v-if="action" class="held-detail__action" data-testid="held-action">
          {{ t(`console.finance.held.actions.${action}`) }}
        </p>
        <p v-if="refundText" class="held-detail__action" data-testid="held-refund">
          {{ refundText }}
        </p>

        <dl class="held-facts">
          <div class="held-facts__row" data-testid="held-person">
            <dt>{{ t('console.finance.held.fields.person') }}</dt>
            <dd>{{ personName(selected) }}</dd>
          </div>
          <div v-if="selected.key" class="held-facts__row">
            <dt>{{ t('console.finance.held.fields.key') }}</dt>
            <dd class="held-facts__mono">{{ selected.key }}</dd>
          </div>
          <div v-if="selected.invoice" class="held-facts__row" data-testid="held-invoice">
            <dt>{{ t('console.finance.held.fields.invoice') }}</dt>
            <dd>
              {{
                t('console.finance.held.invoiceLine', {
                  status: t(`console.finance.held.invoiceStatus.${selected.invoice.status}`),
                  amount: formatReportMoney(
                    selected.invoice.amount_cents,
                    selected.invoice.currency,
                  ),
                  date: formatDay(selected.invoice.issued_at, zone),
                })
              }}
            </dd>
          </div>
          <div class="held-facts__row" data-testid="held-amount">
            <dt>{{ t('console.finance.held.fields.amount') }}</dt>
            <dd class="held-facts__strong">{{ factMoney(selected) }}</dd>
          </div>
          <div
            v-if="selected.reason === 'overpaid' || selected.payment"
            class="held-facts__row"
            data-testid="held-order"
          >
            <dt>{{ t('console.finance.held.fields.order') }}</dt>
            <dd>
              <a
                v-if="orderHref"
                class="held-facts__link"
                :href="orderHref"
                target="_blank"
                rel="noopener noreferrer"
                >{{ selected.payment }}</a
              >
              <template v-else>{{
                selected.payment ?? t('console.finance.held.noOrder')
              }}</template>
            </dd>
          </div>
          <div v-if="selected.fact_at" class="held-facts__row" data-testid="held-fact-at">
            <dt>{{ t('console.finance.held.fields.factAt') }}</dt>
            <dd>{{ fullStamp(selected.fact_at) }}</dd>
          </div>
          <div v-if="selected.fact_type" class="held-facts__row">
            <dt>{{ t('console.finance.held.fields.factType') }}</dt>
            <dd class="held-facts__mono">{{ selected.fact_type }}</dd>
          </div>
          <div v-if="selected.fact_id" class="held-facts__row">
            <dt>{{ t('console.finance.held.fields.factId') }}</dt>
            <dd class="held-facts__mono">{{ selected.fact_id }}</dd>
          </div>
        </dl>

        <div v-if="selected.refunded_at || offersMark" class="held-mark" data-testid="held-mark">
          <p v-if="selected.refunded_at" class="held-mark__done" data-testid="held-mark-done">
            {{
              t('console.finance.held.mark.done', {
                time: fullStamp(selected.refunded_at),
                name: selected.refunded_by?.name ?? NO_VALUE,
              })
            }}
          </p>
          <p v-else class="held-detail__note">{{ t('console.finance.held.mark.hint') }}</p>
          <VButton
            v-if="offersMark"
            :variant="selected.refunded_at ? 'outline' : 'primary'"
            size="sm"
            :loading="saving.has(selected.id)"
            data-testid="held-mark-button"
            @click="mark(selected, !selected.refunded_at)"
          >
            {{
              selected.refunded_at
                ? t('console.finance.held.mark.takeBack')
                : t('console.finance.held.mark.set')
            }}
          </VButton>
        </div>

        <details class="held-raw">
          <summary>{{ t('console.finance.held.rawFact') }}</summary>
          <pre class="held-raw__body" data-testid="held-raw">{{ rawFact }}</pre>
        </details>
      </ConsoleCard>
      <!-- Own markup, not VEmptyState: that one is the e2e crash detector's
           "screen-error" for a warning, and its texts are under 4.5:1 on gold. -->
      <ConsoleCard v-else-if="gone" class="held-gone" data-testid="held-gone" role="status">
        <p class="held-gone__title">{{ t('console.finance.held.gone.title') }}</p>
        <p class="held-gone__text">{{ t('console.finance.held.gone.text') }}</p>
      </ConsoleCard>
      <ConsoleCard v-else class="held-pick">
        <VEmptyState
          icon="empty"
          :title="t('console.finance.held.pickTitle')"
          :description="t('console.finance.held.pickText')"
        />
      </ConsoleCard>
    </template>
  </ConsoleSplit>
</template>

<script setup lang="ts">
import { t, getLocale } from '@/locales'
import { computed, reactive, shallowRef, watch } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { useRoute, useRouter } from 'vue-router'
import { VButton, VEmptyState, VSegment, VSelect } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleSplit from '@/components/console/ConsoleSplit.vue'
import {
  HELD_REASON_ACTIONS,
  HELD_REASON_REFUNDS,
  HELD_REASON_TONES,
  orderLink,
} from '@/components/console/finance/heldFactReason'
import { formatDay, formatStamp } from '@/components/console/finance/financeFormat'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { useSplitLayout } from '@/components/console/requests/useSplitLayout'
import { ApiResponseError } from '@/api/client'
import type { AdminHeldFact } from '@/api/types'
import { HELD_FACT_REASONS, setHeldFactRefunded } from '@/api/velpayHeldFacts'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useClampedPage } from '@/composables/console/useUrlPage'
import { lastPageOf } from '@/composables/console/useRouteListState'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { useUrlSelection } from '@/composables/console/useUrlSelection'
import {
  ADMIN_HELD_FACTS_PAGE_SIZE,
  ADMIN_INVALIDATES,
  adminHeldFactsPageQuery,
  onFailedRequest,
  useAdminMutation,
  writeHeldFact,
} from '@/composables/queries/admin'
import { invalidateKeys } from '@/composables/queries/invalidation'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const zone = useViewerTimezone()
const queryCache = useQueryCache()
const { manages } = useConsoleAccess()

// The URL is the state; a value it does not know is "everything". A new filter
// drops the page and the open fact: neither belongs to the new list.
const REASON_VALUES = ['all', ...HELD_FACT_REASONS] as const
const { value: reason, set: setReason } = useUrlChoice('reason', REASON_VALUES, ['page', 'fact'])
const REFUND_VALUES = ['all', 'left'] as const
const { value: refund, set: setRefund } = useUrlChoice('refund', REFUND_VALUES, ['page', 'fact'])
const leftToRefund = computed(() => refund.value === 'left')
const { page, setPage, clampTo } = useClampedPage()

const reasonChoices = computed(() =>
  REASON_VALUES.map((value) => ({
    value,
    label:
      value === 'all'
        ? t('console.finance.held.anyReason')
        : t(`console.finance.held.reasons.${value}.label`),
  })),
)

const refundChoices = computed<SegmentOption[]>(() =>
  REFUND_VALUES.map((value) => ({ value, label: t(`console.finance.held.refund.${value}`) })),
)
const emptyKey = computed(() => (leftToRefund.value ? 'emptyLeft' : 'empty'))

const listQuery = useQuery(() =>
  adminHeldFactsPageQuery({
    reason: reason.value === 'all' ? '' : reason.value,
    leftToRefund: leftToRefund.value,
    page: page.value,
  }),
)
const { loading, failed } = screenQueryState(listQuery)
const errorText = computed(() =>
  extractApiError(listQuery.error.value, t('console.finance.held.loadFailed')),
)

// A page past the end (a kept link, a list that shrank) goes to the last one.
clampTo(() => lastPageOf(listQuery.data.value?.total, ADMIN_HELD_FACTS_PAGE_SIZE))

// A failed refetch over a list shown (a return to the app) is told once per run
// of failures; a failed first load is the error state, not a toast.
onFailedRequest(listQuery, (e) => {
  if (listQuery.data.value !== undefined)
    toast.error(extractApiError(e, t('console.finance.held.loadFailed')))
})

function retry(): void {
  void listQuery.refetch()
}

const items = computed<AdminHeldFact[]>(() => listQuery.data.value?.items ?? [])
const total = computed(() => listQuery.data.value?.total ?? 0)

const factInUrl = useUrlSelection('fact')
/** The server's answer to the last mark set or taken back on this screen. */
const answered = shallowRef<AdminHeldFact | null>(null)

/**
 * A fact the screen can show: one of the page, or -- under "left to refund",
 * which a marked fact leaves -- the one just marked.
 */
function factById(id: string): AdminHeldFact | null {
  const kept = leftToRefund.value && answered.value?.id === id ? answered.value : null
  return items.value.find((item) => item.id === id) ?? kept
}

const layout = useSplitLayout(
  () => factInUrl.urlId.value !== null && factById(factInUrl.urlId.value) !== null,
)

// The fact a wide window opened by itself, and the list it was opened on: a
// refetch of that list (a return from the agent's site) never swaps it.
const listKey = computed(() => `${reason.value} ${refund.value} ${page.value}`)
const opened = shallowRef<{ listKey: string; id: string } | null>(null)

/** The id the card is about: the URL's, else (a wide window) the one held or the first. */
const wantedId = computed<string | null>(() => {
  if (factInUrl.urlId.value !== null) return factInUrl.urlId.value
  if (layout.single.value) return null
  return opened.value?.listKey === listKey.value ? opened.value.id : (items.value[0]?.id ?? null)
})
watch(
  [wantedId, listKey],
  ([id, key]) => {
    if (id !== null && factInUrl.urlId.value === null) opened.value = { listKey: key, id }
  },
  { immediate: true },
)

const selected = computed<AdminHeldFact | null>(() =>
  wantedId.value === null ? null : factById(wantedId.value),
)
/** The wanted fact is not on the loaded page: it moved to another page or left the list. */
const gone = computed(
  () => wantedId.value !== null && selected.value === null && listQuery.data.value !== undefined,
)

/** The open fact takes the mark and this role may set it; the others only read one. */
const offersMark = computed(() => selected.value?.refundable === true && manages('finance'))

function open(item: AdminHeldFact): void {
  factInUrl.select(item.id)
}

const action = computed(() => {
  if (!selected.value) return null
  const step = HELD_REASON_ACTIONS[selected.value.reason]
  // Given back already: the card no longer says to give it back.
  return step === 'refund' && selected.value.refunded_at ? null : step
})
/** What is still to do with the money of a fact that takes the mark and has none. */
const refundText = computed(() => {
  const fact = selected.value
  if (!fact?.refundable || fact.refunded_at) return ''
  const step = HELD_REASON_REFUNDS[fact.reason]
  const sentences = step ? [t(`console.finance.held.refundStep.${step}`)] : []
  // Only a role that has the button is told to press it.
  if (offersMark.value) sentences.push(t('console.finance.held.refundStep.then_mark'))
  return sentences.join(' ')
})
const orderHref = computed(() => orderLink(selected.value?.payment ?? null))
const rawFact = computed(() => JSON.stringify(selected.value?.fact ?? null, null, 2))

const { mutateAsync } = useAdminMutation(
  'setHeldRefunded',
  ({ id, refunded }: { id: string; refunded: boolean }) => setHeldFactRefunded(id, refunded),
  {
    // Before the list catches up: the card shows the server's answer.
    write: (fact) => {
      writeHeldFact(queryCache, fact)
      answered.value = fact
    },
    // `write` shows the outcome: the list catches up without holding the button.
    waitForRefetch: false,
  },
)
/** The facts whose mark is on its way. */
const saving = reactive(new Set<string>())

/** Why the server refused because the list on screen is old, or null. */
function outdatedReason(e: unknown): string | null {
  if (!(e instanceof ApiResponseError)) return null
  if (e.code === 'held_fact_not_found') return t('console.finance.held.mark.notFound')
  if (e.code === 'held_fact_not_refundable') return t('console.finance.held.mark.notRefundable')
  return null
}

async function mark(fact: AdminHeldFact, refunded: boolean): Promise<void> {
  if (saving.has(fact.id)) return
  saving.add(fact.id)
  try {
    // Named in the URL from here on: the list may shrink and go to another page,
    // and the card must stay on this person. Before the request, so the step to
    // that page keeps the name.
    await router.replace({ query: { ...route.query, fact: fact.id } })
    await mutateAsync({ id: fact.id, refunded })
    toast.success(
      refunded ? t('console.finance.held.mark.marked') : t('console.finance.held.mark.unmarked'),
    )
  } catch (e) {
    const outdated = outdatedReason(e)
    if (outdated !== null) {
      toast.error(outdated)
      void invalidateKeys(queryCache, ADMIN_INVALIDATES.setHeldRefunded)
      return
    }
    toast.error(extractApiError(e, t('console.finance.held.mark.failed')))
  } finally {
    saving.delete(fact.id)
  }
}

/** What shows where a value is missing or cannot be written. */
const NO_VALUE = '—'

function personName(fact: AdminHeldFact): string {
  return fact.person?.name ?? t('console.finance.held.noPerson')
}

/**
 * The amount the fact carries, with its own currency; a dash where it carries
 * none or where the currency is not one `Intl` can write (a third party's fact
 * may name any string, and `Intl` throws on it).
 */
function factMoney(fact: AdminHeldFact): string {
  if (fact.amount_cents === null || fact.currency === null) return NO_VALUE
  try {
    return formatReportMoney(fact.amount_cents, fact.currency)
  } catch {
    return NO_VALUE
  }
}

/** A moment with its day and time, in the admin's time zone; a dash for one that is no date. */
function fullStamp(iso: string): string {
  try {
    return new Intl.DateTimeFormat(getLocale(), {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(zone.value === undefined ? {} : { timeZone: zone.value }),
    }).format(new Date(iso))
  } catch {
    return NO_VALUE
  }
}
</script>

<style scoped>
/* Secondary text is under 4.5:1 on the white card of the gold skin: the labels,
   times and notes here take the primary text color and keep their rank by size. */
.held-column {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
  gap: var(--space-3);
}

.held-list {
  flex: 1 0 auto;
}

.held-list__items {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.held-row {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  width: 100%;
  box-sizing: border-box;
  padding: var(--space-3) var(--space-4);
  border: 1px solid transparent;
  border-radius: var(--velo-radius-10);
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.held-row:hover {
  background: var(--velo-bg-subtle);
}

.held-row--selected {
  border-color: var(--velo-primary);
}

.held-row:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: -2px;
}

.held-row__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.held-row__time {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-primary);
}

.held-row__title {
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.held-row__bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.held-row__amount {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.held-mark {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--velo-radius-10);
  background: var(--velo-bg-subtle);
}

.held-mark__done {
  margin: 0;
  font-size: var(--velo-fs-16);
  font-weight: var(--velo-fw-medium);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.held-back {
  align-self: flex-start;
  flex-shrink: 0;
  margin-bottom: var(--space-3);
}

.held-detail__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.held-detail__time {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.held-detail__meaning,
.held-detail__action,
.held-detail__note {
  margin: 0;
  overflow-wrap: anywhere;
}

.held-detail__meaning {
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
}

.held-detail__action {
  font-size: var(--velo-fs-16);
  font-weight: var(--velo-fw-medium);
  color: var(--velo-text-primary);
}

.held-detail__note {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.held-facts {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
}

.held-facts__row {
  display: grid;
  grid-template-columns: minmax(120px, 36%) 1fr;
  gap: var(--space-3);
  font-size: var(--velo-fs-14);
}

@media (max-width: 899px) {
  .held-facts__row {
    grid-template-columns: 1fr;
    gap: var(--space-1);
  }
}

.held-facts dt {
  color: var(--velo-text-primary);
}

.held-facts dd {
  margin: 0;
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.held-facts__strong {
  font-weight: var(--velo-fw-medium);
}

.held-facts__mono {
  font-family: var(--font-mono);
  font-size: var(--velo-fs-12);
}

.held-facts__link {
  color: var(--velo-text-primary);
  text-decoration: underline;
}

.held-raw summary {
  cursor: pointer;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.held-raw summary:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.held-raw__body {
  max-height: 280px;
  margin: var(--space-2) 0 0;
  padding: var(--space-3);
  overflow: auto;
  border-radius: var(--velo-radius-10);
  background: var(--velo-bg-subtle);
  font-family: var(--font-mono);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.held-pick {
  flex: 1 1 auto;
  justify-content: center;
}

.held-gone {
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  text-align: center;
}

.held-gone__title,
.held-gone__text {
  margin: 0;
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.held-gone__title {
  font-size: var(--velo-fs-16);
  font-weight: var(--velo-fw-medium);
}

.held-gone__text {
  font-size: var(--velo-fs-14);
}
</style>
