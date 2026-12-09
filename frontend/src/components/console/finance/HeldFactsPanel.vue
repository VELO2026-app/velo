<!--
  VELO Frontend -- HeldFactsPanel (FE-392)

  The payment facts the app did not apply and keeps for a person: a list on the
  left, the open fact (what it means, what to do, who and what invoice, the
  payment number at the agent) next to it. The main case is a second payment of
  a paid invoice: the money is not credited and the admin gives the whole
  payment back by hand at the agent, with its number in front of them.

  The reason filter (a select), the page and the open fact ride the URL (`?reason=`,
  `?page=`, `?fact=<id>`); without a fact, a wide window opens the first of the
  page and a narrow one shows the list until one is picked. A fact the URL names
  but the page does not hold (it moved to another page, or left the list) is
  not replaced by the first one: the card says it is gone, so a refund is never
  read off another person's fact. The fact is read from the page's answer: the
  API joins the invoice and the person to it.

  The fact is a third party's: a currency or a time that cannot be written shows
  as a dash, the row and the tab stay.

  The panel only shows. There is no "refund made" mark yet: the data has no
  place for it, so a fact stays in the list, and the open fact says so.

  Data: api/velpayHeldFacts.ts (a proposed contract; today only a demo build
  answers). Background refetch keeps the list on screen; a failed one is told once.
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
            :title="t('console.finance.held.empty.title')"
            :description="
              reason === 'all'
                ? t('console.finance.held.empty.text')
                : t('console.finance.held.empty.filtered')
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
                  <span class="held-row__amount">{{ factMoney(item) }}</span>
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

        <p v-if="selected.reason === 'overpaid'" class="held-detail__note">
          {{ t('console.finance.held.noMark') }}
        </p>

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
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState, VSelect } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleSplit from '@/components/console/ConsoleSplit.vue'
import {
  HELD_REASON_ACTIONS,
  HELD_REASON_TONES,
  orderLink,
} from '@/components/console/finance/heldFactReason'
import { formatDay, formatStamp } from '@/components/console/finance/financeFormat'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { useSplitLayout } from '@/components/console/requests/useSplitLayout'
import { HELD_FACT_REASONS, type HeldFact } from '@/api/velpayHeldFacts'
import { useClampedPage } from '@/composables/console/useUrlPage'
import { lastPageOf } from '@/composables/console/useRouteListState'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { useUrlSelection } from '@/composables/console/useUrlSelection'
import {
  ADMIN_HELD_FACTS_PAGE_SIZE,
  adminHeldFactsPageQuery,
  onFailedRequest,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'

const toast = useToast()
const zone = useViewerTimezone()

// The URL is the state; a reason it does not know is "every reason". A new
// reason drops the page and the open fact: neither belongs to the new list.
const REASON_VALUES = ['all', ...HELD_FACT_REASONS] as const
const { value: reason, set: setReason } = useUrlChoice('reason', REASON_VALUES, ['page', 'fact'])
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

const listQuery = useQuery(() =>
  adminHeldFactsPageQuery({
    reason: reason.value === 'all' ? '' : reason.value,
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

const items = computed<HeldFact[]>(() => listQuery.data.value?.items ?? [])
const total = computed(() => listQuery.data.value?.total ?? 0)

const factInUrl = useUrlSelection('fact')
// The fact in the URL, when this page of the list has it.
const picked = computed<HeldFact | null>(
  () => items.value.find((item) => item.id === factInUrl.urlId.value) ?? null,
)
const layout = useSplitLayout(() => picked.value !== null)

/**
 * The open fact: the one picked, else the first of the page (a narrow window
 * waits for a pick). A fact the URL names is never swapped for another one.
 */
const selected = computed<HeldFact | null>(
  () =>
    picked.value ??
    (layout.single.value || factInUrl.urlId.value !== null ? null : (items.value[0] ?? null)),
)
/** The URL names a fact the loaded page does not hold: it moved to another page or left the list. */
const gone = computed(
  () =>
    factInUrl.urlId.value !== null && picked.value === null && listQuery.data.value !== undefined,
)

function open(item: HeldFact): void {
  factInUrl.select(item.id)
}

const action = computed(() => (selected.value ? HELD_REASON_ACTIONS[selected.value.reason] : null))
const orderHref = computed(() => orderLink(selected.value?.payment ?? null))
const rawFact = computed(() => JSON.stringify(selected.value?.fact ?? null, null, 2))

/** What shows where a value is missing or cannot be written. */
const NO_VALUE = '—'

function personName(fact: HeldFact): string {
  return fact.person?.name ?? t('console.finance.held.noPerson')
}

/**
 * The amount the fact carries, with its own currency; a dash where it carries
 * none or where the currency is not one `Intl` can write (a third party's fact
 * may name any string, and `Intl` throws on it).
 */
function factMoney(fact: HeldFact): string {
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

.held-row__amount {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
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
