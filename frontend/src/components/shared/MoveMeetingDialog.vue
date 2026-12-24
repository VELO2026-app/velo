<!--
  VELO Frontend -- MoveMeetingDialog: "move the meeting to another service?" (FE-505)

  The one question of composables/useMoveMeeting.ts, for every screen that
  offers the move. A refusal another attempt may change takes the question's
  place, and the confirming button becomes the retry.
-->

<template>
  <VConfirmDialog
    :open="move.reason.value !== null"
    :title="title"
    :message="message"
    :confirm-label="
      move.problem.value === null ? t('user.screens.practiceMove.action') : t('common.retry')
    "
    :cancel-label="lost ? t('user.screens.practiceMove.wait') : t('ui.cancel')"
    :loading="move.moving.value"
    data-testid="move-meeting"
    @confirm="move.confirm"
    @cancel="move.cancel"
  />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { t } from '@/locales'
import { VConfirmDialog } from '@/components/ui'
import type { MeetingMove } from '@/composables/useMoveMeeting'

const props = defineProps<{ move: MeetingMove }>()

// The words stay while the closed dialog fades out.
const lost = ref(false)
watch(props.move.reason, (reason) => {
  if (reason !== null) lost.value = reason === 'lost'
})

const title = computed(() => {
  if (props.move.problem.value !== null) return ''
  return lost.value
    ? t('user.screens.practiceMove.lostTitle')
    : t('user.screens.practiceMove.askTitle')
})

const message = computed(
  () =>
    props.move.problem.value ??
    (lost.value ? t('user.screens.practiceMove.askTitle') : t('user.screens.practiceMove.askText')),
)
</script>
