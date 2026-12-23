<!--
  VELO Frontend -- LateChangeFields: "agreed with the client" and the reason of a
  late cancellation or move (FE-385)

  The two answers of composables/useLateChange.ts, inside the dialog that asks
  for them (CancelPracticeDialog, MovePracticeDialog).
-->

<template>
  <VCheckbox
    :model-value="late.agreed.value"
    :label="t('masterScreens.lateChange.agreed')"
    :disabled="disabled"
    data-testid="late-change-agreed"
    @update:model-value="late.setAgreed"
  />
  <VTextarea
    :model-value="late.reason.value"
    :label="t('masterScreens.lateChange.reason')"
    :placeholder="t('masterScreens.lateChange.reasonHint')"
    :rows="2"
    :maxlength="LATE_REASON_MAX_LENGTH"
    :disabled="disabled"
    autogrow
    bordered-at-rest
    data-testid="late-change-reason"
    @update:model-value="late.setReason"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VCheckbox, VTextarea } from '@/components/ui'
import { LATE_REASON_MAX_LENGTH, type LateChange } from '@/composables/useLateChange'

defineProps<{ late: LateChange; disabled?: boolean }>()
</script>
