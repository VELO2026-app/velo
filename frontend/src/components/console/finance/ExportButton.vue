<!--
  VELO Frontend -- ExportButton (FE-353)

  The Excel button of the finance screens. It stays off until the backend
  exports the files (BE-251) and says so: as a tooltip for the mouse, as the
  button's description for a screen reader.
-->

<template>
  <div class="finance-export">
    <VButton size="sm" variant="outline" disabled :aria-describedby="hintId" :title="hint">
      <span class="finance-export__label">
        <IconShare :size="20" aria-hidden="true" />
        {{ label }}
      </span>
    </VButton>
    <span :id="hintId" class="velo-sr-only">{{ hint }}</span>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, useId } from 'vue'
import { VButton } from '@/components/ui'
import { IconShare } from '@/components/icons'

defineProps<{
  /** What the button would export. */
  label: string
}>()

const hintId = useId()
const hint = computed(() => t('console.finance.report.exportHint'))
</script>

<style scoped>
/* VButton wraps its content in an inline span: the icon needs its own row. */
.finance-export__label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}
</style>
