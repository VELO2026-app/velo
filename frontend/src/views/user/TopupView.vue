<!--
  VELO Frontend -- TopupView (Phase F5, fixed F5 review)

  Balance topup screen:
    - Current balance display
    - Preset amounts (5, 10, 20, 50 of the instance's currency)
    - Custom amount input (any amount above zero: top-up limits come from
      velpay per payment channel, not from velo)
    - The topup CTA (i18n:user.screens.topup.topupCta) -> POST /api/v1/payments/topup

  The person never leaves the screen. Until velpay is connected the backend
  refuses every top-up with 503 no_payment_service (BE-296), and the screen
  shows that refusal as a toast (errors.no_payment_service).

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

    <!-- Preset amounts -->
    <div class="topup__section-title">{{ t('user.screens.topup.amount.title') }}</div>
    <div class="topup__presets">
      <button
        v-for="preset in PRESETS"
        :key="preset"
        class="topup__preset"
        :class="{ 'topup__preset--active': selectedCents === preset && !customMode }"
        @click="selectPreset(preset)"
      >
        {{ formatMoney(preset, INSTANCE.currency) }}
      </button>
    </div>

    <!-- Custom amount -->
    <div class="topup__custom">
      <button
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
        v-model="customValue"
        type="number"
        step="1"
        kind="numeric"
        @update:model-value="onCustomInput"
      >
        <template #prefix>{{ currencySign(INSTANCE.currency) }}</template>
      </VInput>
    </div>

    <!-- Action -->
    <div class="topup__action">
      <VButton
        variant="primary"
        size="lg"
        block
        :loading="loading"
        :disabled="!canSubmit"
        @click="onTopup"
      >
        {{ t('user.screens.topup.topupCta', { label: selectedLabel }) }}
      </VButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { INSTANCE } from '@/platform/instance'
import { t } from '@/locales'
import { ref, computed, nextTick, onMounted } from 'vue'
import { VButton, VInput } from '@/components/ui'
import { useBalanceStore } from '@/stores/balance'
import { useToast } from '@/composables/useToast'
import { createTopup } from '@/api/payments'
import { extractApiError } from '@/composables/useApiError'
import { formatMoney } from '@/utils/format'
import { amountStringToCents, currencySign } from '@/utils/currency'

const balanceStore = useBalanceStore()
const toast = useToast()

// -- Constants --
const PRESETS = [500, 1000, 2000, 5000] // minor units: 5, 10, 20, 50

// -- State --
const selectedCents = ref(1000) // default 10
const customMode = ref(false)
const customValue = ref('')
const loading = ref(false)
const customInput = ref<{ focus: () => void } | null>(null)

// -- Computed --
// FP-03: amountStringToCents() avoids IEEE-754 float precision trap.
// parseFloat('0.575') * 100 = 57.499... -> rounds to 57, not 58.
const customCents = computed(() => amountStringToCents(customValue.value))

const effectiveCents = computed(() => (customMode.value ? customCents.value : selectedCents.value))

const canSubmit = computed(() => effectiveCents.value > 0 && !loading.value)

const selectedLabel = computed(() => {
  if (effectiveCents.value <= 0) return ''
  return formatMoney(effectiveCents.value, INSTANCE.currency)
})

// -- Actions --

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

function onCustomInput(): void {
  // Prevent negative values in UI.
  const val = parseFloat(customValue.value)
  if (val < 0) customValue.value = ''
}

async function onTopup(): Promise<void> {
  if (!canSubmit.value || loading.value) return

  loading.value = true
  try {
    await createTopup(effectiveCents.value)
  } catch (e) {
    toast.error(extractApiError(e, t('user.screens.topup.error.paymentFailed')))
  } finally {
    loading.value = false
  }
}

// -- Lifecycle --
onMounted(() => {
  void balanceStore.refresh()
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
</style>
