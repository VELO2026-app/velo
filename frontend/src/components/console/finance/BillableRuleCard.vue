<!--
  VELO Frontend -- BillableRuleCard (FE-356)

  Which sessions are charged for and which the master is paid for: switches and
  the late-cancellation threshold. One Save button sends the whole rule, so a
  switch changes nothing on its own. An unchanged form follows a background
  refetch; an edited one keeps the edits. Read-only (a role that only views
  Finance): the switches and the threshold show the rule and do not move, and
  there is no Save.
-->

<template>
  <ConsoleCard :title="t('console.finance.prices.rule.title')" data-testid="billable-rule">
    <div v-for="key in SWITCHES" :key="key" class="billable-rule__row">
      <div class="billable-rule__text">
        <span class="billable-rule__name">{{ t(`console.finance.prices.rule.${key}`) }}</span>
        <span v-if="MASTER_PAY.includes(key)" class="billable-rule__hint">{{
          t('console.finance.prices.rule.pending')
        }}</span>
      </div>
      <VSwitch
        :model-value="draft[key]"
        :disabled="saving || readonly"
        :aria-label="t(`console.finance.prices.rule.${key}`)"
        :data-testid="`rule-${key}`"
        @update:model-value="(value: boolean) => (draft[key] = value)"
      />
    </div>
    <!-- A wrapper: the kit field passes a class on to its input. -->
    <div class="billable-rule__threshold">
      <VInput
        v-model="threshold"
        kind="numeric"
        :label="t('console.finance.prices.rule.threshold')"
        :error="thresholdError"
        :disabled="saving || readonly"
      >
        <template #suffix>{{ t('console.finance.prices.rule.hours') }}</template>
      </VInput>
    </div>
    <VButton
      v-if="!readonly"
      class="billable-rule__save"
      variant="primary"
      size="sm"
      :loading="saving"
      :disabled="saving || !dirty"
      @click="save"
    >
      {{ t('console.finance.prices.rule.save') }}
    </VButton>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, reactive, ref, watch } from 'vue'
import { VButton, VInput, VSwitch } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import { setBillableRule, type BillableRule } from '@/api/financePrices'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  /** The rule as the server has it. */
  rule: BillableRule
  /** Show the rule without the means to change it. */
  readonly?: boolean
}>()

const SWITCHES = [
  'late_cancel_billable',
  'no_show_billable',
  'master_paid_late_cancel',
  'master_paid_no_show',
] as const

type Switch = (typeof SWITCHES)[number]

/** The master's share of the rule is still being settled: the card says so. */
const MASTER_PAY: readonly Switch[] = ['master_paid_late_cancel', 'master_paid_no_show']

/** The longest threshold the field takes: thirty days. */
const MAX_HOURS = 720

const toast = useToast()

const draft = reactive<BillableRule>({ ...props.rule })
const threshold = ref(String(props.rule.late_cancel_threshold_hours))
const thresholdError = ref('')

function differs(from: BillableRule): boolean {
  return (
    threshold.value.trim() !== String(from.late_cancel_threshold_hours) ||
    SWITCHES.some((key) => draft[key] !== from[key])
  )
}

function take(rule: BillableRule): void {
  Object.assign(draft, rule)
  threshold.value = String(rule.late_cancel_threshold_hours)
  thresholdError.value = ''
}

const dirty = computed(() => differs(props.rule))

watch(
  () => props.rule,
  (next, previous) => {
    if (!differs(previous)) take(next)
  },
)

watch(threshold, () => (thresholdError.value = ''))

const { mutateAsync, asyncStatus } = useAdminMutation('setBillableRule', (rule: BillableRule) =>
  setBillableRule(rule),
)
const saving = computed(() => asyncStatus.value === 'loading')

async function save(): Promise<void> {
  if (saving.value) return
  const text = threshold.value.trim()
  const hours = Number(text)
  if (!/^\d+$/.test(text) || hours < 1 || hours > MAX_HOURS) {
    thresholdError.value = t('console.finance.prices.rule.badThreshold', { max: MAX_HOURS })
    return
  }
  try {
    take(await mutateAsync({ ...draft, late_cancel_threshold_hours: hours }))
    toast.success(t('console.finance.prices.rule.saved'))
  } catch (e) {
    toast.error(extractApiError(e, t('console.finance.prices.rule.saveFailed')))
  }
}
</script>

<style scoped>
.billable-rule__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.billable-rule__text {
  display: flex;
  flex-direction: column;
  gap: var(--space-hairline);
  min-width: 0;
}

.billable-rule__name {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.billable-rule__hint {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.billable-rule__threshold {
  max-width: 240px;
}

.billable-rule__threshold :deep(.v-input) {
  margin-bottom: 0;
}

.billable-rule__save {
  align-self: flex-start;
}
</style>
