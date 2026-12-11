<!--
  VELO Frontend -- ExportButton (FE-353, FE-419)

  The Excel button of the finance screens: builds the file from what the screen
  holds and saves it. Off while the screen has no figures. A click while the
  file is being made does nothing; a failure is told and reported.
-->

<template>
  <VButton size="sm" variant="outline" :disabled="!sheet" :loading="saving" @click="save">
    <span class="finance-export__label">
      <IconShare :size="20" aria-hidden="true" />
      {{ label }}
    </span>
  </VButton>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref } from 'vue'
import { VButton } from '@/components/ui'
import { IconShare } from '@/components/icons'
import { saveExcel, type ExcelSheet } from '@/components/console/finance/excelFile'
import { useToast } from '@/composables/useToast'
import { reportError } from '@/platform/error-reporter'

const props = defineProps<{
  /** What the button would export. */
  label: string
  /** The file of what is on screen, built on the click; null -- nothing to export yet. */
  sheet: (() => ExcelSheet) | null
}>()

const toast = useToast()
const saving = ref(false)

async function save(): Promise<void> {
  if (saving.value || !props.sheet) return
  saving.value = true
  try {
    await saveExcel(props.sheet())
  } catch (e) {
    reportError(e, { source: 'action', info: 'finance export' })
    toast.error(t('console.finance.report.exportFailed'))
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
/* VButton wraps its content in an inline span: the icon needs its own row. */
.finance-export__label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}
</style>
