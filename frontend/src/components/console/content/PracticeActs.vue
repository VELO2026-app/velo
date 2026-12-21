<!--
  VELO Frontend -- PracticeActs (FE-492, BE-398)

  What an admin does with a master's practice from its console card, by the
  master's own rules (EditPracticeView): a draft is edited or deleted, a
  scheduled or live one edited or cancelled, a finished or cancelled one
  neither. The confirmations and the words after are the master's: the same
  refunds reach the participants, and the server tells the master.

  Draws header buttons; the card decides whether to draw them at all.
-->

<template>
  <VButton
    variant="outline"
    size="sm"
    :loading="opening"
    :disabled="busy"
    data-testid="practice-act-edit"
    @click="emit('edit')"
    >{{ t('console.practices.detail.acts.edit') }}</VButton
  >
  <VButton
    v-if="record.status === 'draft'"
    variant="danger"
    size="sm"
    :disabled="busy"
    data-testid="practice-act-delete"
    @click="deleteOpen = true"
    >{{ t('masterScreens.editPractice.actions.deleteDraft') }}</VButton
  >
  <VButton
    v-else
    variant="danger"
    size="sm"
    :disabled="busy"
    data-testid="practice-act-cancel"
    @click="cancelOpen = true"
    >{{ t('masterScreens.editPractice.actions.cancelPractice') }}</VButton
  >

  <CancelPracticeDialog
    :open="cancelOpen"
    :practice="record"
    :loading="cancelling"
    @confirm="cancel"
    @cancel="cancelOpen = false"
  />
  <VConfirmDialog
    :open="deleteOpen"
    :message="t('masterScreens.editPractice.draft.deleteConfirm')"
    :confirm-label="t('ui.delete')"
    danger
    :loading="deleting"
    @confirm="remove"
    @cancel="deleteOpen = false"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useQueryCache } from '@pinia/colada'
import { VButton, VConfirmDialog } from '@/components/ui'
import CancelPracticeDialog from '@/components/shared/CancelPracticeDialog.vue'
import { adminPracticeRefusalText } from '@/components/console/people/adminPracticeRefusals'
import { cancelPracticeForMaster, deletePracticeForMaster } from '@/api/adminPracticeActs'
import type { PracticeResponse } from '@/api/types'
import { useAdminMutation, writePracticeRecord } from '@/composables/queries/admin'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  /** The practice's whole record: a draft, a scheduled or a live one. */
  record: PracticeResponse
  /** The edit is being opened (the record is read again first). */
  opening?: boolean
}>()

const emit = defineEmits<{
  edit: []
  /** The draft is gone. */
  deleted: []
}>()

/** Set while a delete runs, so that the card stops reading a practice that is going. */
const removing = defineModel<boolean>('removing', { required: true })

const toast = useToast()
const queryCache = useQueryCache()

const cancelOpen = ref(false)
const deleteOpen = ref(false)
const cancelling = ref(false)
// `removing` comes back only with the parent's next render, too late to stop a
// second press: the guard has its own flag.
const deleting = ref(false)
const busy = computed(() => cancelling.value || deleting.value)

const cancelMutation = useAdminMutation(
  'cancelMasterPractice',
  (scope: 'this' | 'this_and_future') => cancelPracticeForMaster(props.record.id, scope),
  { write: (record) => writePracticeRecord(queryCache, record), waitForRefetch: false },
)

async function cancel(scope: 'this' | 'this_and_future'): Promise<void> {
  if (busy.value) return
  cancelling.value = true
  try {
    await cancelMutation.mutateAsync(scope)
    cancelOpen.value = false
    toast.success(t('masterScreens.editPractice.toast.cancelledRefunded'))
  } catch (e) {
    toast.error(adminPracticeRefusalText(e, t('masterScreens.editPractice.toast.cancelFailed')))
  } finally {
    cancelling.value = false
  }
}

const deleteMutation = useAdminMutation(
  'deleteMasterPractice',
  () => deletePracticeForMaster(props.record.id),
  { waitForRefetch: false },
)

async function remove(): Promise<void> {
  if (busy.value) return
  deleting.value = true
  removing.value = true
  try {
    await deleteMutation.mutateAsync()
    deleteOpen.value = false
    toast.success(t('masterScreens.editPractice.toast.draftDeleted'))
    emit('deleted')
  } catch (e) {
    deleting.value = false
    removing.value = false
    toast.error(adminPracticeRefusalText(e, t('masterScreens.editPractice.toast.deleteFailed')))
  }
}
</script>
