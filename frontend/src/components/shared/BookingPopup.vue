<!--
  VELO Frontend -- BookingPopup Component (Phase F4.1, fixed F5 review)

  Purchase flow popup built on VModal.

  Flow:
    1. Shows practice summary (title, date, master, price)
    2. Optional promo code input + "OK" -> preview-purchase API
    3. Displays discount if promo applied
    4. Pay button (i18n:booking.cta.pay) -> purchase API (booking + ledger)
    5. Error handling: insufficient balance, full, already booked

  FE-437: with payments on, a paid practice asks preview-purchase on open who
  pays it (BE-307): a package of sessions (`package_id`), the person's company
  (`company_school_id`) or their balance. Nothing is deducted in the first two,
  so neither the balance warning nor the top-up redirect applies. A quote that
  never came says so and leaves the decision to the purchase itself. A quote is
  not a promise: if the package was promised and the purchase spent the balance
  instead (the package got used up in between), the toast says so.

  FE-387: a company's limit runs out in between too, and then the person's
  money would go. So a quote that named the company is asked again right before
  the purchase: a changed one is shown and waits for a second tap. What still
  slips through (between that read and the server's own decision) is said by
  the toast. The preview does not count the person's own booking in, so after a
  lost answer it would ask for money for what the company already has: the
  practice (is_booked) is read first, and a booking found there ends the popup
  as booked. With the limit used up (`companyLimitSpent`) the popup says the
  person pays, shows their balance and names the price on the button.

  F5 review fixes:
    C-2: Double tap guard (if purchasing return early)
    C-3: Refresh balance on popup open (watch props.open)

  FE-446: with `request` the popup sends a request to the master instead of
  booking (a person who came by the one-time link of a one-on-one session). The
  quote, the balance check and the way to the top-up are the booking's.

  FE-561: the way to the top-up carries the session, and back from it the popup
  opens again with `toppedUpCents`: the money is on the balance, nothing is
  booked yet.

  Props:
    practice   -- PracticeResponse from the detail view
    open       -- controls visibility (v-model pattern via emit)
    request    -- send a request for the session instead of booking it
    companyLimitSpent -- the person's company pays no more: its limit is used up
    toppedUpCents -- the amount a top-up for this session has just credited

  Emits:
    close      -- close the popup
    purchased  -- purchase succeeded (parent refreshes data)
    requested  -- the request is sent (parent shows it)
    stale      -- the server says the request cannot be made (parent rereads)
-->

<template>
  <VModal :open="open" @close="onClose">
    <h2 class="popup__title velo-type-title">
      {{ request ? t('booking.request.title') : t('booking.title') }}
    </h2>

    <!-- Summary -->
    <div class="popup__summary">
      <div class="popup__row">
        <span class="popup__label">{{ t('booking.labels.practice') }}</span>
        <span class="popup__value">{{ practice.title }}</span>
      </div>
      <div class="popup__row">
        <span class="popup__label">{{ t('booking.labels.date') }}</span>
        <span class="popup__value">{{ formattedDate }}</span>
      </div>
      <div class="popup__row">
        <span class="popup__label">{{ t('booking.labels.master') }}</span>
        <span class="popup__value">{{ practice.master_name }}</span>
      </div>
    </div>

    <!-- Promo code (hidden while PROMO_ENABLED is off, utils/promoFlag.ts) -->
    <div v-if="PROMO_ENABLED" class="popup__promo">
      <input
        v-model.trim="promoCode"
        type="text"
        class="popup__promo-input"
        maxlength="50"
        autocomplete="off"
        autocapitalize="characters"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="done"
        :placeholder="t('booking.promoPlaceholder')"
        :aria-label="t('booking.promoPlaceholder')"
        :disabled="purchasing"
        @keydown.enter="onApplyPromo"
      />
      <VButton
        size="sm"
        variant="secondary"
        :loading="previewing"
        :disabled="!promoCode || purchasing"
        @click="onApplyPromo"
      >
        OK
      </VButton>
    </div>

    <!-- Promo result -->
    <div v-if="PROMO_ENABLED && promoApplied" class="popup__discount">
      <span class="popup__discount-label">{{ t('booking.discount', { n: discountPercent }) }}</span>
      <span class="popup__discount-value"> −{{ formattedDiscount }} </span>
    </div>

    <!-- FE-561: back from the top-up; the booking is still to be confirmed -->
    <p v-if="toppedUpText" class="popup__payer" data-testid="booking-topped-up">
      {{ toppedUpText }}
    </p>

    <!-- Who pays when it is not the balance (FE-437) -->
    <p v-if="payerNote" class="popup__payer" data-testid="booking-payer">{{ payerNote }}</p>

    <!-- FE-387: the company's limit is used up, so the person's own balance pays -->
    <div
      v-if="selfPaysCompany && !insufficientBalance"
      class="popup__balance"
      data-testid="booking-balance"
    >
      <span class="popup__label">{{ t('user.screens.companyDue.balance') }}</span>
      <span class="popup__value">{{ balanceStore.formattedBalance }}</span>
    </div>

    <!-- What a request is, and that the balance is charged before the answer (FE-446) -->
    <div v-if="request" class="popup__payer" data-testid="booking-request">
      <p class="popup__request-line">{{ t('booking.request.note') }}</p>
      <p v-if="holdsBalance" class="popup__request-line">{{ t('booking.request.hold') }}</p>
    </div>

    <!-- Total -->
    <div class="popup__total">
      <span class="popup__total-label">{{ t('booking.labels.total') }}</span>
      <span class="popup__total-value velo-type-heading">{{ formattedTotal }}</span>
    </div>

    <!-- Insufficient balance warning -->
    <div v-if="insufficientBalance" class="popup__warning">
      {{ t('booking.insufficientBalance', { balance: balanceStore.formattedBalance }) }}
    </div>

    <!-- Actions -->
    <div class="popup__actions">
      <VButton
        variant="primary"
        size="lg"
        block
        :loading="purchasing || quoting"
        :disabled="purchasing || previewing || quoting"
        @click="onPurchase"
      >
        {{ purchaseButtonText }}
      </VButton>
      <VButton variant="ghost" block :disabled="purchasing" @click="onClose">
        {{ t('ui.cancel') }}
      </VButton>
    </div>
  </VModal>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useQueryCache } from '@pinia/colada'
import { VModal, VButton } from '@/components/ui'
import { useToast } from '@/composables/useToast'
import { useBalanceStore } from '@/stores/balance'
import { bookingTopupTarget } from '@/composables/bookingTopup'
import { previewPurchase } from '@/api/bookings'
import { getPractice } from '@/api/practices'
import { createOneOnOneRequest } from '@/api/oneOnOne'
import { useBookingMade, usePurchaseBooking } from '@/composables/queries/bookings'
import { ApiResponseError } from '@/api/client'
import { isOptionEnabled } from '@/platform/instance'
import { extractApiError } from '@/composables/useApiError'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { invalidateAfter } from '@/composables/queries/invalidation'
import { formatDate, formatMoney } from '@/utils/format'
import { PROMO_ENABLED } from '@/utils/promoFlag'
import type {
  OneOnOneRequestResponse,
  PracticeResponse,
  PreviewPurchaseResponse,
} from '@/api/types'

const props = withDefaults(
  defineProps<{
    practice: PracticeResponse
    open: boolean
    /** Send a request for the session instead of booking it (FE-446). */
    request?: boolean
    /** The person's company pays no more here: its limit is used up (FE-387). */
    companyLimitSpent?: boolean
    /** What a top-up for this session has just credited, minor units (FE-561). */
    toppedUpCents?: number | null
  }>(),
  { request: false, companyLimitSpent: false, toppedUpCents: null },
)

const emit = defineEmits<{
  close: []
  purchased: []
  /** Race: the spots filled up while the user was reading or booking
   *  (backend practice_full). The parent shows the fullscreen sold-out
   *  state (i18n:shared.soldOut.title). */
  soldOut: []
  /** The request is sent; the server's answer (FE-446). */
  requested: [request: OneOnOneRequestResponse]
  /** The server refused the request as no longer possible (FE-446). */
  stale: []
}>()

const router = useRouter()
const toast = useToast()
const balanceStore = useBalanceStore()
const purchaseBooking = usePurchaseBooking()
const bookingMade = useBookingMade()
const queryCache = useQueryCache()
// tz-i18n phase 2 (2.2a): template labels + CTA + toasts via booking.* keys.

// -- State --
const promoCode = ref('')
const previewing = ref(false)
const purchasing = ref(false)
const preview = ref<PreviewPurchaseResponse | null>(null)
/** The quote of who pays (FE-437) is in flight. */
const quoting = ref(false)
/** The quote never came: the popup does not know who pays. */
const unchecked = ref(false)
/** The second read found that the company no longer pays (FE-387). */
const coverageLost = ref(false)
/** A company-paid purchase got no answer, so it may be booked. Outlives a
 *  close of the popup, as the booking does (FE-387). */
let unanswered = false
/** Bumps on every read and reset; a superseded answer is dropped. */
let quoteEpoch = 0

// -- Computed --
// [FE-52] The date renders in the VIEWER's own profile timezone (the F5
// product decision: the profile decides, same as the calendar cards and the
// bookings list). Formatting via practice.timezone showed the MASTER's wall
// clock -- a Berlin viewer was offered "15:00" for a practice that starts at
// noon their time. scheduled_at stays the UTC instant it is; only the
// rendering zone changes.
const viewerTimezone = useViewerTimezone()

const formattedDate = computed(() => formatDate(props.practice.scheduled_at, viewerTimezone.value))

const promoApplied = computed(() => preview.value !== null && preview.value.discount_cents > 0)

const discountPercent = computed(() => preview.value?.discount_percent ?? 0)

const formattedDiscount = computed(() => {
  if (!preview.value) return ''
  return formatMoney(preview.value.discount_cents, preview.value.currency)
})

/** Final price to pay (after promo discount if applied). */
const totalCents = computed(() => preview.value?.paid_cents ?? props.practice.price_cents)

const totalCurrency = computed(() => preview.value?.currency ?? props.practice.currency)

const formattedTotal = computed(() => formatMoney(totalCents.value, totalCurrency.value))

const packagePays = computed(() => Boolean(preview.value?.package_id))

const companyPays = computed(() => Boolean(preview.value?.company_school_id))

/** The person pays because their company's limit is used up (FE-387). */
const selfPaysCompany = computed(
  () =>
    (props.companyLimitSpent || coverageLost.value) &&
    preview.value !== null &&
    !companyPays.value &&
    !packagePays.value,
)

const payerNote = computed(() => {
  if (packagePays.value) return t('user.screens.packages.booking.pays')
  if (companyPays.value) return t('user.screens.packages.booking.company')
  if (selfPaysCompany.value) return t('user.screens.companyDue.selfPays')
  if (unchecked.value) return t('user.screens.packages.booking.unchecked')
  return ''
})

/** The balance is what would pay. Unknown while the quote is out or never came. */
const balancePays = computed(
  () =>
    !props.practice.is_free &&
    !quoting.value &&
    !unchecked.value &&
    !packagePays.value &&
    !companyPays.value,
)

/** The balance is short of what it would be charged. Not said while the payer
 *  is unknown, nor when a package or the company pays. */
const insufficientBalance = computed(
  () => balancePays.value && !balanceStore.hasEnough(totalCents.value),
)

/** What was credited, and that the booking is still ahead (FE-561). */
const toppedUpText = computed(() => {
  if (props.toppedUpCents === null) return ''
  const credited = t('user.screens.topup.paid.text', {
    amount: formatMoney(props.toppedUpCents, balanceStore.currency),
    balance: balanceStore.formattedBalance,
  })
  // Still short: there is nothing to confirm, the warning below says why.
  if (insufficientBalance.value) {
    return `${credited} ${t('user.screens.topup.booking.stillNotBooked')}`
  }
  const next = props.request
    ? t('user.screens.topup.booking.notSent')
    : t('user.screens.topup.booking.confirm')
  return `${credited} ${next}`
})

/** A request sent now takes the price from the balance (FE-446). */
const holdsBalance = computed(() => balancePays.value && !insufficientBalance.value)

// tz-whitelabel §4: an instance with the payments option off (FE-151) has no topup
// screen -- the insufficient-balance path degrades to the plain pay CTA and
// the honest backend rejection instead of a redirect into the missing route.
const paymentsOn = isOptionEnabled('payments')
/** The top-up screen exists with the payments option. */
const topupAvailable = paymentsOn

const purchaseButtonText = computed(() => {
  if (insufficientBalance.value && topupAvailable) return t('booking.cta.topup')
  if (props.request) return t('booking.request.cta')
  if (packagePays.value) return t('user.screens.packages.booking.cta')
  if (props.practice.is_free || companyPays.value) return t('booking.cta.signup')
  if (selfPaysCompany.value) {
    return t('user.screens.companyDue.payFromBalance', { price: formattedTotal.value })
  }
  return t('booking.cta.pay')
})

// -- The quote: who pays this booking (FE-437) --
async function readQuote(): Promise<void> {
  const epoch = ++quoteEpoch
  preview.value = null
  unchecked.value = false
  coverageLost.value = false
  quoting.value = false
  if (!paymentsOn || props.practice.is_free) return
  quoting.value = true
  try {
    const answer = await previewPurchase(props.practice.id)
    if (epoch === quoteEpoch) preview.value = answer
  } catch {
    if (epoch === quoteEpoch) unchecked.value = true
  } finally {
    if (epoch === quoteEpoch) quoting.value = false
  }
}

// -- C-3: Refresh balance when popup opens (prevents stale cache) --
// Below the declarations it reads: an already open popup runs it at once.
watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return
    void balanceStore.refresh()
    void readQuote()
  },
  { immediate: true },
)

// -- Actions --

function onClose(): void {
  if (purchasing.value) return
  resetState()
  emit('close')
}

function resetState(): void {
  quoteEpoch++
  quoting.value = false
  unchecked.value = false
  promoCode.value = ''
  preview.value = null
  previewing.value = false
  purchasing.value = false
}

async function onApplyPromo(): Promise<void> {
  if (!promoCode.value || previewing.value) return

  previewing.value = true
  try {
    preview.value = await previewPurchase(props.practice.id, promoCode.value)
  } catch (e) {
    preview.value = null
    toast.error(extractApiError(e, t('booking.toast.promoFailed')))
  } finally {
    previewing.value = false
  }
}

/** Leave for the top-up screen. FE-379: the shortfall goes along; the screen
 *  puts it in the amount field (inside the limits velpay gives). FE-561: so
 *  does the session, to come back to. */
function goToTopup(shortfallCents: number): void {
  resetState()
  emit('close')
  void router.push(
    bookingTopupTarget({ practiceId: props.practice.id, waitlistId: null }, shortfallCents),
  )
}

/** FE-446: ask the master for the session. A wallet that pays is held now. */
async function sendRequest(): Promise<void> {
  purchasing.value = true
  try {
    const sent = await createOneOnOneRequest(props.practice.id)
    resetState()
    emit('requested', sent)
  } catch (e) {
    const refused = e instanceof ApiResponseError ? e : null
    if (refused?.code === 'insufficient_balance' && topupAvailable) {
      // The quote did not foresee it (none came, or the balance moved).
      await balanceStore.refresh()
      goToTopup(props.practice.price_cents - balanceStore.balanceCents)
    } else if (refused?.code === 'practice_not_open' || refused?.status === 404) {
      toast.error(t('booking.request.closed'))
      resetState()
      emit('close')
      emit('stale')
    } else {
      toast.error(extractApiError(e, t('booking.request.failed')))
      // The payer may have changed under the popup (a package used up).
      void readQuote()
    }
  } finally {
    await balanceStore.refresh()
    purchasing.value = false
  }
}

/**
 * FE-387: an earlier tap may have booked although the popup never heard. True
 * -- the practice is booked, and the popup has finished as a booking. Rejects
 * when the practice cannot be read.
 */
async function finishIfBooked(): Promise<boolean> {
  const { is_booked } = await getPractice(props.practice.id)
  if (!is_booked) return false
  bookingMade()
  toast.success(t('booking.toast.booked'))
  resetState()
  emit('purchased')
  return true
}

/**
 * FE-387: ask again who pays, right before sending what the company was to
 * pay. True -- it still does. Otherwise nothing is sent: either the new
 * figures are on screen and wait for a second tap, or the read failed (said by
 * a toast) and the company's quote stays for another try.
 */
async function companyStillPays(): Promise<boolean> {
  try {
    const answer = await previewPurchase(props.practice.id)
    if (answer.company_school_id) return true
    // The limit may be used up by this person's own booking.
    if (await finishIfBooked()) return false
    preview.value = answer
    coverageLost.value = true
    toast.info(t('user.screens.companyDue.changed'))
    void invalidateAfter(queryCache, 'companyCoverageLost')
  } catch (e) {
    toast.error(extractApiError(e, t('booking.toast.bookingError')))
  }
  return false
}

async function onPurchase(): Promise<void> {
  // C-2: Guard against double tap / rapid clicks.
  if (purchasing.value) return
  purchasing.value = true

  // FE-387: after an unanswered company-paid purchase, ask the practice before
  // anything is sent or paid for.
  if (unanswered) {
    try {
      if (await finishIfBooked()) return
    } catch (e) {
      toast.error(extractApiError(e, t('booking.toast.bookingError')))
      purchasing.value = false
      return
    }
  }

  // Redirect to topup if insufficient balance (tz-whitelabel §4: only when
  // the payments option is on, FE-151; otherwise the attempt falls through
  // to the backend's own insufficient-funds error -- never a 404 redirect).
  if (insufficientBalance.value && topupAvailable) {
    goToTopup(totalCents.value - balanceStore.balanceCents)
    return
  }

  const promisedPackage = packagePays.value
  const promisedCompany = companyPays.value
  if (promisedCompany && !(await companyStillPays())) {
    purchasing.value = false
    return
  }

  if (props.request) {
    await sendRequest()
    return
  }

  try {
    const appliedPromo = promoApplied.value ? promoCode.value : undefined
    // FE-151: with the payments option off the purchase router is closed
    // (BE-182); the bookings router runs the same booking service and stays
    // open -- a free practice is still bookable.
    const purchase = await purchaseBooking.mutateAsync({
      practiceId: props.practice.id,
      ...(appliedPromo !== undefined ? { promoCode: appliedPromo } : {}),
      viaPurchase: topupAvailable,
    })

    const fromBalance = !!purchase && !purchase.package_id && !purchase.company_school_id
    if (promisedPackage && fromBalance) {
      toast.info(t('user.screens.packages.booking.paidFromBalance'))
    } else if (promisedCompany && fromBalance) {
      toast.info(t('user.screens.companyDue.paidFromBalance'))
    } else toast.success(t('booking.toast.booked'))
    resetState()
    emit('purchased')
  } catch (e) {
    // FE-387: no answer about a booking the company was to pay (network,
    // timeout, a gateway) -- it may be made.
    if (promisedCompany && !(e instanceof ApiResponseError && e.status < 500)) {
      unanswered = true
      // A practice that cannot be read now is asked again on the next tap.
      if (await finishIfBooked().catch(() => false)) return
    }
    if (e instanceof ApiResponseError) {
      // F-03: switch on machine-readable code instead of string-matching message.
      // Backend sets unique codes via BadRequestError("...", code="...").
      // insufficient_balance no longer needs its own branch (B8, PROMPT
      // №746): its phrase now lives in errorMessages.ts and the generic
      // extractApiError() branch below finds it there.
      if (e.code === 'practice_full') {
        // The spots filled up in the race: close the popup and raise the
        // fullscreen sold-out state (i18n:shared.soldOut.title) instead of
        // a toast. Operator decision of 2026-06-04.
        resetState()
        emit('close')
        emit('soldOut')
      } else if (e.status === 409) {
        toast.error(t('booking.toast.alreadyBooked'))
      } else {
        // B8 (PROMPT №746): was toast.error(e.detail) -- the backend's raw,
        // often-English message. extractApiError() now looks e.code up in
        // the errors catalog first; an unmapped code falls back to this
        // phrase (booking.toast.purchaseFailed), never to e.detail.
        toast.error(extractApiError(e, t('booking.toast.purchaseFailed')))
        // The payer may have changed under the popup (a package used up).
        void readQuote()
      }
    } else {
      toast.error(t('booking.toast.bookingError'))
    }
  } finally {
    // F-02: always refresh balance -- on success deduction is confirmed,
    // on error a concurrent operation may have changed it.
    await balanceStore.refresh()
    purchasing.value = false
  }
}
</script>

<style scoped>
/* [FE-300] The design's rhythm: 25 from the title to the details, 15 between the
   details and the total (and between the rows), 35 from the total to the buttons.
   The title and the total are the Title and Heading roles (.velo-type-*). */
.popup__title {
  font-family: var(--font-body);
  color: var(--velo-text-primary);
  margin: 0 0 var(--velo-gap-25);
}

/* Summary rows */
.popup__summary {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-15);
  margin-bottom: var(--velo-gap-15);
}

.popup__row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  padding: var(--space-2) 0;
}

.popup__row + .popup__row {
  border-top: 1px solid var(--velo-border-light);
}

.popup__label {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-muted);
}

.popup__value {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  text-align: right;
  max-width: 60%;
}

/* Promo input */
.popup__promo {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}

.popup__promo-input {
  flex: 1;
  padding: var(--velo-gap-11) var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  background: var(--velo-glass-blue-15);
  border: 2px solid transparent;
  border-radius: var(--velo-radius-badge);
  transition: border-color var(--transition-fast);
}

.popup__promo-input:focus {
  outline: none;
  border-color: var(--velo-border-input-focus);
}

/* [FE-25] Readable placeholder token (same contract as VInput/VTextarea). */
.popup__promo-input::placeholder {
  color: var(--velo-text-placeholder);
}

/* Discount line */
.popup__discount {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-2) var(--space-3);
  margin-bottom: var(--space-4);
  background: var(--velo-glass-teal-30);
  border-radius: var(--radius-md);
}

.popup__discount-label {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-success);
}

.popup__discount-value {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-success);
}

/* Who pays (FE-437) */
.popup__payer {
  margin: 0 0 var(--velo-gap-15);
  padding: var(--space-3);
  background: var(--velo-glass-teal-30);
  border-radius: var(--radius-md);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

/* The person's own balance, when the company's limit is used up (FE-387). */
.popup__balance {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: var(--velo-gap-15);
}

/* A request's note (FE-446): the payer line's plate, two lines at most. */
.popup__request-line {
  margin: 0;
}

.popup__request-line + .popup__request-line {
  margin-top: var(--space-2);
}

/* Total */
.popup__total {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-2) 0;
  margin-bottom: calc(var(--velo-gap-25) + var(--velo-gap-10));
  border-top: 1px solid var(--velo-border-light);
}

.popup__total-label {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.popup__total-value {
  font-family: var(--font-body);
  color: var(--velo-primary);
}

/* Warning */
.popup__warning {
  padding: var(--space-3);
  margin-bottom: var(--space-4);
  background: var(--velo-glass-peach-40);
  border: 1px solid var(--velo-warning);
  border-radius: var(--radius-md);
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-warning-text);
}

/* Actions */
.popup__actions {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-10);
}
</style>
