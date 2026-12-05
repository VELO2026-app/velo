<!--
  VELO Frontend -- SendMessageModal (Master DS, 2026-06-11; REAL send -- T3)

  The write-message sheet (i18n:common.writeMessage), reused on the student
  screens (list / profile / summary / analytics). REAL since the T3 chat
  backend landed: Send (i18n:common.submitSend) open-or-gets the eternal DM
  and posts the text. Same open-then-send split
  as BookingConfirmedView.onSendRequest: one in-flight flag, success toasts
  and closes, a failure toasts and leaves the sheet standing with the draft
  (the retry is safe -- comms dedups on the pair). Visual contract: recipient
  chip + message textarea + the cancel / send pair (i18n:ui.cancel /
  i18n:common.submitSend).

  Two directed pairs, one component (owner 2026-09-30):
    - studentId -- master-side caller: POST /chats/students {student_id}
      (openStudentChat), the master zone screens' path;
    - masterId  -- the PUBLIC master profile's write-message action
      (i18n:common.writeMessage, MasterPublicView): POST /chats {master_id}
      (openChat), the same thread the visitor's own ask-a-question button
      (the legacy label, replaced by i18n:common.writeMessage) opens. When
      both ids are passed the master wins; exactly one is passed in practice.
-->

<template>
  <VModal
    :open="open"
    :show-close="false"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="$emit('close')"
  >
    <div class="send-msg">
      <div class="send-msg__chip">
        <VAvatar :name="name" size="md" />
        <span class="send-msg__name">{{ name }}</span>
      </div>
      <!-- maxlength is a native attr VTextarea forwards to the field, the same
           4000 cap the chat thread's own Composer enforces. -->
      <VTextarea
        v-model="text"
        kind="message"
        :placeholder="t('chat.messagePlaceholder')"
        :rows="5"
        maxlength="4000"
      />
      <div class="send-msg__actions">
        <VButton variant="danger" block :disabled="sending" @click="guard.leave">
          {{ t('ui.cancel') }}
        </VButton>
        <VButton variant="primary" block :loading="sending" @click="onSend">
          {{ t('common.submitSend') }}
        </VButton>
      </div>
    </div>
  </VModal>

  <DiscardChangesDialog
    :open="guard.confirming.value"
    @discard="guard.discard"
    @keep-editing="guard.keepEditing"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, watch } from 'vue'
import { VModal, VAvatar, VTextarea, VButton } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import { useToast } from '@/composables/useToast'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { extractApiError } from '@/composables/useApiError'
import { openChat, openStudentChat, sendChatMessage } from '@/api/chats'
import { createAttemptKeys } from '@/api/attemptKeys'

// tz-i18n 2.2b: composer copy + result toasts via chat.* / ui.*.

const props = withDefaults(
  defineProps<{
    open: boolean
    /** Master-side caller (master zone screens): the student to DM. */
    studentId?: string
    name: string
    /** Public-profile caller (MasterPublicView): the VERIFIED master to DM
     *  -- wins over studentId when both are passed. */
    masterId?: string
  }>(),
  { studentId: '', masterId: '' },
)
const emit = defineEmits<{ close: [] }>()

const toast = useToast()
const text = ref('')
const sending = ref(false)
// One key per send attempt (FE-242): a repeat after a lost answer is the same write.
const sendKeys = createAttemptKeys()

// Reset the field each time the sheet opens.
watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) text.value = ''
  },
)

// A typed message is unsaved work: leaving asks first (FE-233). While the send
// is in flight the dialog closes as it always did -- the request goes on.
const guard = useDiscardGuard({
  dirty: () => text.value.trim() !== '' && !sending.value,
  onDiscard: () => emit('close'),
  open: () => props.open,
})

async function onSend(): Promise<void> {
  // Two calls, in order: open-or-get the DM, then post the text. ONE flag
  // guards both (VButton's own :loading already blocks the button; this is
  // the logic-level twin). A failure leaves the draft in place and toasts --
  // the retry re-uses the same thread, so nothing double-sends.
  const body = text.value.trim()
  if (!body || sending.value) return
  sending.value = true
  try {
    const thread = props.masterId
      ? await openChat(props.masterId)
      : await openStudentChat(props.studentId)
    await sendChatMessage(thread.id, body, sendKeys.keyFor(thread.id, body))
    sendKeys.settle()
    toast.success(t('chat.sent'))
    emit('close')
  } catch (e) {
    sendKeys.settle(e)
    toast.error(extractApiError(e, t('chat.sendFailed')))
  } finally {
    sending.value = false
  }
}
</script>

<style scoped>
.send-msg {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.send-msg__chip {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  background: var(--velo-glass-blue-15);
  border-radius: var(--velo-radius-10);
  padding: var(--velo-gap-11) var(--space-4);
}

.send-msg__name {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  /* A name with no break wraps inside the chip instead of panning the modal (FE-340). */
  overflow-wrap: anywhere;
}

.send-msg__actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
}

/* VTextarea owns a bottom margin; drop it so the modal's gap controls spacing. */
.send-msg :deep(.v-textarea) {
  margin-bottom: 0;
}

/* The textarea rests with a transparent border (white plate) — invisible on the
   white modal. Give it a visible frame here so the input area reads clearly
   (design «3 Students» message sheet). */
.send-msg :deep(.v-textarea__field) {
  border-color: var(--velo-border);
}
</style>
