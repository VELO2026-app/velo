<!--
  VELO Frontend -- ScheduleModal (FE-367, demo build)

  When a scheduled announcement should go: one date-time field, read on the
  clock of this computer, and the "schedule" button. A time that has passed is
  refused here and, as `error`, when the server says so. Leaving with a time
  typed asks first. The form owns the request and `loading`.
-->

<template>
  <VModal
    :open="open"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="onClose"
  >
    <form class="schedule" novalidate @submit.prevent="submit">
      <h2 class="schedule__title">{{ t('console.mail.extras.scheduleModal.title') }}</h2>
      <VInput
        v-model="when"
        type="datetime-local"
        :label="t('console.mail.extras.scheduleModal.when')"
        :min="earliest"
        :error="shownError"
        :disabled="loading"
        @update:model-value="clearErrors"
      />
      <p class="schedule__hint">{{ t('console.mail.extras.scheduleModal.hint') }}</p>
      <div class="schedule__actions">
        <VButton type="button" variant="ghost" @click="guard.leave">
          {{ t('console.mail.extras.scheduleModal.cancel') }}
        </VButton>
        <VButton type="submit" :loading="loading" data-testid="schedule-submit">
          {{ t('console.mail.extras.scheduleModal.submit') }}
        </VButton>
      </div>
    </form>
  </VModal>

  <DiscardChangesDialog
    :open="guard.confirming.value"
    @discard="guard.discard"
    @keep-editing="guard.keepEditing"
  />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { DateTime } from 'luxon'
import { t } from '@/locales'
import { VButton, VInput, VModal } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import { useDiscardGuard } from '@/composables/useDiscardGuard'

const props = defineProps<{
  open: boolean
  /** The request is in flight. */
  loading: boolean
  /** Why the server would not take the time; empty when it did not refuse. */
  error: string
}>()

const emit = defineEmits<{
  /** The time to send at, ISO 8601. */
  confirm: [at: string]
  close: []
}>()

/** The field's value: `YYYY-MM-DDTHH:mm` on the clock of this computer. */
const when = ref('')
const localError = ref('')
const serverError = ref('')
const earliest = ref('')

const shownError = computed(() => localError.value || serverError.value)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    when.value = ''
    localError.value = ''
    serverError.value = ''
    earliest.value = DateTime.local().toFormat("yyyy-MM-dd'T'HH:mm")
  },
  { immediate: true },
)
watch(
  () => props.error,
  (error) => (serverError.value = error),
)

function clearErrors(): void {
  localError.value = ''
  serverError.value = ''
}

function onClose(): void {
  // A request in flight keeps its window: the outcome would go unseen.
  if (props.loading) return
  emit('close')
}

const guard = useDiscardGuard({
  dirty: () => when.value !== '' && !props.loading,
  onDiscard: onClose,
  open: () => props.open,
})

function submit(): void {
  if (props.loading) return
  if (when.value === '') {
    localError.value = t('console.mail.extras.scheduleModal.required')
    return
  }
  const at = DateTime.fromISO(when.value)
  if (!at.isValid || at.toMillis() <= Date.now()) {
    localError.value = t('console.mail.extras.scheduleModal.past')
    return
  }
  emit('confirm', at.toUTC().toISO())
}
</script>

<style scoped>
.schedule {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.schedule__title {
  margin: 0 0 var(--space-2);
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
}

.schedule__hint {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.schedule__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-3);
  margin-top: var(--space-3);
}
</style>
