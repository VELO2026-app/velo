<!--
  VELO Frontend -- PracticePaymentRuleCard (FE-358)

  The rule by which a session of a practice is charged for, in words beside
  the participants. The late-cancel threshold is the instance's setting as it
  stands (BE-339): it judges the next cancellation, not the ones already
  decided. An event for a company is paid as a whole (BE-323), so its
  participants carry no billable mark, and the card says so.
-->

<template>
  <ConsoleCard :title="t('console.practices.detail.outcomes.rule.title')">
    <div class="payment-rule">
      <p v-if="companyEvent" data-testid="rule-company-event">
        {{ t('console.practices.detail.outcomes.rule.companyEvent') }}
      </p>
      <p v-else data-testid="rule-billable">
        {{ t('console.practices.detail.outcomes.rule.billable') }}
      </p>
      <p data-testid="rule-threshold">
        {{ t('console.practices.detail.outcomes.rule.threshold', { hours: thresholdHours }) }}
      </p>
      <p>{{ t('console.practices.detail.outcomes.rule.decided') }}</p>
    </div>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import ConsoleCard from '@/components/console/ConsoleCard.vue'

defineProps<{
  /** Hours before the start from which a cancellation counts as late. */
  thresholdHours: number
  /** The practice is an event for a company now. */
  companyEvent: boolean
}>()
</script>

<style scoped>
.payment-rule {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-secondary);
}

.payment-rule p {
  margin: 0;
}
</style>
