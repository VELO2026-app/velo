<!--
  VELO Frontend -- MasterFinanceView (Phase-3 redesign «8 Withdrawal», 2026-06-13)

  Master withdrawal screen. Route: /master/finance (inside MasterShell).
  Guard: masterStatusGuard (verified masters only).

  Rebuilt to the operator SVG «8 Withdrawal» + «8 Withdrawal (add card)».
  Decision B (operator 2026-06-13): the WORKING payout backend is KEPT — the
  "saved card" is the configured payout method (IBAN/PayPal/Revolut) shown as a
  card, the add-method button (i18n:masterScreens.masterFinance.method.add)
  opens the EXISTING method form (not literal card
  fields, which have no backend), so the request-withdrawal action
  (i18n:masterScreens.masterFinance.fields.requestWithdrawal) stays real.
  Currency: the instance's (BE-295, INSTANCE.currency); the ₽ on the mockup is
  illustrative.

  Sections: balance · payment method
  (i18n:masterScreens.masterFinance.method.label) (method-as-card + add) ·
  withdrawal amount (i18n:masterScreens.masterFinance.fields.amount)
  (always visible — the toggle was removed) · withdrawal history
  (i18n:masterScreens.masterFinance.withdrawalHistory) (status icons).

  Stub → Zod (roadmap Screen 17): X removes the saved method — no delete-payout
  endpoint (only update) → toasts «later»; literal cards (number + holder, multiple
  cards) = card storage + card payouts; per-period income /
  ledger (still «—», same gap as Screens 7/12).

  Money: formatMoney(cents, INSTANCE.currency, getLocale(), true). The minimum
  and the fee come with the master profile (min_withdrawal_cents,
  withdrawal_fee_cents; FE-359), in minor units of the instance's currency.
-->

<template>
  <div class="finance-view">
    <VHeader
      :title="t('masterScreens.masterFinance.title')"
      show-back
      @back="backOrHome(router, 'master-dashboard')"
    />

    <!-- The profile holds the balance and the payout method: unread, a "0,00" and
         "add a method first" would be a lie, and a withdrawal against it a guess
         (FE-242). -->
    <div v-if="profileLoading" class="finance-view__loader">
      <VLoader size="md" />
    </div>
    <VEmptyState v-else-if="profileFailed" icon="warning" :title="t('common.loadError')">
      <VButton size="sm" variant="outline" @click="reloadProfile">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <!-- ===================== BALANCE ===================== -->
    <div v-if="masterProfile" class="finance-view__balance">
      <div class="finance-view__balance-label">
        {{ t('masterScreens.masterFinance.availableToWithdraw') }}
      </div>
      <div class="finance-view__balance-value">{{ formattedAvailable }}</div>
      <!-- frozen kept beyond the SVG: real «in review» money the master should see -->
      <div v-if="frozenCents > 0" class="finance-view__balance-frozen">
        {{ t('masterScreens.masterFinance.inReview', { amount: formattedFrozen }) }}
      </div>
    </div>

    <!-- ===================== PAYMENT METHOD (= configured payout, B) ===================== -->
    <section v-if="masterProfile" class="finance-view__section">
      <h2 class="finance-view__title">{{ t('masterScreens.masterFinance.method.label') }}</h2>

      <template v-if="!showPayoutForm">
        <div v-if="hasPayout" class="finance-view__card">
          <div class="finance-view__card-text">
            <span class="finance-view__card-num">
              {{ maskedDetails(masterProfile!.payout!) }}
            </span>
            <span v-if="payoutHolder(masterProfile!.payout!)" class="finance-view__card-name">
              {{ payoutHolder(masterProfile!.payout!) }}
            </span>
          </div>
          <button
            type="button"
            class="finance-view__card-x"
            :aria-label="t('masterScreens.masterFinance.removeMethod')"
            @click="removePayout"
          >
            <IconClose :size="16" />
          </button>
        </div>
        <p v-else class="finance-view__hint">
          {{ t('masterScreens.masterFinance.method.notConfiguredHint') }}
        </p>

        <VButton variant="outline" class="finance-view__add" @click="openPayoutForm(hasPayout)">
          + {{ t('masterScreens.masterFinance.method.add') }}
        </VButton>
      </template>

      <div v-else class="finance-view__payout-form">
        <!-- No own label — the section heading
             (i18n:masterScreens.masterFinance.method.label) is the single title
             (operator 2026-06-19: drop the duplicate payout-method label). -->
        <VSelect
          v-model="payoutForm.method"
          :options="METHOD_OPTIONS"
          @update:model-value="onMethodChange"
        />

        <template v-if="payoutForm.method === 'bank_transfer'">
          <VInput
            v-model="payoutForm.iban"
            label="IBAN *"
            placeholder="DE89 3704 0044 0532 0130 00"
            autocomplete="off"
            autocapitalize="characters"
            autocorrect="off"
            spellcheck="false"
            :error="formErrors.iban"
          />
          <VInput
            v-model="payoutForm.accountHolder"
            :label="t('masterScreens.masterFinance.fields.holderName')"
            placeholder="Ivan Ivanov"
          />
          <VInput
            v-model="payoutForm.swift"
            :label="t('masterScreens.masterFinance.fields.bicOptional')"
            placeholder="COBADEFFXXX"
            autocomplete="off"
            autocapitalize="characters"
            autocorrect="off"
            spellcheck="false"
          />
        </template>

        <template v-else-if="payoutForm.method === 'paypal'">
          <VInput
            ref="emailField"
            v-model="payoutForm.email"
            label="PayPal Email *"
            type="email"
            kind="email"
            placeholder="you@example.com"
            :maxlength="EMAIL_MAX_CHARS"
            :error="formErrors.email || emailFormatError"
            @blur="onEmailBlur"
          />
        </template>

        <template v-else-if="payoutForm.method === 'revolut'">
          <!-- A tag or a phone number: a phone ("+...") is cleaned to digits. -->
          <VInput
            :model-value="payoutForm.tag"
            :label="t('masterScreens.masterFinance.fields.revolutTag')"
            :placeholder="t('masterScreens.masterFinance.fields.revolutPlaceholder')"
            autocomplete="off"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            :error="formErrors.tag"
            @update:model-value="onRevolut"
          />
        </template>

        <!-- Card transfer (operator SVG «8 Withdrawal (add card)»). The card number
             and, when typed, the holder's name are persisted (no CVV, no expiry)
             via the same freeform PATCH /me/payout the other methods use. -->
        <template v-else-if="payoutForm.method === 'card'">
          <VInput
            :model-value="payoutForm.cardNumber"
            :label="t('masterScreens.masterFinance.fields.cardNumber')"
            placeholder="0000 0000 0000 0000"
            kind="numeric"
            autocomplete="cc-number"
            :error="formErrors.card"
            @update:model-value="onCardNumber"
          />
          <VInput
            v-model="payoutForm.cardHolder"
            :label="t('masterScreens.masterFinance.fields.cardHolderDisplay')"
            placeholder="IVAN IVANOV"
          />
        </template>

        <div class="finance-view__form-actions">
          <VButton
            variant="primary"
            :loading="savingPayout"
            :disabled="savingPayout"
            @click="savePayout"
          >
            {{ t('ui.save') }}
          </VButton>
          <VButton variant="ghost" :disabled="savingPayout" @click="closePayoutForm">
            {{ t('ui.cancel') }}
          </VButton>
        </div>
      </div>
    </section>

    <!-- ===================== WITHDRAW AMOUNT (always visible) ===================== -->
    <section v-if="masterProfile" class="finance-view__section">
      <h2 class="finance-view__title">
        {{ t('masterScreens.masterFinance.fields.amount') }}<span class="finance-view__req">*</span>
      </h2>
      <p class="finance-view__hint">
        {{ t('masterScreens.masterFinance.fields.timingHint') }}
      </p>

      <template v-if="hasPayout">
        <div class="finance-view__amount-row">
          <!-- Not type=number: it loses a comma and reads "1e3" as a number. -->
          <VInput
            :model-value="amountInput"
            kind="decimal"
            placeholder="0.00"
            data-testid="withdraw-amount"
            :aria-invalid="!!amountError || undefined"
            :aria-describedby="amountError ? 'err-amount' : undefined"
            @update:model-value="onAmount"
          />
        </div>
        <!-- Animated error row (owner TZ 2026-11-01): 0px while closed,
             expanding smoothly -- no constant-height slot. -->
        <VFieldError id="err-amount" :message="amountError" />
        <p v-if="!amountError && amountCents > 0" class="finance-view__hint">
          {{
            t('masterScreens.masterFinance.fields.feeBreakdown', {
              min: formatMoney(minWithdrawalCents, INSTANCE.currency, getLocale(), true),
              fee: formatMoney(feeCents, INSTANCE.currency, getLocale(), true),
              net: formattedNetAmount,
            })
          }}
        </p>

        <VButton variant="ghost" size="sm" class="finance-view__all" @click="fillMaxAmount">
          {{ t('masterScreens.masterFinance.fields.withdrawAll') }}
        </VButton>

        <VButton
          variant="primary"
          block
          :loading="submitting"
          :disabled="submitting || !!amountError || !amountInput"
          class="finance-view__cta"
          @click="submitWithdrawal"
        >
          {{ t('masterScreens.masterFinance.fields.requestWithdrawal') }}
        </VButton>
      </template>

      <p v-else class="finance-view__warning-text">
        {{ t('masterScreens.masterFinance.method.needMethodFirst') }}
      </p>
    </section>

    <!-- ===================== HISTORY ===================== -->
    <section class="finance-view__section">
      <h2 class="finance-view__title">{{ t('masterScreens.masterFinance.withdrawalHistory') }}</h2>

      <div v-if="historyLoading && withdrawals.length === 0" class="finance-view__loader">
        <VLoader size="md" />
      </div>

      <VEmptyState
        v-else-if="historyFailed && withdrawals.length === 0"
        icon="warning"
        :title="t('common.loadError')"
      >
        <VButton size="sm" variant="outline" @click="reloadHistory">{{
          t('common.retry')
        }}</VButton>
      </VEmptyState>

      <p v-else-if="!historyLoading && withdrawals.length === 0" class="finance-view__empty-text">
        {{ t('masterScreens.masterFinance.historyEmpty') }}
      </p>

      <div v-else class="finance-view__history">
        <div v-for="w in withdrawals" :key="w.id" class="finance-view__hitem">
          <span
            class="finance-view__hicon"
            :class="`finance-view__hicon--${w.status}`"
            :title="statusLabel(w.status)"
          >
            <component :is="statusIcon(w.status)" :size="24" />
          </span>
          <div class="finance-view__htext">
            <span class="finance-view__hamt">
              {{ formatMoney(w.amount_cents, INSTANCE.currency, getLocale(), true) }}
            </span>
            <span class="finance-view__hmeta">
              {{ withdrawalDate(w) }} • {{ maskedDetails(w.payout_details) }}
            </span>
          </div>
        </div>
      </div>

      <VButton
        v-if="hasMore"
        variant="ghost"
        block
        :loading="historyLoading"
        class="finance-view__load-more"
        @click="loadMoreWithdrawals"
      >
        {{ t('common.showMore') }}
      </VButton>
    </section>
  </div>
</template>

<script setup lang="ts">
import { backOrHome } from '@/router/backOrHome'
import { INSTANCE } from '@/platform/instance'
import { t } from '@/locales'
import { ref, computed, reactive, toRef, onMounted, watch, type Component } from 'vue'
import { useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import { VButton, VEmptyState, VFieldError, VLoader, VInput, VSelect } from '@/components/ui'
import { IconCheck, IconClose, IconPending } from '@/components/icons'
import { useToast } from '@/composables/useToast'
import { useEmailCheck } from '@/composables/useEmailCheck'
import {
  EMAIL_MAX_CHARS,
  amountDraft,
  cardNumberText,
  isAmount,
  revolutText,
} from '@/utils/inputRules'
import { getLocale } from '@/locales'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { setMasterProfile, useMasterProfile } from '@/composables/queries/master'
import { useQueryCache } from '@pinia/colada'
import { createAttemptKeys, isRefusal } from '@/api/attemptKeys'
import {
  getMyWithdrawals,
  createWithdrawal,
  updatePayoutDetails,
  deletePayout,
} from '@/api/masters'
import { extractApiError } from '@/composables/useApiError'
import { formatMoney, formatDateShort } from '@/utils/format'
import { amountStringToCents, centsToAmountString } from '@/utils/currency'
import type { WithdrawalResponse, WithdrawalStatus, PayoutDetails } from '@/api/types'

/** Items per history page. */
const LIMIT = 20

const router = useRouter()
const toast = useToast()
const queryCache = useQueryCache()
// Balances and payout details. Usually already loaded by masterStatusGuard,
// once per session; the balance moves on the server, so every entry asks again.
const {
  profile: masterProfile,
  reload: reloadProfile,
  loading: profileLoading,
  failed: profileFailed,
  error: profileError,
} = useMasterProfile(true, { refetchOnMount: 'always' })
const viewerTz = useViewerTimezone()

// A held sum that could not be read again must not pass for a fresh one.
// Not onFailedRequest (queries/admin.ts): it would pull the admin chunk into
// this screen. Its once-per-run rule has little to do here: the screen reads
// on entry and after the master's own write, never on focus or reconnect.
watch(profileError, (error) => {
  if (error && masterProfile.value) {
    toast.error(t('masterScreens.masterFinance.toast.balanceRefreshFailed'))
  }
})

// ---------------------------------------------------------------------------
// Balance (derived from the master profile)
// ---------------------------------------------------------------------------

const availableCents = computed(() => masterProfile.value?.available_cents ?? 0)
const frozenCents = computed(() => masterProfile.value?.frozen_cents ?? 0)
const hasPayout = computed(() => masterProfile.value?.payout != null)
// The withdrawal terms are the backend's; the amount section that reads them is
// rendered only with a profile.
const minWithdrawalCents = computed(() => masterProfile.value?.min_withdrawal_cents ?? 0)
const feeCents = computed(() => masterProfile.value?.withdrawal_fee_cents ?? 0)

const formattedAvailable = computed(() =>
  formatMoney(availableCents.value, INSTANCE.currency, getLocale(), true),
)

const formattedFrozen = computed(() =>
  formatMoney(frozenCents.value, INSTANCE.currency, getLocale(), true),
)

// ---------------------------------------------------------------------------
// Payout method ("saved card" = configured payout, B — working backend kept)
// ---------------------------------------------------------------------------

const METHOD_OPTIONS = [
  { value: 'bank_transfer', label: t('masterScreens.masterFinance.method.iban') },
  { value: 'paypal', label: 'PayPal' },
  { value: 'revolut', label: 'Revolut' },
  { value: 'card', label: t('masterScreens.masterFinance.method.card') },
]

const showPayoutForm = ref(false)
const savingPayout = ref(false)

const payoutForm = reactive({
  method: 'bank_transfer',
  iban: '',
  // Both are sent as `details.account_holder`, each by its own method: the
  // owner of an account must not turn up as the name on a card.
  accountHolder: '',
  swift: '',
  email: '',
  tag: '',
  cardNumber: '',
  cardHolder: '',
})

const formErrors = reactive({ iban: '', email: '', tag: '', card: '' })

const emailField = ref<{ focus: () => void } | null>(null)
const {
  formatError: emailFormatError,
  checkFormat: checkEmail,
  onAddressBlur: onEmailBlur,
  resetFormat: resetEmailCheck,
} = useEmailCheck(toRef(payoutForm, 'email'), emailField)
// The "enter an address" of a save goes once something is typed; what the
// typed address is like is then the format check's to say.
watch(
  () => payoutForm.email,
  (value) => {
    if (value.trim()) formErrors.email = ''
  },
)

function onRevolut(typed: string): void {
  payoutForm.tag = revolutText(typed)
}

function onCardNumber(typed: string): void {
  payoutForm.cardNumber = cardNumberText(typed)
}

function clearFormErrors(): void {
  formErrors.iban = ''
  formErrors.email = ''
  formErrors.tag = ''
  formErrors.card = ''
}

/** What was said about the form is gone: it is opened, closed or switched. */
function forgetFormErrors(): void {
  clearFormErrors()
  resetEmailCheck()
}

/** Open the payout form, pre-filling from the existing payout when editing. */
function openPayoutForm(editing: boolean): void {
  forgetFormErrors()
  if (editing && masterProfile.value?.payout) {
    const p = masterProfile.value.payout
    payoutForm.method = p.method
    const d = p.details as Record<string, string>
    payoutForm.iban = d['iban'] ?? ''
    const holder = d['account_holder'] ?? ''
    payoutForm.accountHolder = p.method === 'bank_transfer' ? holder : ''
    payoutForm.cardHolder = p.method === 'card' ? holder : ''
    payoutForm.swift = d['swift'] ?? ''
    payoutForm.email = d['email'] ?? ''
    payoutForm.tag = d['tag'] ?? d['phone'] ?? ''
    payoutForm.cardNumber = d['card_number'] ?? ''
  } else {
    payoutForm.method = 'bank_transfer'
    payoutForm.iban = ''
    payoutForm.accountHolder = ''
    payoutForm.swift = ''
    payoutForm.email = ''
    payoutForm.tag = ''
    payoutForm.cardNumber = ''
    payoutForm.cardHolder = ''
  }
  showPayoutForm.value = true
}

function closePayoutForm(): void {
  showPayoutForm.value = false
  forgetFormErrors()
}

function onMethodChange(): void {
  forgetFormErrors()
}

/**
 * The bank name of the stored account. The form has no field for it and the app
 * never sets it, while a save replaces the whole `details`: a name written
 * elsewhere stays with its account -- the same IBAN, or none was stored.
 */
function storedBankName(iban: string): string | undefined {
  const stored = masterProfile.value?.payout
  if (stored?.method !== 'bank_transfer') return undefined
  const d = stored.details as Record<string, string>
  const compact = (value: string): string => value.replace(/\s/g, '').toUpperCase()
  if (d['iban'] && compact(d['iban']) !== compact(iban)) return undefined
  return d['bank_name']
}

/** Build the PayoutDetails body from the flat form, validating required fields. */
function buildPayoutBody(): PayoutDetails | null {
  clearFormErrors()
  if (payoutForm.method === 'bank_transfer') {
    if (!payoutForm.iban.trim()) {
      formErrors.iban = t('masterScreens.masterFinance.validation.ibanRequired')
      return null
    }
    const details: Record<string, string> = { iban: payoutForm.iban.trim() }
    const bankName = storedBankName(payoutForm.iban)
    if (bankName) details['bank_name'] = bankName
    if (payoutForm.accountHolder.trim()) details['account_holder'] = payoutForm.accountHolder.trim()
    if (payoutForm.swift.trim()) details['swift'] = payoutForm.swift.trim()
    return { method: 'bank_transfer', details }
  }
  if (payoutForm.method === 'paypal') {
    if (!payoutForm.email.trim()) {
      formErrors.email = t('masterScreens.masterFinance.validation.emailInvalid')
      return null
    }
    if (!checkEmail()) return null
    return { method: 'paypal', details: { email: payoutForm.email.trim() } }
  }
  if (payoutForm.method === 'revolut') {
    if (!payoutForm.tag.trim()) {
      formErrors.tag = t('masterScreens.masterFinance.validation.revolutRequired')
      return null
    }
    const value = payoutForm.tag.trim()
    const key = value.startsWith('+') ? 'phone' : 'tag'
    return { method: 'revolut', details: { [key]: value } }
  }
  if (payoutForm.method === 'card') {
    // The number (digits only) and the holder's name; no CVV, no expiry.
    const digits = payoutForm.cardNumber.replace(/\D/g, '')
    if (digits.length < 12 || digits.length > 19) {
      formErrors.card = t('masterScreens.masterFinance.validation.cardInvalid')
      return null
    }
    const details: Record<string, string> = { card_number: digits }
    if (payoutForm.cardHolder.trim()) details['account_holder'] = payoutForm.cardHolder.trim()
    return { method: 'card', details }
  }
  return null
}

async function savePayout(): Promise<void> {
  if (savingPayout.value) return
  const body = buildPayoutBody()
  if (!body) return
  savingPayout.value = true
  try {
    const result = await updatePayoutDetails(body)
    setMasterProfile(queryCache, (p) => ({ ...p, payout: result }))
    showPayoutForm.value = false
    toast.success(t('masterScreens.masterFinance.toast.detailsSaved'))
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.masterFinance.toast.detailsSaveFailed')))
  } finally {
    savingPayout.value = false
  }
}

/** Masked summary of the configured payout details (shown as the «card number»). */
function maskedDetails(payout: PayoutDetails): string {
  const d = payout.details as Record<string, string>
  switch (payout.method) {
    case 'bank_transfer': {
      const iban = (d['iban'] ?? '').replace(/\s/g, '')
      const last4 = iban.slice(-4)
      return last4 ? `IBAN ···· ${last4}` : t('masterScreens.masterFinance.toast.ibanConfigured')
    }
    case 'paypal': {
      const email = d['email'] ?? ''
      const at = email.indexOf('@')
      return at > 1
        ? email[0] + '···' + email.slice(at)
        : email || t('masterScreens.masterFinance.toast.emailConfigured')
    }
    case 'revolut':
      return d['tag'] ?? d['phone'] ?? t('masterScreens.masterFinance.toast.configured')
    case 'card': {
      const num = (d['card_number'] ?? '').replace(/\s/g, '')
      const last4 = num.slice(-4)
      return last4
        ? t('masterScreens.masterFinance.cardMasked', { last4 })
        : t('masterScreens.masterFinance.toast.cardConfigured')
    }
    default:
      return t('masterScreens.masterFinance.toast.configured')
  }
}

/** The holder's name shown under the masked number (bank transfers and cards). */
function payoutHolder(payout: PayoutDetails): string {
  const d = payout.details as Record<string, string>
  return d['account_holder'] ?? ''
}

/** Remove the saved payout method (X on the card) — real DELETE /me/payout (M3).
 *  Idempotent server-side; on success the local profile.payout is cleared so the
 *  UI reverts to the not-configured state
 *  (i18n:masterScreens.masterFinance.method.notConfiguredHint). */
async function removePayout(): Promise<void> {
  if (savingPayout.value) return
  savingPayout.value = true
  try {
    await deletePayout()
    setMasterProfile(queryCache, (p) => ({ ...p, payout: null }))
    toast.success(t('masterScreens.masterFinance.toast.methodRemoved'))
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.masterFinance.toast.methodRemoveFailed')))
  } finally {
    savingPayout.value = false
  }
}

// ---------------------------------------------------------------------------
// Withdraw amount
// ---------------------------------------------------------------------------

const amountInput = ref<string>('')
const submitting = ref(false)
// One asked amount, one key (FE-255): a retry after a lost answer is the same
// request, not a second payout.
const withdrawalKeys = createAttemptKeys()

/** Fill amount input with the full available balance, in major units.
 * W-2: centsToAmountString() uses integer division + toFixed(2) -- no float issues.
 */
function fillMaxAmount(): void {
  amountInput.value = centsToAmountString(availableCents.value)
}

/** A minus, an "e" or a space do not get into the field; the rest stays as typed. */
function onAmount(typed: string): void {
  amountInput.value = amountDraft(typed, amountInput.value)
}

// W-1: amountStringToCents() avoids IEEE-754 float precision trap. A draft that
// does not read as one amount counts as none: nothing is sent.
const amountCents = computed((): number =>
  isAmount(amountInput.value) ? amountStringToCents(amountInput.value.replace(',', '.')) : 0,
)

/** Inline validation message for amount input. */
const amountError = computed((): string => {
  if (!amountInput.value) return ''
  const cents = amountCents.value
  if (cents <= 0) return t('masterScreens.masterFinance.validation.amountInvalid')
  if (cents < minWithdrawalCents.value) {
    return t('masterScreens.masterFinance.minWithdrawal', {
      amount: formatMoney(minWithdrawalCents.value, INSTANCE.currency, getLocale(), true),
    })
  }
  if (cents > availableCents.value) {
    return t('masterScreens.masterFinance.validation.insufficientFunds')
  }
  return ''
})

/** Net amount master receives after fee deduction. */
const formattedNetAmount = computed((): string => {
  const cents = amountCents.value
  if (cents <= 0) return formatMoney(0, INSTANCE.currency, getLocale(), true)
  const net = Math.max(0, cents - feeCents.value)
  return formatMoney(net, INSTANCE.currency, getLocale(), true)
})

async function submitWithdrawal(): Promise<void> {
  // Double-submit guard.
  if (submitting.value) return
  if (amountError.value || !amountCents.value) return

  submitting.value = true
  try {
    const request = await createWithdrawal(
      amountCents.value,
      withdrawalKeys.keyFor(String(amountCents.value)),
    )
    withdrawalKeys.settle()
    announce(request)
    amountInput.value = ''
    // Refresh profile to update available/frozen balances.
    await reloadProfile()
    // Reload withdrawal history from start.
    await reloadHistory()
  } catch (e) {
    withdrawalKeys.settle(e)
    toast.error(extractApiError(e, t('masterScreens.masterFinance.toast.withdrawalFailed')))
    // Not refused: the request may have landed (FE-255). Show the balance and
    // the history as the server holds them before the button is free again, so
    // the master sees that request instead of asking for another amount.
    if (!isRefusal(e)) await Promise.all([reloadProfile(), reloadHistory()])
  } finally {
    submitting.value = false
  }
}

/** Say what became of the request: a retry can answer with one the admin has already decided. */
function announce(request: WithdrawalResponse): void {
  if (request.status === 'pending') {
    toast.success(t('masterScreens.masterFinance.toast.withdrawalSent'))
    return
  }
  const amount = formatMoney(request.amount_cents, INSTANCE.currency, getLocale(), true)
  toast.info(`${amount}: ${statusLabel(request.status)}`)
}

// ---------------------------------------------------------------------------
// Withdrawal history
// ---------------------------------------------------------------------------

const withdrawals = ref<WithdrawalResponse[]>([])
const historyTotal = ref(0)
const historyOffset = ref(0)
const historyLoading = ref(false)
/** The first page failed: the list says so with Retry, never "no withdrawals yet" (FE-242). */
const historyFailed = ref(false)

const hasMore = computed(() => withdrawals.value.length < historyTotal.value)

async function reloadHistory(): Promise<void> {
  historyLoading.value = true
  historyFailed.value = false
  historyOffset.value = 0
  try {
    const data = await getMyWithdrawals(LIMIT, 0)
    withdrawals.value = data.items
    historyTotal.value = data.total
    historyOffset.value = data.items.length
  } catch {
    // Surface the failure instead of rendering an empty history as if
    // "no withdrawals yet" -- a master with pending payouts must not be
    // told they have none. Mirrors loadMoreWithdrawals below.
    historyFailed.value = true
    toast.error(t('masterScreens.masterFinance.toast.historyLoadFailed'))
  } finally {
    historyLoading.value = false
  }
}

async function loadMoreWithdrawals(): Promise<void> {
  if (historyLoading.value) return
  historyLoading.value = true
  try {
    const data = await getMyWithdrawals(LIMIT, historyOffset.value)
    withdrawals.value.push(...data.items)
    historyTotal.value = data.total
    historyOffset.value += data.items.length
  } catch {
    toast.error(t('masterScreens.masterFinance.toast.historyLoadFailed'))
  } finally {
    historyLoading.value = false
  }
}

// ---------------------------------------------------------------------------
// Status helpers (history: colored icon + accessible title)
// ---------------------------------------------------------------------------

const STATUS_LABEL: Record<WithdrawalStatus, string> = {
  pending: t('masterScreens.masterFinance.status.pending'),
  approved: t('masterScreens.masterFinance.status.approved'),
  rejected: t('masterScreens.masterFinance.status.rejected'),
}

function statusLabel(s: WithdrawalStatus): string {
  return STATUS_LABEL[s] ?? s
}

const STATUS_ICON: Record<WithdrawalStatus, Component> = {
  pending: IconPending,
  approved: IconCheck,
  rejected: IconClose,
}

function statusIcon(s: WithdrawalStatus): Component {
  return STATUS_ICON[s]
}

/** Withdrawal creation date, shown in the master's own profile timezone. */
function withdrawalDate(w: WithdrawalResponse): string {
  return formatDateShort(w.created_at, viewerTz.value)
}

// ---------------------------------------------------------------------------
// Mount
// ---------------------------------------------------------------------------

onMounted(async () => {
  await reloadHistory()
})
</script>

<style scoped>
.finance-view {
  /* F-5 rail sync: horizontal padding removed — MobileLayout supplies the 24px
     screen rail. Vertical kept. */
  padding: var(--space-4) 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

/* -- Balance card (centered, per SVG) -- */
.finance-view__balance {
  background: var(--velo-primary);
  color: var(--velo-white);
  border-radius: var(--radius-md);
  padding: var(--space-4) var(--space-5);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-1);
}

.finance-view__balance-label {
  font-size: var(--velo-fs-14);
}

.finance-view__balance-value {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  letter-spacing: -0.5px;
}

.finance-view__balance-frozen {
  font-size: var(--velo-fs-14);
  opacity: 0.8;
}

/* -- Section (title on the fog bg + content) -- */
.finance-view__section {
  display: flex;
  flex-direction: column;
  gap: var(--velo-card-meta-row-gap);
}

.finance-view__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
  -webkit-text-stroke: var(--velo-text-stroke-strong) currentColor;
}

.finance-view__hint {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  line-height: 1.45;
  margin: 0;
}

/* -- Saved method-as-card -- */
.finance-view__card {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--velo-inset-row);
}

.finance-view__card-text {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-3);
  min-width: 0;
  flex: 1;
}

.finance-view__card-num {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: 0.04em;
}

.finance-view__card-name {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  letter-spacing: 0.02em;
}

.finance-view__card-x {
  flex-shrink: 0;
  width: var(--velo-size-40);
  height: var(--velo-size-40);
  padding: 0;
  border-radius: var(--radius-full);
  border: 2px solid var(--velo-error);
  background: transparent;
  color: var(--velo-error);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.finance-view__add {
  align-self: center;
}

/* -- Payout form -- */
.finance-view__payout-form {
  display: flex;
  flex-direction: column;
}

.finance-view__form-actions {
  display: flex;
  gap: var(--space-3);
  margin-top: var(--space-2);
}

/* -- Withdraw amount -- */
.finance-view__amount-row {
  display: flex;
  gap: var(--space-2);
  align-items: center;
}

/* VInput grows; drop its default bottom margin (hint/error sit below). */
.finance-view__amount-row :deep(.v-input) {
  flex: 1;
  margin-bottom: 0;
}

.finance-view__req {
  color: var(--velo-error);
}

/* Animated error row (owner TZ 2026-11-01): VFieldError, 0px while closed. */

.finance-view__all {
  align-self: flex-start;
}

.finance-view__cta {
  margin-top: var(--space-1);
}

.finance-view__warning-text {
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  line-height: 1.5;
  margin: 0;
}

/* -- History -- */
.finance-view__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-5) 0;
}

.finance-view__empty-text {
  font-size: var(--velo-fs-16);
  color: var(--velo-text-muted);
  text-align: center;
  padding: var(--space-5) 0;
  margin: 0;
}

.finance-view__history {
  display: flex;
  flex-direction: column;
}

.finance-view__hitem {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--velo-inset-row);
}

.finance-view__hitem + .finance-view__hitem {
  margin-top: var(--velo-card-meta-row-gap);
}

.finance-view__hicon {
  flex-shrink: 0;
  display: inline-flex;
}

.finance-view__hicon--pending {
  color: var(--velo-warning);
}

.finance-view__hicon--approved {
  color: var(--velo-success);
}

.finance-view__hicon--rejected {
  color: var(--velo-error);
}

.finance-view__htext {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-2);
  min-width: 0;
}

.finance-view__hamt {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
}

.finance-view__hmeta {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.finance-view__load-more {
  margin-top: var(--space-3);
}
</style>
