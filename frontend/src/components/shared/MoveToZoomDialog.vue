<!--
  VELO Frontend -- MoveToZoomDialog: "move the session to Zoom?" (FE-505)

  The one question of composables/useMoveToZoom.ts, for every screen that
  offers the move. A refusal another attempt may change takes the question's
  place, and the confirming button becomes the retry.
-->

<template>
  <VConfirmDialog
    :open="move.reason.value !== null"
    :title="title"
    :message="message"
    :confirm-label="
      move.problem.value === null ? t('user.screens.meetCall.move.action') : t('common.retry')
    "
    :cancel-label="lost ? t('user.screens.meetCall.move.wait') : t('ui.cancel')"
    :loading="move.moving.value"
    data-testid="move-to-zoom"
    @confirm="move.confirm"
    @cancel="move.cancel"
  />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { t } from '@/locales'
import { VConfirmDialog } from '@/components/ui'
import type { MoveToZoom } from '@/composables/useMoveToZoom'

const props = defineProps<{ move: MoveToZoom }>()

// The words stay while the closed dialog fades out.
const lost = ref(false)
watch(props.move.reason, (reason) => {
  if (reason !== null) lost.value = reason === 'lost'
})

const title = computed(() => {
  if (props.move.problem.value !== null) return ''
  return lost.value
    ? t('user.screens.meetCall.move.lostTitle')
    : t('user.screens.meetCall.move.askTitle')
})

const message = computed(
  () =>
    props.move.problem.value ??
    (lost.value
      ? t('user.screens.meetCall.move.askTitle')
      : t('user.screens.meetCall.move.askText')),
)
</script>
