<!--
  VELO Frontend -- TopupView (Phase F5, fixed F5 review; velpay window FE-379)

  Balance top-up through velpay. The person never leaves the app:
    - the amount: preset amounts and a custom one, both kept inside the
      limits the backend gives (GET /payments/topup/options). The screen has
      NO limit constants (the one number it holds is the 32-bit ceiling for
      reading ?amount_cents=, not a limit of the top-up): with no answer it
      shows the failure, not a guess;
    - "Top up" issues an invoice (POST /payments/topup, one Idempotency-Key
      per attempt) and shows velpay's payment page in a window over the app
      (VelpayWindow); under the window the screen waits;
    - the outcome is read at the backend only (useTopupFlow): paid ->
      balance refreshed; failed -> the text of the velpay code (the
      i18n:user.screens.topup.refusal.* keys, overridable by the brand's
      texts package); not confirmed in time -> an honest "not yet".

  A shortfall from a booking arrives as ?amount_cents= and fills the amount
  field (kept inside the limits).

  FE-561: a top-up for a booking also carries the session (?practice_id=,
  ?waitlist_id= for a freed spot). The invoice is remembered on the device
  (composables/bookingTopup.ts): a screen opened anew waits for its outcome
  instead of drawing the form, and once it is credited the person is taken to
  that booking's confirmation (a session booked already: to the session). A
  top-up from anywhere else carries none of this.

  F5 review fixes:
    W-27: Use formatMoney instead of local formatEur

  Route: /user/topup (name: 'user-topup')
-->

<template>
  <div class="topup">
    <!-- A11Y-AUDIT-20260810 P1: no page-level visible title anywhere on this
         screen (the balance label, i18n:user.screens.topup.balanceLabel, and
         the amount title, i18n:user.screens.topup.amount.title, are
         section-level labels, not a page title) -- sr-only heading so
         screen-reader users navigating by heading still get a page label for
         this screen. -->
    <h1 class="velo-sr-only">{{ t('user.screens.topup.title') }}</h1>
    <!-- Balance -->
    <div class="topup__balance">
      <span class="topup__balance-label">{{ t('user.screens.topup.balanceLabel') }}</span>
      <span class="topup__balance-value">{{ balanceStore.formattedBalance }}</span>
    </div>

    <!-- The window is open or has just closed: the screen waits for the outcome. -->
    <div
      v-if="phase === 'window' || phase === 'waiting'"
      class="topup__state"
      role="status"
      aria-live="polite"
    >
      <VLoader size="md" />
      <p class="topup__state-title">
        {{
          phase === 'window'
            ? t('user.screens.topup.waiting.title')
            : t('user.screens.topup.waiting.checking')
        }}
      </p>
      <p class="topup__state-text">
        {{
          phase === 'window'
            ? t('user.screens.topup.waiting.text')
            : t('user.screens.topup.waiting.checkingText')
        }}
      </p>
      <p
        v-if="booking && phase === 'waiting'"
        class="topup__state-text"
        data-testid="topup-booking"
      >
        {{ t('user.screens.topup.booking.notBooked') }}
      </p>
      <VButton v-if="phase === 'waiting'" variant="outline" @click="flow.reset()">
        {{ t('user.screens.topup.waiting.back') }}
      </VButton>
    </div>

    <!-- Paid -->
    <VEmptyState
      v-else-if="phase === 'paid'"
      icon="success"
      :title="t('user.screens.topup.paid.title')"
      :description="paidText"
    >
      <VButton variant="primary" @click="onDone">{{ t('user.screens.topup.paid.done') }}</VButton>
    </VEmptyState>

    <!-- Failed: the text of the velpay code -->
    <VEmptyState
      v-else-if="phase === 'failed'"
      icon="warning"
      :title="t('user.screens.topup.failed.title')"
      :description="failedText"
    >
      <div class="topup__state-actions">
        <VButton v-if="canReopen" variant="primary" @click="flow.reopen()">
          {{ t('user.screens.topup.failed.retry') }}
        </VButton>
        <VButton v-else-if="canAskAgain" variant="primary" @click="flow.recheck()">
          {{ t('user.screens.topup.unconfirmed.check') }}
        </VButton>
        <VButton :variant="canReopen || canAskAgain ? 'outline' : 'primary'" @click="flow.reset()">
          {{ t('user.screens.topup.failed.again') }}
        </VButton>
      </div>
    </VEmptyState>

    <!-- Not confirmed within the waiting budget: nothing is claimed either way -->
    <VEmptyState
      v-else-if="phase === 'unconfirmed'"
      icon="empty"
      :title="t('user.screens.topup.unconfirmed.title')"
      :description="unconfirmedText"
    >
      <div class="topup__state-actions">
        <VButton variant="primary" @click="flow.recheck()">
          {{ t('user.screens.topup.unconfirmed.check') }}
        </VButton>
        <VButton variant="outline" @click="flow.reset()">
          {{ t('user.screens.topup.unconfirmed.ok') }}
        </VButton>
      </div>
    </VEmptyState>

    <!-- Limits are loading -->
    <VLoader v-else-if="optionsLoading" class="topup__loader" size="lg" />

    <!-- Limits did not load -->
    <VEmptyState
      v-else-if="optionsFailed && !noMethod"
      icon="warning"
      :title="t('common.loadError')"
      :description="optionsError"
    >
      <VButton size="sm" @click="optionsQuery.refetch()">
        {{ t('user.screens.topup.retry') }}
      </VButton>
    </VEmptyState>

    <!-- No channel is available: the top-up is closed for now -->
    <VEmptyState
      v-else-if="noMethod"
      icon="empty"
      :title="t('user.screens.topup.unavailable.title')"
      :description="t('user.screens.topup.unavailable.text')"
    >
      <VButton size="sm" @click="optionsQuery.refetch()">
        {{ t('user.screens.topup.retry') }}
      </VButton>
    </VEmptyState>

    <template v-else-if="limits">
      <!-- Preset amounts -->
      <div class="topup__section-title">{{ t('user.screens.topup.amount.title') }}</div>
      <div v-if="visiblePresets.length" class="topup__presets">
        <button
          v-for="preset in visiblePresets"
          :key="preset"
          class="topup__preset"
          :class="{ 'topup__preset--active': selectedCents === preset && !customMode }"
          @click="selectPreset(preset)"
        >
          {{ formatMoney(preset, currency) }}
        </button>
      </div>

      <!-- Custom amount -->
      <div class="topup__custom">
        <button
          v-if="visiblePresets.length"
          type="button"
          class="topup__custom-toggle"
          :class="{ 'topup__custom-toggle--active': customMode }"
          :aria-pressed="customMode"
          @click="enableCustom"
        >
          {{ t('user.screens.topup.otherAmount') }}
        </button>
        <VInput
          v-if="customMode"
          ref="customInput"
          :model-value="customValue"
          kind="decimal"
          :error="amountError"
          @update:model-value="onCustomInput"
        >
          <template #prefix>{{ currencySign(currency) }}</template>
        </VInput>
        <p class="topup__limits">
          {{
            t('user.screens.topup.amount.limits', {
              min: formatMoney(limits.min, currency),
              max: formatMoney(limits.max, currency),
            })
          }}
        </p>
      </div>

      <!-- Action -->
      <div class="topup__action">
        <VButton
          variant="primary"
          size="lg"
          block
          :loading="starting"
          :disabled="!canSubmit"
          @click="onTopup"
        >
          {{ t('user.screens.topup.topupCta', { label: selectedLabel }) }}
        </VButton>
      </div>
    </template>

    <VelpayWindow
      :open="phase === 'window'"
      :url="invoice?.url ?? null"
      :external-hosts="optionsQuery.data.value?.external_hosts ?? []"
      @close="flow.windowClosed()"
    />
  </div>
</template>

<script setup lang="ts">
import { INSTANCE } from '@/platform/instance'
import { t } from '@/locales'
import { ref, computed, nextTick, onBeforeUnmount, onMounted, watch } from 'vue'
import { useQuery } from '@pinia/colada'
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import { VButton, VEmptyState, VInput, VLoader } from '@/components/ui'
import VelpayWindow from '@/components/shared/VelpayWindow.vue'
import { useAuthStore } from '@/stores/auth'
import { useBalanceStore } from '@/stores/balance'
import {
  bookingScreenTarget,
  clearBookingTopup,
  type BookingSession,
  readBookingTopup,
  saveBookingTopup,
  setBookingTopupReturn,
} from '@/composables/bookingTopup'
import { getPractice } from '@/api/practices'
import { useToast } from '@/composables/useToast'
import { useTopupFlow } from '@/composables/useTopupFlow'
import { topupOptionsQuery } from '@/composables/queries/payments'
import { screenQueryState } from '@/composables/queries/screenState'
import { ApiResponseError } from '@/api/client'
import { extractApiError } from '@/composables/useApiError'
import { historyBackPath, historyHasBack } from '@/platform/history'
import { formatMoney } from '@/utils/format'
import { amountStringToCents, centsToAmountString, currencySign } from '@/utils/currency'
import { topupRefusalText } from '@/utils/topupRefusal'
import { amountDraft, isAmount } from '@/utils/inputRules'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const balanceStore = useBalanceStore()
const toast = useToast()

// -- Constants --
/** Quick picks in minor units (5, 10, 20, 50). Not limits: a pick outside the backend's limits is not shown. */
const PRESETS = [500, 1000, 2000, 5000]
/** The pick selected first when it fits the limits. */
const DEFAULT_PRESET = 1000
/** The ceiling of a number the backend can read (a 32-bit signed integer): it only bounds what ?amount_cents= may carry. */
const MAX_AMOUNT_CENTS = 2 ** 31 - 1

// -- Data --
const optionsQuery = useQuery(topupOptionsQuery)
const { loading: optionsLoading, failed: optionsFailed } = screenQueryState(optionsQuery)
const flow = useTopupFlow()
const { phase, invoice, status, failureCode, starting, canReopen } = flow

/** A value of the address's query, or null. */
function queryText(name: string): string | null {
  const raw = route.query[name]
  const text = Array.isArray(raw) ? raw[0] : raw
  return typeof text === 'string' && text !== '' ? text : null
}

/** The session this top-up is for (FE-561); null for a top-up from anywhere else. */
const practiceId = queryText('practice_id')
const booking: BookingSession | null =
  practiceId === null ? null : { practiceId, waitlistId: queryText('waitlist_id') }

/** The instance's currency as the options name it (lowercase ISO 4217). */
const currency = computed(() => optionsQuery.data.value?.currency ?? INSTANCE.currency)

/** The amount limits; null while unknown and when no channel is available. */
const limits = computed(() => {
  const options = optionsQuery.data.value
  if (!options || options.min_cents === null || options.max_cents === null) return null
  return { min: options.min_cents, max: options.max_cents }
})

/**
 * The top-up is closed for now: no channel is available (the options say so,
 * or the backend refused with `no_payment_method`) or no payment service is
 * connected (`no_payment_service`). A deliberate state, not a load failure.
 */
const noMethod = computed(() => {
  const error = optionsQuery.error.value
  if (
    error instanceof ApiResponseError &&
    (error.code === 'no_payment_method' || error.code === 'no_payment_service')
  ) {
    return true
  }
  return optionsQuery.data.value !== undefined && limits.value === null
})

const optionsError = computed(() =>
  extractApiError(optionsQuery.error.value, t('user.screens.topup.error.optionsFailed')),
)

// -- State --
const selectedCents = ref(0)
const customMode = ref(false)
const customValue = ref('')
const customInput = ref<{ focus: () => void } | null>(null)

// -- Computed --
const visiblePresets = computed(() => {
  const range = limits.value
  if (range === null) return []
  return PRESETS.filter((cents) => cents >= range.min && cents <= range.max)
})

// FP-03: amountStringToCents() avoids IEEE-754 float precision trap.
// parseFloat('0.575') * 100 = 57.499... -> rounds to 57, not 58.
// A draft that does not read as one amount counts as none: nothing is sent.
const customCents = computed(() =>
  isAmount(customValue.value) ? amountStringToCents(customValue.value.replace(',', '.')) : 0,
)

const effectiveCents = computed(() => (customMode.value ? customCents.value : selectedCents.value))

/** What is wrong with the typed amount, in the person's words; empty when nothing or nothing yet. */
const amountError = computed(() => {
  const range = limits.value
  if (range === null || !customMode.value || customValue.value === '') return ''
  if (!isAmount(customValue.value)) return t('errors.validation_error')
  if (customCents.value < range.min) {
    return t('user.screens.topup.amount.tooLow', { min: formatMoney(range.min, currency.value) })
  }
  if (customCents.value > range.max) {
    return t('user.screens.topup.amount.tooHigh', { max: formatMoney(range.max, currency.value) })
  }
  return ''
})

const canSubmit = computed(() => {
  const range = limits.value
  if (range === null || starting.value) return false
  return effectiveCents.value >= range.min && effectiveCents.value <= range.max
})

const selectedLabel = computed(() => {
  if (effectiveCents.value <= 0) return ''
  return formatMoney(effectiveCents.value, currency.value)
})

/**
 * A failed attempt of an unpaid invoice whose page is not at hand (a screen
 * opened anew, FE-561): the next step is to ask again, not to pay again.
 */
const canAskAgain = computed(
  () => phase.value === 'failed' && !canReopen.value && status.value?.status === 'issued',
)

/**
 * What the failure screen says: the text of the velpay code, and for an
 * invoice that may still be paid (an unpaid one, or one that has just
 * expired: a payment can land after it) that a payment on its way is counted.
 */
const failedText = computed(() => {
  const text = topupRefusalText(failureCode.value)
  const mayStillLand = status.value?.status === 'issued' || status.value?.status === 'expired'
  return mayStillLand ? `${text} ${t('user.screens.topup.failed.lateHint')}` : text
})

const unconfirmedText = computed(() => {
  const text = t('user.screens.topup.unconfirmed.text')
  return booking ? `${text} ${t('user.screens.topup.booking.dontPayAgain')}` : text
})

const paidText = computed(() => {
  const paidCents = status.value?.amount_cents ?? invoice.value?.amount_cents ?? 0
  return t('user.screens.topup.paid.text', {
    amount: formatMoney(paidCents, currency.value),
    balance: balanceStore.formattedBalance,
  })
})

// -- Actions --

/** The shortfall a booking sent along (?amount_cents=), or null when there is none. */
function shortfallFromRoute(): number | null {
  const text = queryText('amount_cents')
  if (text === null || !/^\d+$/.test(text)) return null
  const cents = Number(text)
  return cents > 0 && cents <= MAX_AMOUNT_CENTS ? cents : null
}

/** Choose the first amount (or a new one when the limits moved under the choice). */
function seed(range: { min: number; max: number }, withShortfall: boolean): void {
  const need = withShortfall ? shortfallFromRoute() : null
  if (need !== null) {
    customMode.value = true
    customValue.value = centsToAmountString(Math.min(Math.max(need, range.min), range.max))
    return
  }
  const fits = (cents: number): boolean => cents >= range.min && cents <= range.max
  const preset =
    PRESETS.includes(DEFAULT_PRESET) && fits(DEFAULT_PRESET) ? DEFAULT_PRESET : PRESETS.find(fits)
  if (preset !== undefined) {
    customMode.value = false
    customValue.value = ''
    selectedCents.value = preset
  } else {
    customMode.value = true
    customValue.value = centsToAmountString(range.min)
  }
}

let seeded = false
watch(
  limits,
  (range) => {
    if (range === null) return
    if (!seeded) {
      seeded = true
      seed(range, true)
    } else if (!customMode.value && !visiblePresets.value.includes(selectedCents.value)) {
      // The limits moved: the chosen quick pick no longer fits.
      seed(range, false)
    }
  },
  { immediate: true },
)

function selectPreset(cents: number): void {
  customMode.value = false
  customValue.value = ''
  selectedCents.value = cents
}

async function enableCustom(): Promise<void> {
  customMode.value = true
  await nextTick()
  customInput.value?.focus()
}

/** A minus and an "e" do not get into the field; the rest stays as typed. */
function onCustomInput(typed: string): void {
  customValue.value = amountDraft(typed, customValue.value)
}

async function onTopup(): Promise<void> {
  if (!canSubmit.value) return
  try {
    await flow.start(effectiveCents.value, (issued) => {
      if (!booking) return
      saveBookingTopup(authStore.user?.id, {
        ...booking,
        invoiceId: issued.invoice_id,
        amountCents: issued.amount_cents,
        credited: false,
        autoReturn: true,
      })
    })
  } catch (e) {
    toast.error(extractApiError(e, t('user.screens.topup.error.paymentFailed')))
    // The limits moved or the channels are gone since the form was drawn:
    // read the options again (a closed top-up draws "not available").
    if (
      e instanceof ApiResponseError &&
      (e.code === 'amount_out_of_range' ||
        e.code === 'no_payment_method' ||
        e.code === 'no_payment_service')
    ) {
      void optionsQuery.refetch()
    }
  }
}

function onDone(): void {
  flow.reset()
  if (historyHasBack()) router.back()
  else void router.replace({ name: 'user-dashboard' })
}

// -- The booking behind the top-up (FE-561) --

let left = false

/** Go to a screen of the booking: "back" when it is the entry behind this one. */
function leaveTo(target: RouteLocationRaw): void {
  if (historyBackPath() === router.resolve(target).fullPath) router.back()
  else void router.replace(target)
}

/** A screen opened anew for a known invoice waits for its outcome, not for an amount. */
function resumeBooking(session: BookingSession): void {
  const userId = authStore.user?.id
  const record = readBookingTopup(userId)
  if (record?.practiceId !== session.practiceId || record.waitlistId !== session.waitlistId) return
  setBookingTopupReturn(userId, true)
  flow.resume(record.invoiceId)
  void openSessionIfBooked(session.practiceId)
}

/** Booked already (an earlier press, another device): the session is the screen to show. */
async function openSessionIfBooked(id: string): Promise<void> {
  try {
    const { is_booked } = await getPractice(id)
    if (!is_booked || left || phase.value === 'paid') return
  } catch {
    return // The outcome of the payment still leads on.
  }
  clearBookingTopup(authStore.user?.id)
  leaveTo({ name: 'practice-detail', params: { id } })
}

watch(phase, (now) => {
  if (!booking) return
  const paid = status.value
  if (now === 'paid' && paid) {
    // Credited: the booking screen owes the confirmation of the same booking.
    // A record credited before (a start led back here) keeps its age.
    if (!readBookingTopup(authStore.user?.id)?.credited) {
      saveBookingTopup(authStore.user?.id, {
        ...booking,
        invoiceId: paid.invoice_id,
        amountCents: paid.amount_cents,
        credited: true,
        autoReturn: true,
      })
    }
    leaveTo(bookingScreenTarget(booking))
  } else if (now === 'failed' && paid?.status !== 'issued') {
    // Expired, refused or not found: there is nothing to wait for any more.
    clearBookingTopup(authStore.user?.id)
  }
})

// -- Lifecycle --
onMounted(() => {
  void balanceStore.refresh()
  if (booking) resumeBooking(booking)
})

onBeforeUnmount(() => {
  left = true
  // The person left the wait themselves: the next start does not pull them back.
  if (booking && phase.value !== 'paid') setBookingTopupReturn(authStore.user?.id, false)
})
</script>

<style scoped>
.topup {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

/* Balance */
.topup__balance {
  text-align: center;
  padding: var(--space-5);
  background: var(--velo-glass-blue-15);
  border: 1px solid var(--velo-glass-border);
  border-radius: var(--radius-md);
}

.topup__balance-label {
  display: block;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-on-bg-muted);
  margin-bottom: var(--space-2);
}

.topup__balance-value {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  color: var(--velo-primary);
}

/* Section title */
.topup__section-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-on-bg-secondary);
  text-transform: uppercase;
  letter-spacing: 0.02em;
}

/* Presets */
.topup__presets {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
}

.topup__preset {
  padding: var(--space-4);
  background: var(--velo-glass-blue-15);
  border: 1px solid var(--velo-glass-border);
  border-radius: var(--radius-md);
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  color: var(--velo-text-primary);
  cursor: pointer;
  transition:
    background-color var(--transition-fast),
    border-color var(--transition-fast),
    color var(--transition-fast),
    opacity var(--transition-fast);
}

.topup__preset:hover {
  opacity: 0.8;
}

.topup__preset--active {
  border-color: var(--velo-primary);
  background: var(--velo-glass-blue-60);
  color: var(--velo-primary);
  box-shadow: var(--velo-shadow-glow);
}

/* Custom amount */
.topup__custom-toggle {
  display: block;
  width: 100%;
  background: transparent;
  padding: var(--space-3) var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-primary);
  cursor: pointer;
  text-align: center;
  border: 1px dashed var(--velo-border-light);
  border-radius: var(--radius-md);
  transition:
    background-color var(--transition-fast),
    border-color var(--transition-fast),
    opacity var(--transition-fast);
}

.topup__custom-toggle:hover {
  opacity: 0.8;
}

.topup__custom-toggle--active {
  border-color: var(--velo-primary);
  background: var(--velo-glass-blue-15);
}

/* Action */
.topup__action {
  margin-top: var(--space-2);
}
/* Limits hint and the waiting / result block */
.topup__limits {
  margin: var(--space-2) 0 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-on-bg-muted);
  text-align: center;
}

.topup__loader {
  align-self: center;
}

.topup__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-5) var(--space-4);
  text-align: center;
  overflow-wrap: anywhere;
}

.topup__state-title {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  color: var(--velo-text-primary);
}

.topup__state-text {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-on-bg-muted);
}

.topup__state-actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
</style>
