<!--
  VELO Frontend -- WaitlistConfirmView: the spot-freed screen
  (i18n:user.screens.waitlistConfirm.leadLine; Links, 3 October)

  Route: /user/waitlist/:id (waitlist-confirm). Reached from the
  waitlist.spot_available notification -- the bell row and the Telegram
  button (confirm_waitlist__<waitlist_id>). Before this screen nothing on the
  front could confirm a freed spot.

  The entry comes from GET /waitlist/me (found by id) -- the practice and
  the confirmation deadline (the lead line,
  i18n:user.screens.waitlistConfirm.leadLine, carries the "until" date).
  The confirm CTA (i18n:user.screens.waitlistConfirm.confirm.cta) ->
  POST /waitlist/{id}/confirm -> the
  practice page. Every other state says what it is, with a way to the
  practice:
    notified, deadline ahead -> the confirm button
    notified, deadline passed -> the expired label
                                 (i18n:user.screens.waitlistConfirm.state.expired;
                                 the server
                                 expires it lazily, on the next confirm)
    expired   -> i18n:user.screens.waitlistConfirm.state.expired
    converted -> i18n:user.screens.waitlistConfirm.state.confirmed
    waiting   -> i18n:user.screens.waitlistConfirm.state.pending
    not found -> i18n:user.screens.waitlistConfirm.notFound.title (no
                 practice to link: back to the app)
  A 400 on confirm: `insufficient_balance` (FE-471) means the hold is still
  the person's but the wallet is short -- the screen says so and, with
  payments on (i18n:user.screens.waitlistConfirm.short), offers the top-up
  with the shortfall as BookingPopup does: the quote's paid_cents minus the
  balance (?amount_cents=); with payments off it only says so
  (i18n:user.screens.waitlistConfirm.shortNoTopup). The top-up screen goes
  back here, and the button stays. Any other
  400 does not say which case it was (expired / spot taken / not notified)
  -- the screen re-reads the entry and shows its state; a 404 is «not
  found»; anything else is the error toast, the button stays.

  Times (the practice, the deadline) are in the viewer's profile timezone
  (useViewerTimezone), as the spot-freed push writes them (FE-471).

  FE-561: the way to the top-up carries the spot. Back from it the screen says
  what was credited and that the spot is still to be confirmed (a booked spot:
  straight to the practice); a wallet still short is said at once.

  FE-437: confirming charges a paid practice, so with payments on the screen
  says who pays before the press -- a package of sessions, the person's company
  or their balance (the quote of POST preview-purchase, the same decision the
  confirmation takes). A quote that never came says so; the button stays.

  FE-387: a company's limit can run out after the screen said it pays. The
  press asks again first: a changed answer is shown and waits for a second
  press, a failed read confirms nothing. The preview does not count the
  person's own booking in, so before naming a price the practice (is_booked)
  says whether a lost answer to an earlier press already confirmed the spot.
-->

<template>
  <div class="waitlist-confirm">
    <VHeader :title="t('user.screens.waitlistConfirm.title')" show-back @back="goBack" />

    <div v-if="loading" class="waitlist-confirm__state" role="status"><VLoader /></div>

    <VEmptyState v-else-if="loadFailed" icon="warning" :title="t('common.loadError')">
      <template #action>
        <VButton size="sm" @click="load">{{ t('common.retry') }}</VButton>
      </template>
    </VEmptyState>
    <VEmptyState
      v-else-if="!entry"
      icon="warning"
      :title="t('user.screens.waitlistConfirm.notFound.title')"
      :description="t('user.screens.waitlistConfirm.notFound.text')"
    >
      <template #action>
        <VButton size="sm" @click="goHome">{{ t('common.backHome') }}</VButton>
      </template>
    </VEmptyState>

    <template v-else>
      <VCard class="waitlist-confirm__card">
        <h2 class="waitlist-confirm__title">{{ entry.practice.title }}</h2>
        <p class="waitlist-confirm__meta">
          {{ formatFeedDateTime(entry.practice.scheduled_at, viewerTz) }}
          · {{ entry.practice.master_name }}
        </p>
      </VCard>

      <div v-if="state === 'open'" class="waitlist-confirm__body">
        <p class="waitlist-confirm__lead">
          {{ t('user.screens.waitlistConfirm.leadLine') }}
          <b>{{ formatFeedDateTime(entry.expires_at!, viewerTz) }}</b>.
        </p>
        <p v-if="toppedUpText" class="waitlist-confirm__lead" data-testid="waitlist-topped-up">
          {{ toppedUpText }}
        </p>
        <p v-if="payerNote" class="waitlist-confirm__lead" data-testid="waitlist-payer">
          {{ payerNote }}
        </p>
        <p
          v-if="shortOfMoney"
          class="waitlist-confirm__short"
          role="alert"
          data-testid="waitlist-short"
        >
          {{
            topupAvailable
              ? t('user.screens.waitlistConfirm.short')
              : t('user.screens.waitlistConfirm.shortNoTopup')
          }}
        </p>
        <VButton v-if="shortOfMoney && topupAvailable" block variant="secondary" @click="goTopup">{{
          t('user.screens.waitlistConfirm.topup')
        }}</VButton>
        <VButton block :loading="confirming" @click="onConfirm">{{
          t('user.screens.waitlistConfirm.confirm.cta')
        }}</VButton>
      </div>

      <div v-else class="waitlist-confirm__body">
        <p class="waitlist-confirm__lead" data-state>{{ STATE_TEXT[state] }}</p>
        <p v-if="toppedUpText" class="waitlist-confirm__lead" data-testid="waitlist-topped-up">
          {{ toppedUpText }}
        </p>
        <VButton block variant="secondary" @click="openPractice">{{
          t('user.screens.waitlistConfirm.openPractice')
        }}</VButton>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQueryCache } from '@pinia/colada'
import { backOrHome } from '@/router/backOrHome'
import { routeParam } from '@/router/routeParam'
import { getMyWaitlist } from '@/api/waitlist'
import { useBookingMade, useConfirmWaitlist } from '@/composables/queries/bookings'
import { invalidateAfter } from '@/composables/queries/invalidation'
import { ApiResponseError } from '@/api/client'
import { previewPurchase } from '@/api/bookings'
import { getPractice } from '@/api/practices'
import type {
  PracticeSummary,
  PreviewPurchaseResponse,
  WaitlistStatus,
  WaitlistWithPracticeResponse,
} from '@/api/types'
import { isOptionEnabled } from '@/platform/instance'
import { VButton, VCard, VEmptyState, VLoader } from '@/components/ui'
import { VHeader } from '@/components/layout'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { useAuthStore } from '@/stores/auth'
import { useBalanceStore } from '@/stores/balance'
import {
  bookingTopupTarget,
  clearBookingTopup,
  readBookingTopup,
  type BookingTopup,
} from '@/composables/bookingTopup'
import { formatFeedDateTime, formatMoney } from '@/utils/format'

type State = 'open' | 'expired' | 'converted' | 'waiting' | 'gone'

const STATE_TEXT: Record<Exclude<State, 'open'>, string> = {
  expired: t('user.screens.waitlistConfirm.state.expired'),
  converted: t('user.screens.waitlistConfirm.state.confirmed'),
  waiting: t('user.screens.waitlistConfirm.state.pending'),
  gone: t('user.screens.waitlistConfirm.state.unavailable'),
}

const route = useRoute()
const router = useRouter()
const toast = useToast()
const queryCache = useQueryCache()
const confirmSpot = useConfirmWaitlist()
const bookingMade = useBookingMade()
const waitlistId = computed(() => routeParam(route, 'id'))
const viewerTz = useViewerTimezone()
const balanceStore = useBalanceStore()
const authStore = useAuthStore()
/** The top-up screen exists only with the payments option on (FE-151). */
const topupAvailable = isOptionEnabled('payments')

const entry = ref<WaitlistWithPracticeResponse | null>(null)
const loading = ref(true)
/** The entry could not be read: an error state with Retry, not "not found" (FE-242). */
const loadFailed = ref(false)
const confirming = ref(false)
/** Who pays the confirmation, as a sentence; '' while unknown or nothing to pay. */
const payerNote = ref('')
/** The last quote (FE-437); null while unknown. Its paid_cents gives the shortfall. */
const quote = ref<PreviewPurchaseResponse | null>(null)
/** The last confirm was refused with `insufficient_balance`; cleared by the next press. */
const refusedShort = ref(false)
/** What a top-up for this spot has just credited (FE-561). */
const toppedUpCents = ref<number | null>(null)
/** The wallet's shortfall for this confirmation (BookingPopup's rule: the
 *  quote's paid_cents minus the balance), or null when it is unknown -- no
 *  quote, or the quote says a package or a company pays. */
const shortfallCents = computed((): number | null => {
  const q = quote.value
  if (!q || q.package_id || q.company_school_id) return null
  const short = q.paid_cents - balanceStore.balanceCents
  return short > 0 ? short : null
})

/** The server refused for money, or what a top-up brought still does not cover
 *  the price -- by the balance and the quote as they are now: either may arrive
 *  after the screen. */
const shortOfMoney = computed(
  () => refusedShort.value || (toppedUpCents.value !== null && shortfallCents.value !== null),
)
const toppedUpText = computed(() => {
  if (toppedUpCents.value === null) return ''
  const credited = t('user.screens.topup.paid.text', {
    amount: formatMoney(toppedUpCents.value, balanceStore.currency),
    balance: balanceStore.formattedBalance,
  })
  if (state.value !== 'open') return credited
  // Still short: there is nothing to confirm yet.
  const next = shortOfMoney.value
    ? t('user.screens.topup.booking.stillNotBooked')
    : t('user.screens.topup.booking.confirm')
  return `${credited} ${next}`
})

// The states of the statuses that need no clock; `notified` depends on expiry.
const STATE_BY_STATUS: Record<Exclude<WaitlistStatus, 'notified'>, State> = {
  expired: 'expired',
  converted: 'converted',
  waiting: 'waiting',
  left: 'gone',
  declined: 'gone',
  removed: 'gone',
}

const state = computed((): State => {
  const e = entry.value
  if (!e) return 'gone'
  if (e.status === 'notified') {
    return e.expires_at && new Date(e.expires_at).getTime() > Date.now() ? 'open' : 'expired'
  }
  // A status this build does not know reads as unavailable, with its text.
  return STATE_BY_STATUS[e.status] ?? 'gone'
})

async function load(): Promise<void> {
  loading.value = true
  loadFailed.value = false
  try {
    // Read before the await: the screen may be gone when the answer arrives.
    const id = waitlistId.value
    const page = await getMyWaitlist({ limit: 100 })
    entry.value = page.items.find((item) => item.id === id) ?? null
    if (entry.value && state.value === 'open') void readPayer(entry.value.practice)
    const topup = readBookingTopup(authStore.user?.id)
    if (topup?.credited && topup.waitlistId === id) {
      if (entry.value) void finishTopup(topup, entry.value.practice_id)
      else {
        // The spot is not in the list any more: nothing to confirm, and the
        // start of the app must stop leading here.
        clearBookingTopup(authStore.user?.id)
        toast.info(t('user.screens.topup.booking.closed'))
      }
    }
  } catch (e) {
    entry.value = null
    loadFailed.value = true
    toast.error(extractApiError(e, t('user.screens.waitlistConfirm.toast.loadFailed')))
  } finally {
    loading.value = false
  }
}

/** FE-561: back from a top-up made for this spot. Booked already -- the
 *  practice; otherwise say what was credited. */
async function finishTopup(topup: BookingTopup, practiceId: string): Promise<void> {
  clearBookingTopup(authStore.user?.id)
  const booked =
    state.value === 'converted' ||
    (await getPractice(practiceId).then(
      (practice) => practice.is_booked,
      () => false,
    ))
  // The person left while it was being read: nobody is moved.
  if (left) return
  if (booked) {
    bookingMade()
    openPractice()
    return
  }
  // The balance on screen may be older than the payment.
  void balanceStore.refresh()
  toppedUpCents.value = topup.amountCents
}

/** Ask who would pay (FE-437). Not awaited by the screen: the confirm button
 *  does not wait for the sentence beside it. */
async function readPayer(practice: PracticeSummary): Promise<void> {
  payerNote.value = ''
  quote.value = null
  if (!isOptionEnabled('payments') || practice.is_free) return
  try {
    showQuote(await previewPurchase(practice.id))
  } catch {
    payerNote.value = t('user.screens.packages.booking.unchecked')
  }
}

/** Keep the quote and say in a sentence who pays it. */
function showQuote(answer: PreviewPurchaseResponse): void {
  quote.value = answer
  if (answer.package_id) payerNote.value = t('user.screens.packages.booking.pays')
  else if (answer.company_school_id) {
    payerNote.value = t('user.screens.packages.booking.company')
  } else {
    payerNote.value = t('user.screens.packages.booking.balance', {
      price: formatMoney(answer.paid_cents, answer.currency),
    })
  }
}

/** FE-387: ask again who pays before a confirmation the company was to pay.
 *  False -- nothing is sent: either the spot is booked already, or the company
 *  no longer pays and the new payer is on screen. A failed read rejects, and
 *  nothing is sent. */
async function companyStillPays(practice: PracticeSummary): Promise<boolean> {
  const answer = await previewPurchase(practice.id)
  if (answer.company_school_id) return true
  if ((await getPractice(practice.id)).is_booked) {
    bookingMade()
    onConfirmed()
    return false
  }
  showQuote(answer)
  toast.info(t('user.screens.companyDue.changed'))
  void invalidateAfter(queryCache, 'companyCoverageLost')
  return false
}

async function onConfirm(): Promise<void> {
  if (confirming.value || !entry.value) return
  confirming.value = true
  refusedShort.value = false
  try {
    if (quote.value?.company_school_id && !(await companyStillPays(entry.value.practice))) return
    await confirmSpot.mutateAsync({ waitlistId: waitlistId.value })
    onConfirmed()
  } catch (e) {
    if (e instanceof ApiResponseError && e.code === 'insufficient_balance') {
      // The hold is unchanged: no re-read, the button stays for after the top-up.
      refusedShort.value = true
      // The shown balance may be stale; the shortfall is read from it.
      void balanceStore.refresh()
      return
    }
    if (e instanceof ApiResponseError && e.status === 400) {
      await load() // expired / spot taken / not notified -- the entry tells
      return
    }
    if (e instanceof ApiResponseError && e.status === 404) {
      entry.value = null
      return
    }
    toast.error(extractApiError(e, t('user.screens.waitlistConfirm.toast.confirmFailed')))
  } finally {
    confirming.value = false
  }
}

function onConfirmed(): void {
  toast.success(t('user.screens.waitlistConfirm.toast.confirmed'))
  openPractice()
}

function openPractice(): void {
  if (!entry.value) return
  void router.push({ name: 'practice-detail', params: { id: entry.value.practice_id } })
}

function goTopup(): void {
  if (!entry.value) return
  const spot = { practiceId: entry.value.practice_id, waitlistId: waitlistId.value }
  void router.push(bookingTopupTarget(spot, shortfallCents.value))
}

function goHome(): void {
  void router.push({ name: 'user-dashboard' })
}

function goBack(): void {
  backOrHome(router, 'user-dashboard')
}

/** The person has left the screen: an answer arriving late moves nobody (FE-561). */
let left = false
onBeforeUnmount(() => {
  left = true
})

onMounted(load)
</script>

<style scoped>
.waitlist-confirm {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4);
}
.waitlist-confirm__state {
  display: flex;
  justify-content: center;
  padding: var(--space-8) 0;
}
.waitlist-confirm__title {
  margin: 0 0 var(--space-1);
  font-size: var(--velo-fs-20);
}
.waitlist-confirm__meta {
  margin: 0;
  color: var(--velo-text-secondary);
}
.waitlist-confirm__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.waitlist-confirm__lead {
  margin: 0;
}
.waitlist-confirm__short {
  margin: 0;
  color: var(--velo-error-text);
}
</style>
