<!--
  VELO Frontend -- CompanyModal (FE-357)

  The requisites of a company: contact address and contract. No endpoint keeps
  them, so the form exists only in a demo build
  (utils/console/companyCapabilities.ts). A refusal is one toast and the form
  stays as it was. Leaving a changed form asks first.
-->

<template>
  <VModal
    :open="open"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="onClose"
  >
    <form class="company-form" novalidate @submit.prevent="submit">
      <h2 class="company-form__title">{{ t('console.companies.form.editTitle') }}</h2>
      <VInput
        v-model="form.email"
        type="email"
        :label="t('console.companies.card.contact')"
        :error="errors.email"
        autocomplete="off"
      />
      <div class="company-form__pair">
        <VInput
          v-model="form.contractNumber"
          :label="t('console.companies.form.contractNumber')"
          autocomplete="off"
        />
        <VInput
          v-model="form.contractDate"
          type="date"
          :label="t('console.companies.form.contractDate')"
        />
      </div>
      <div class="company-form__actions">
        <VButton type="button" variant="ghost" @click="guard.leave">
          {{ t('console.companies.form.cancel') }}
        </VButton>
        <VButton type="submit" variant="primary" :loading="saving">
          {{ t('console.companies.form.save') }}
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
import { t } from '@/locales'
import { reactive, ref, watch } from 'vue'
import { VButton, VInput, VModal } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import {
  updateConsoleSchool,
  type ConsoleSchoolDetail,
  type SchoolRequisites,
} from '@/api/adminCompanies'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  open: boolean
  /** The company whose requisites are edited. */
  company: ConsoleSchoolDetail
}>()

const emit = defineEmits<{
  /** The requisites were written down. */
  saved: []
  close: []
}>()

const toast = useToast()

interface Form {
  email: string
  contractNumber: string
  contractDate: string
}

/** The form as it opens: the company's requisites. */
function opening(): Form {
  return {
    email: props.company.contact_email ?? '',
    contractNumber: props.company.contract_number ?? '',
    contractDate: props.company.contract_date ?? '',
  }
}

const form = reactive<Form>(opening())
const errors = reactive({ email: '' })
// What the form opened with: a background refetch of the card does not count as typing.
const initial = ref<Form>(opening())
const saving = ref(false)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    initial.value = opening()
    Object.assign(form, initial.value)
    errors.email = ''
  },
)

watch(
  () => form.email,
  () => (errors.email = ''),
)

function onClose(): void {
  // A request in flight keeps its window: the outcome would go unseen.
  if (saving.value) return
  emit('close')
}

const guard = useDiscardGuard({
  dirty: () =>
    !saving.value &&
    (Object.keys(initial.value) as (keyof Form)[]).some((key) => form[key] !== initial.value[key]),
  onDiscard: onClose,
  open: () => props.open,
})

/** An empty field is "not written down". */
function requisites(): SchoolRequisites {
  return {
    contact_email: form.email.trim() || null,
    contract_number: form.contractNumber.trim() || null,
    contract_date: form.contractDate || null,
  }
}

const mutation = useAdminMutation('changeCompany', () =>
  updateConsoleSchool(props.company.id, requisites()),
)

/** Whether the form can be sent; the reason goes next to the field. */
function check(): boolean {
  const email = form.email.trim()
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = t('console.companies.form.badEmail')
  }
  return !errors.email
}

async function submit(): Promise<void> {
  // Before the check: a second press while the first is in flight sends nothing.
  if (saving.value || !check()) return
  saving.value = true
  try {
    await mutation.mutateAsync()
    toast.success(t('console.companies.form.saved'))
    emit('saved')
  } catch (e) {
    toast.error(extractApiError(e, t('console.companies.form.failed')))
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.company-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.company-form__title {
  margin: 0 0 var(--space-2);
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
}

.company-form__pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--space-4);
}

.company-form__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-3);
  margin-top: var(--space-3);
}
</style>
