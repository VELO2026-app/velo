<!--
  VELO Frontend -- CompanyModal (FE-357)

  The form of a company: a new one (name, curator and requisites), or the
  requisites of one that exists (`company` given). The curator is picked from
  the people the data layer offers. A taken name (409) is told next to the
  name; any other refusal is one toast and the form stays as it was. Leaving a
  changed form asks first.
-->

<template>
  <VModal
    :open="open"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="onClose"
  >
    <form class="company-form" novalidate @submit.prevent="submit">
      <h2 class="company-form__title">
        {{
          company ? t('console.companies.form.editTitle') : t('console.companies.form.createTitle')
        }}
      </h2>
      <template v-if="!company">
        <VInput
          v-model="form.name"
          :label="t('console.companies.form.name')"
          :error="errors.name"
          required
          autocomplete="off"
        />
        <VSelect
          v-model="form.curator"
          :label="t('console.companies.form.curator')"
          :placeholder="t('console.companies.form.curatorPlaceholder')"
          :options="curatorOptions"
          :error="errors.curator"
          required
        />
      </template>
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
          {{ company ? t('console.companies.form.save') : t('console.companies.form.create') }}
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
import { computed, reactive, ref, watch } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VInput, VModal, VSelect } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import {
  createCompany,
  updateConsoleSchool,
  type ConsoleSchoolDetail,
  type SchoolRequisites,
} from '@/api/adminCompanies'
import { ApiResponseError } from '@/api/client'
import { consoleCompanyCandidatesQuery, useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  open: boolean
  /** The company whose requisites are edited; none -- a new company. */
  company?: ConsoleSchoolDetail | undefined
}>()

const emit = defineEmits<{
  /** The company was written down or changed; its id. */
  saved: [id: string]
  close: []
}>()

const toast = useToast()

const candidates = useQuery(() => consoleCompanyCandidatesQuery(props.open && !props.company))
const curatorOptions = computed(() =>
  (candidates.data.value ?? []).map((p) => ({ value: p.user_id, label: p.display_name })),
)

interface Form {
  name: string
  curator: string
  email: string
  contractNumber: string
  contractDate: string
}

/** The form as it opens: empty for a new company, else its requisites. */
function opening(): Form {
  return {
    name: '',
    curator: '',
    email: props.company?.contact_email ?? '',
    contractNumber: props.company?.contract_number ?? '',
    contractDate: props.company?.contract_date ?? '',
  }
}

const form = reactive<Form>(opening())
const errors = reactive({ name: '', curator: '', email: '' })
// What the form opened with: a background refetch of the card does not count as typing.
const initial = ref<Form>(opening())
const saving = ref(false)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    initial.value = opening()
    Object.assign(form, initial.value)
    Object.assign(errors, { name: '', curator: '', email: '' })
  },
)

watch(
  () => form.name,
  () => (errors.name = ''),
)
watch(
  () => form.curator,
  () => (errors.curator = ''),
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
  props.company
    ? updateConsoleSchool(props.company.id, requisites())
    : createCompany({
        name: form.name.trim(),
        curator_user_id: form.curator,
        ...requisites(),
      }),
)

/** Whether the form can be sent; the reasons go next to their fields. */
function check(): boolean {
  if (!props.company) {
    if (!form.name.trim()) errors.name = t('console.companies.form.noName')
    if (!form.curator) errors.curator = t('console.companies.form.noCurator')
  }
  const email = form.email.trim()
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = t('console.companies.form.badEmail')
  }
  return !errors.name && !errors.curator && !errors.email
}

async function submit(): Promise<void> {
  // Before the checks: a second press while the first is in flight sends nothing.
  if (saving.value || !check()) return
  saving.value = true
  try {
    const saved = await mutation.mutateAsync()
    toast.success(
      props.company ? t('console.companies.form.saved') : t('console.companies.form.created'),
    )
    emit('saved', saved.id)
  } catch (e) {
    if (e instanceof ApiResponseError && e.status === 409) {
      errors.name = t('console.companies.form.nameTaken')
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
