<!--
  VELO Frontend -- FinanceBar (FE-353)

  The row over a finance screen: the month (kept in the URL, useUrlMonth), a
  slot for a narrower period inside it, and the Excel button on the right
  (`sheet`: the file of the screen under the bar, null until it has figures).

  Slots: default (after the month).
-->

<template>
  <div class="finance-bar">
    <div class="finance-bar__period">
      <ConsoleStepper
        :label="formatMonth(month)"
        :prev-label="t('ui.prevMonth')"
        :next-label="t('ui.nextMonth')"
        :at-end="isCurrent"
        @step="step"
      />
      <slot />
    </div>
    <ExportButton :label="t('console.finance.report.export')" :sheet="sheet" />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import ConsoleStepper from '@/components/console/ConsoleStepper.vue'
import type { ExcelSheet } from '@/components/console/finance/excelFile'
import ExportButton from '@/components/console/finance/ExportButton.vue'
import { formatMonth } from '@/components/console/finance/reportFormat'
import { useUrlMonth } from '@/composables/console/useUrlMonth'

defineProps<{
  /** The Excel file of the screen, built on the click; null -- nothing to export yet. */
  sheet: (() => ExcelSheet) | null
}>()

const { month, isCurrent, step } = useUrlMonth()
</script>

<style scoped>
.finance-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.finance-bar__period {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}
</style>
