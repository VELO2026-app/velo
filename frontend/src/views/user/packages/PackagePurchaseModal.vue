<!--
  VELO Frontend -- PackagePurchaseModal (FE-437)

  Buy a package of sessions from the page of a paid practice: the number of
  sessions, what is charged from the balance, and the purchase.

  MONEY. The screen adds nothing up: the API has no quote of a package, so the
  charge is written as "N × the price of one session", both the server's or the
  person's own. A balance that does not cover it is learned from the refusal
  (`insufficient_balance`), which offers the top-up. The greatest number of
  sessions is learned the same way (`package_sessions_over_limit`,
  `extra.max_sessions`); the field then holds it.

  ONE PACKAGE PER PRESS. Every attempt carries an Idempotency-Key named by the
  practice and the number of sessions. A press whose answer never came (no
  connection, a server failure) keeps its key, so pressing again buys nothing
  twice -- and the number is locked until the server answers, because another
  number would be another purchase. The component stays mounted while the
  window is closed, so closing it does not lose the key.
-->

<template>
  <VModal :open="open" @close="onClose">
    <h2 class="package-buy__title velo-type-title">{{ t('user.screens.packages.buy.title') }}</h2>

    <dl class="package-buy__rows">
      <div class="package-buy__row">
        <dt>{{ t('user.screens.packages.buy.master') }}</dt>
        <dd>{{ practice.master_name ?? t('booking.masterFallback') }}</dd>
      </div>
      <div class="package-buy__row">
        <dt>{{ t('user.screens.packages.buy.price') }}</dt>
        <dd data-testid="package-price">{{ price }}</dd>
      </div>
      <div class="package-buy__row">
        <dt>{{ t('user.screens.packages.buy.count') }}</dt>
        <dd class="package-buy__count">
          <VButton
            variant="secondary"
            size="sm"
            :aria-label="t('user.screens.packages.buy.less')"
            :disabled="locked || buying || sessions === null || sessions <= 1"
            data-testid="package-less"
            @click="step(-1)"
          >
            −
          </VButton>
          <!-- The kit input hands a class to its <input>: the width is the wrapper's. -->
          <div class="package-buy__number">
            <VInput
              :model-value="draft"
              :label="t('user.screens.packages.buy.count')"
              hide-label
              inputmode="numeric"
              :disabled="locked || buying"
              data-testid="package-count"
              @update:model-value="onType"
              @blur="onBlur"
            />
          </div>
          <VButton
            variant="secondary"
            size="sm"
            :aria-label="t('user.screens.packages.buy.more')"
            :disabled="locked || buying || (max !== null && (sessions ?? 0) >= max)"
            data-testid="package-more"
            @click="step(1)"
          >
            +
          </VButton>
        </dd>
      </div>
      <div class="package-buy__row">
        <dt>{{ t('user.screens.packages.buy.charge') }}</dt>
        <dd class="package-buy__charge velo-type-heading" data-testid="package-charge">
          {{
            sessions === null
              ? '—'
              : t('user.screens.packages.buy.chargeValue', { count: sessions, price })
          }}
        </dd>
      </div>
      <div class="package-buy__row">
        <dt>{{ t('user.screens.packages.buy.balance') }}</dt>
        <dd data-testid="package-balance">{{ balanceStore.formattedBalance }}</dd>
      </div>
    </dl>

    <p class="package-buy__note">{{ t('user.screens.packages.buy.note') }}</p>

    <p v-if="problem" class="package-buy__problem" role="alert" data-testid="package-problem">
      {{ problem }}
    </p>

    <div class="package-buy__actions">
      <VButton
        v-if="shortOfMoney"
        variant="secondary"
        size="lg"
        block
        data-testid="package-topup"
        @click="onTopup"
      >
        {{ t('user.screens.packages.buy.topup') }}
      </VButton>
      <VButton
        variant="primary"
        size="lg"
        block
        :loading="buying"
        :disabled="buying || sessions === null"
        data-testid="package-buy"
        @click="onBuy"
      >
        {{ t('user.screens.packages.buy.cta') }}
      </VButton>
      <VButton variant="ghost" block :disabled="buying" @click="onClose">
        {{ t('ui.cancel') }}
      </VButton>
    </div>
  </VModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { VButton, VInput, VModal } from '@/components/ui'
import { createAttemptKeys } from '@/api/attemptKeys'
import { ApiResponseError } from '@/api/client'
import { buyPackage } from '@/api/packages'
import type { PracticeResponse } from '@/api/types'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { t } from '@/locales'
import { useBalanceStore } from '@/stores/balance'
import { formatMoney } from '@/utils/format'

/** The number the field opens with: the smallest thing that reads as a package. */
const DEFAULT_SESSIONS = 2

const props = defineProps<{
  /** The paid practice the package is bought from. */
  practice: PracticeResponse
  open: boolean
}>()

const emit = defineEmits<{
  close: []
  /** A package was bought: the balance and the packages changed. */
  bought: []
  /** No answer: the purchase may have landed, so the packages are worth re-reading. */
  unsure: []
}>()

const router = useRouter()
const toast = useToast()
const balanceStore = useBalanceStore()
const attempts = createAttemptKeys()

const draft = ref(String(DEFAULT_SESSIONS))
/** The greatest number of sessions, once a refusal told it. */
const max = ref<number | null>(null)
const buying = ref(false)
/** An attempt has no answer yet: its number stays as it was. */
const locked = ref(false)
const problem = ref<string | null>(null)
const shortOfMoney = ref(false)

/** The number in the field, or null while it is not a number of sessions. */
const sessions = computed(() => {
  const value = draft.value.trim()
  if (!/^\d{1,4}$/.test(value)) return null
  const n = Number(value)
  return n >= 1 ? n : null
})

const price = computed(() => formatMoney(props.practice.price_cents, props.practice.currency))

function clearProblem(): void {
  problem.value = null
  shortOfMoney.value = false
}

function setSessions(n: number): void {
  draft.value = String(Math.min(Math.max(n, 1), max.value ?? Number.MAX_SAFE_INTEGER))
  clearProblem()
}

function step(by: -1 | 1): void {
  setSessions((sessions.value ?? 1) + by)
}

function onType(value: string): void {
  draft.value = value.replace(/\D/g, '').slice(0, 4)
  clearProblem()
}

/** A field left empty or out of range takes the nearest number it may hold. */
function onBlur(): void {
  const n = sessions.value
  if (n === null) draft.value = '1'
  else if (max.value !== null && n > max.value) setSessions(max.value)
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return
    // A stale balance would contradict the refusal the server is about to give.
    void balanceStore.refresh()
    if (!locked.value) clearProblem()
  },
  { immediate: true },
)

function onClose(): void {
  if (buying.value) return
  emit('close')
}

function onTopup(): void {
  emit('close')
  void router.push({ name: 'user-topup' })
}

/** The words of a refusal the server answered with: nothing was bought. */
function refusalText(e: ApiResponseError): string {
  switch (e.code) {
    case 'insufficient_balance':
      shortOfMoney.value = true
      return t('user.screens.packages.refusal.insufficient_balance')
    case 'package_sessions_over_limit': {
      const greatest = e.extra['max_sessions']
      if (typeof greatest !== 'number' || greatest < 1) break
      max.value = greatest
      draft.value = String(greatest)
      return t(
        'user.screens.packages.refusal.package_sessions_over_limit',
        { n: greatest },
        greatest,
      )
    }
    case 'idempotency_conflict':
      // The key names another purchase: the next press needs a new one.
      attempts.settle()
      return t('user.screens.packages.refusal.idempotency_conflict')
    case 'company_pays':
      return t('user.screens.packages.refusal.company_pays')
    case 'master_not_verified':
      return t('user.screens.packages.refusal.master_not_verified')
    case 'practice_not_available':
      return t('user.screens.packages.refusal.practice_not_available')
    case 'practice_free':
      return t('user.screens.packages.refusal.practice_free')
    case 'own_practice':
      return t('user.screens.packages.refusal.own_practice')
    case 'not_found':
      return t('user.screens.packages.refusal.not_found')
  }
  return extractApiError(e, t('user.screens.packages.buy.failed'))
}

async function onBuy(): Promise<void> {
  const count = sessions.value
  if (buying.value || count === null) return
  buying.value = true
  clearProblem()
  try {
    const key = attempts.keyFor(props.practice.id, String(count))
    await buyPackage(props.practice.id, count, key)
    attempts.settle()
    locked.value = false
    draft.value = String(DEFAULT_SESSIONS)
    toast.success(t('user.screens.packages.buy.success'))
    emit('bought')
  } catch (e) {
    attempts.settle(e)
    if (e instanceof ApiResponseError && e.status < 500) {
      locked.value = false
      problem.value = refusalText(e)
    } else {
      locked.value = true
      problem.value = t('user.screens.packages.buy.unknown')
      emit('unsure')
    }
  } finally {
    void balanceStore.refresh()
    buying.value = false
  }
}
</script>

<style scoped>
.package-buy__title {
  font-family: var(--font-body);
  color: var(--velo-text-primary);
  margin: 0 0 var(--velo-gap-25);
}

.package-buy__rows {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-10);
  margin: 0 0 var(--velo-gap-15);
}

.package-buy__row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
}

.package-buy__row + .package-buy__row {
  border-top: 1px solid var(--velo-border-light);
}

.package-buy__row dt {
  color: var(--velo-text-muted);
}

.package-buy__row dd {
  margin: 0;
  color: var(--velo-text-primary);
  text-align: right;
}

.package-buy__charge {
  color: var(--velo-primary);
}

.package-buy__count {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.package-buy__number {
  flex: 0 0 72px;
}

.package-buy__number :deep(.v-input) {
  margin-bottom: 0;
}

.package-buy__number :deep(.v-input__field) {
  width: 100%;
  min-width: 0;
  padding-inline: var(--space-2);
  text-align: center;
}

.package-buy__note {
  margin: 0 0 var(--velo-gap-15);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  line-height: 1.5;
  color: var(--velo-text-secondary);
}

.package-buy__problem {
  margin: 0 0 var(--velo-gap-15);
  padding: var(--space-3);
  background: var(--velo-glass-peach-40);
  border: 1px solid var(--velo-warning);
  border-radius: var(--radius-md);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-warning-text);
}

.package-buy__actions {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-10);
}
</style>
