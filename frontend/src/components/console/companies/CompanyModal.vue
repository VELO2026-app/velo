<!--
  VELO Frontend -- CompanyModal (FE-357)

  The requisites of a company: contact address and contract, written down all
  three at once (PUT /admin/schools/{id}/requisites, BE-365). The fields take
  no more than the API keeps. A refused address is told at its field, any other
  refusal is one toast; the form stays as it was. The saved card is written at
  once, before it is read again. Leaving a changed form asks first.
-->

<template>
  <VModal
    :open="open"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="onClose"
  >
    <form ref="formEl" class="company-form" novalidate @submit.prevent="submit">
      <h2 class="company-form__title">{{ t('console.companies.form.editTitle') }}</h2>
      <VInput
        ref="emailField"
        v-model="form.email"
        type="email"
        kind="email"
        :label="t('console.companies.card.contact')"
        :error="errors.email || emailFormatError"
        :maxlength="CONTACT_EMAIL_MAX_LENGTH"
        autocomplete="off"
        @blur="onContactBlur"
      />
      <div class="company-form__pair">
        <VInput
          v-model="form.contractNumber"
          :label="t('console.companies.form.contractNumber')"
          :maxlength="CONTRACT_NUMBER_MAX_LENGTH"
          autocomplete="off"
        />
        <VInput
          v-model="form.contractDate"
          type="date"
          data-date="contract"
          :label="t('console.companies.form.contractDate')"
          :error="errors.contractDate"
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
import { reactive, ref, toRef, watch } from 'vue'
import { useQueryCache } from '@pinia/colada'
import { VButton, VInput, VModal } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import {
  CONTACT_EMAIL_MAX_LENGTH,
  CONTRACT_NUMBER_MAX_LENGTH,
  updateConsoleSchool,
  type ConsoleSchoolDetail,
  type SetSchoolRequisitesRequest,
} from '@/api/adminCompanies'
import { ApiResponseError } from '@/api/client'
import { useAdminMutation } from '@/composables/queries/admin'
import { adminKeys } from '@/composables/queries/adminKeys'
import { extractApiError } from '@/composables/useApiError'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { useEmailCheck } from '@/composables/useEmailCheck'
import { useToast } from '@/composables/useToast'
import { isDateCutShort } from '@/utils/inputRules'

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
const errors = reactive({ email: '', contractDate: '' })
const formEl = ref<HTMLFormElement | null>(null)
// What the form opened with: a background refetch of the card does not count as typing.
const initial = ref<Form>(opening())
const saving = ref(false)

const emailField = ref<{ focus: () => void } | null>(null)
const {
  formatError: emailFormatError,
  checkFormat: checkEmail,
  onAddressBlur: onEmailBlur,
  resetFormat: resetEmailCheck,
} = useEmailCheck(toRef(form, 'email'), emailField)
/** A stored address nobody touched is not judged: it is sent as it is. */
const addressTouched = (): boolean => form.email !== initial.value.email
function onContactBlur(): void {
  if (addressTouched()) onEmailBlur()
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    initial.value = opening()
    Object.assign(form, initial.value)
    errors.email = ''
    errors.contractDate = ''
    resetEmailCheck()
  },
)

watch(
  () => form.email,
  () => (errors.email = ''),
)
watch(
  () => form.contractDate,
  () => (errors.contractDate = ''),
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
function requisites(): SetSchoolRequisitesRequest {
  return {
    contact_email: form.email.trim() || null,
    contract_number: form.contractNumber.trim() || null,
    contract_date: form.contractDate || null,
  }
}

const queryCache = useQueryCache()
const mutation = useAdminMutation(
  'changeCompany',
  () => updateConsoleSchool(props.company.id, requisites()),
  { write: (saved) => queryCache.setQueryData(adminKeys.consoleSchool(saved.id), saved) },
)

/** Whether the form can be sent; the reason goes next to the field. */
function check(): boolean {
  const emailOk = !form.email.trim() || !addressTouched() || checkEmail()
  // A date typed in part reads as empty: sent so, it would erase the stored one.
  errors.contractDate = isDateCutShort(formEl.value, 'contract')
    ? t('console.finance.prices.editor.noDate')
    : ''
  return emailOk && !errors.email && !errors.contractDate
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
    // The server's rule is wider than the field's own check.
    if (e instanceof ApiResponseError && e.code === 'address_invalid') {
      errors.email = t('console.companies.form.badEmail')
      return
    }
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
