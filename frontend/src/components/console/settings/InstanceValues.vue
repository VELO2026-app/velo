<!--
  VELO Frontend -- InstanceValues (FE-436)

  The values of the instance the admin changes on the fly (BE-360), at the top
  of the "instance" tab: they act at once, without a rebuild. A yes/no value
  (BE-397) is a switch, saved with its card like the rest. One card per
  group (settingFields.ts), saved on its own; a save sends only what changed.
  "Changed" is against the value the field was filled with: a field nobody typed
  in, or one put back, follows a background refetch and is never sent, so it
  cannot undo another admin's edit. The server's 422 lands at the field it
  names, both of them for a pair out of order. Without the payments option the
  money rules are left out: the server closes what reads them. A role that only
  views the settings reads the values.
-->

<template>
  <div class="values">
    <p class="values__note">{{ t('console.settings.values.note') }}</p>

    <ConsoleLoading v-if="loading" data-testid="values-loading" />

    <ConsoleCard v-else-if="error" data-testid="values-error">
      <VEmptyState icon="warning" :title="t('common.loadFailed')" :description="error">
        <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
      </VEmptyState>
    </ConsoleCard>

    <div v-else-if="values" class="values__cards">
      <ConsoleCard
        v-for="group in groups"
        :key="group.key"
        :title="t(`console.settings.values.group.${group.key}`)"
        :data-testid="`values-${group.key}`"
      >
        <form v-if="canManage" class="values__form" novalidate @submit.prevent="save(group)">
          <div v-for="field in group.fields" :key="field.name" class="values__field">
            <div v-if="field.kind === 'flag'" class="values__flag">
              <span>{{ settingLabel(field.name) }}</span>
              <VSwitch
                :model-value="form[field.name].text === 'true'"
                :aria-label="settingLabel(field.name)"
                :data-testid="`value-${field.name}`"
                @update:model-value="(on: boolean) => choose(field, String(on))"
              />
            </div>
            <VSelect
              v-else-if="field.kind === 'language'"
              :model-value="form[field.name].text"
              :label="settingLabel(field.name)"
              :options="languages"
              :error="form[field.name].error"
              :data-testid="`value-${field.name}`"
              flush
              @update:model-value="(value: string) => choose(field, value)"
            />
            <VInput
              v-else
              :model-value="form[field.name].text"
              v-bind="keyboard(field.kind)"
              :label="settingLabel(field.name)"
              :error="form[field.name].error"
              :data-testid="`value-${field.name}`"
              @update:model-value="(value: string) => enter(field, value)"
              @blur="settle(field)"
            >
              <template v-if="settingSuffix(field)" #suffix>{{ settingSuffix(field) }}</template>
            </VInput>
            <p v-if="span(field)" class="values__hint" :data-testid="`span-${field.name}`">
              = {{ span(field) }}
            </p>
            <p v-if="field.hint" class="values__hint">
              {{ t(`console.settings.values.field.${field.name}.hint`) }}
            </p>
          </div>
          <p v-if="NOTED_GROUPS.includes(group.key)" class="values__hint">
            {{ t(`console.settings.values.groupNote.${group.key}`) }}
          </p>
          <VButton
            type="submit"
            size="sm"
            class="values__save"
            :loading="savingGroup === group.key"
            :disabled="savingGroup !== null || !dirty(group)"
            :data-testid="`save-${group.key}`"
          >
            {{ t('console.settings.values.save') }}
          </VButton>
        </form>

        <dl v-else class="values__facts">
          <div
            v-for="field in group.fields"
            :key="field.name"
            class="values__fact"
            :data-testid="`value-${field.name}`"
          >
            <dt>{{ settingLabel(field.name) }}</dt>
            <dd>{{ shown(field) }}</dd>
          </div>
        </dl>
      </ConsoleCard>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { reactive, ref, watch } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VEmptyState, VInput, VSelect, VSwitch } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import {
  SETTING_GROUPS,
  serverErrors,
  settingChanged,
  settingGroups,
  sameSetting,
  settingLabel,
  settingsChange,
  settingSuffix,
  settingText,
  spanText,
  type SettingField,
  type SettingGroup,
  type SettingGroupKey,
  type SettingKind,
  type SettingName,
} from '@/components/console/settings/settingFields'
import { ApiResponseError } from '@/api/client'
import { changeAdminSettings } from '@/api/adminSettings'
import type { AdminSettings, SettingsChange } from '@/api/types'
import {
  adminFigures,
  adminSettingsQuery,
  useAdminMutation,
  writeSettings,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { SUPPORTED_LOCALES } from '@/platform/instance'
import { consoleHasPayments } from '@/utils/console/options'
import { amountDraft, countDraft } from '@/utils/inputRules'

defineProps<{
  /** The role may change the settings; another reads them. */
  canManage: boolean
}>()

/** The soft keyboard of a field; a list of percents takes the plain one. */
function keyboard(kind: SettingKind): { kind?: 'numeric' | 'decimal' } {
  if (kind === 'int') return { kind: 'numeric' }
  return kind === 'money' ? { kind: 'decimal' } : {}
}

/** The groups with a line that is about all their fields. */
const NOTED_GROUPS: readonly SettingGroupKey[] = ['dayParts', 'assistants']

/** One field: what is typed, what the server's value read as when it was filled, what is wrong. */
interface Field {
  text: string
  base: string
  error: string
}

const toast = useToast()
const queryCache = useQueryCache()

const {
  data: values,
  loading,
  error,
  retry,
} = adminFigures(useQuery(adminSettingsQuery), (e) =>
  toast.error(extractApiError(e, t('common.loadError'))),
)

const groups = settingGroups(consoleHasPayments())
const languages = SUPPORTED_LOCALES.map((code) => ({
  value: code,
  label: t(`ui.languageNames.${code}`),
}))

const fields = SETTING_GROUPS.flatMap((group) => group.fields)
const form = reactive(
  Object.fromEntries(fields.map((f) => [f.name, { text: '', base: '', error: '' }])),
) as Record<SettingName, Field>

function take(field: SettingField, current: AdminSettings): void {
  const text = settingText(field, current)
  form[field.name] = { text, base: text, error: '' }
}

/** Whether the field holds something else than it was filled with: only such one is sent. */
function typed(field: SettingField): boolean {
  return !sameSetting(field.kind, form[field.name].text, form[field.name].base)
}

watch(
  values,
  (current) => {
    if (!current) return
    for (const field of fields) if (!typed(field)) take(field, current)
  },
  { immediate: true },
)

function type(name: SettingName, value: string): void {
  form[name] = { ...form[name], text: value, error: '' }
}

/**
 * A field put back shows today's value once it is left (not mid-typing, where
 * the text would jump under the cursor). Its error stays.
 */
function settle(field: SettingField): void {
  const current = values.value
  if (!current || typed(field)) return
  const { error } = form[field.name]
  take(field, current)
  form[field.name].error = error
}

/**
 * What is typed into a number or an amount: the rest stays out, and a refused
 * key changes nothing. A list of percents takes what is typed.
 */
function enter(field: SettingField, value: string): void {
  const held = form[field.name].text
  let next = value
  if (field.kind === 'int') next = countDraft(value, held)
  else if (field.kind === 'money') next = amountDraft(value, held)
  if (next !== held) type(field.name, next)
}

/** A select has no typing to interrupt: a choice put back settles at once. */
function choose(field: SettingField, value: string): void {
  type(field.name, value)
  settle(field)
}

function dirty(group: SettingGroup): boolean {
  const current = values.value
  if (!current) return false
  return group.fields.some((f) => typed(f) && settingChanged(f, form[f.name].text, current))
}

/** The words for a value typed in seconds. */
function span(field: SettingField): string {
  return field.unit === 'seconds' ? spanText(form[field.name].text) : ''
}

/** A value as a role that only views reads it. */
function shown(field: SettingField): string {
  const current = values.value
  if (!current) return ''
  if (field.kind === 'flag') {
    return current[field.name]
      ? t('console.settings.instance.on')
      : t('console.settings.instance.off')
  }
  if (field.kind === 'language') {
    const language = languages.find((l) => l.value === current.support_language)
    return language?.label ?? current.support_language
  }
  const suffix = settingSuffix(field)
  const text = settingText(field, current)
  return suffix ? `${text} ${suffix}` : text
}

const { mutateAsync } = useAdminMutation(
  'changeSettings',
  (change: SettingsChange) => changeAdminSettings(change),
  { write: (answer) => writeSettings(queryCache, answer), waitForRefetch: false },
)
const savingGroup = ref<SettingGroupKey | null>(null)

async function save(group: SettingGroup): Promise<void> {
  // Before the checks: a second press while a save is in flight sends nothing.
  const current = values.value
  if (savingGroup.value !== null || !current) return
  for (const field of group.fields) form[field.name].error = ''
  const { change, errors } = settingsChange(
    group.fields.filter(typed),
    (name) => form[name].text,
    current,
  )
  const wrong = group.fields.filter((f) => errors[f.name])
  if (wrong.length > 0) {
    for (const field of wrong) form[field.name].error = errors[field.name] ?? ''
    return
  }
  // The same values written another way ("5,00"): nothing to send.
  if (Object.keys(change).length === 0) {
    for (const field of group.fields) take(field, current)
    return
  }
  savingGroup.value = group.key
  try {
    const answer = await mutateAsync(change)
    for (const field of group.fields) take(field, answer)
    toast.success(t('console.settings.values.saved'))
  } catch (e) {
    const found = e instanceof ApiResponseError ? serverErrors(e) : {}
    const named = group.fields.filter((f) => found[f.name])
    for (const field of named) form[field.name].error = found[field.name] ?? ''
    if (named.length === 0) {
      toast.error(extractApiError(e, t('console.settings.values.saveFailed')))
    }
  } finally {
    savingGroup.value = null
  }
}
</script>

<style scoped>
.values {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.values__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  /* Text on the page itself: the skin's page-text pair. */
  color: var(--velo-text-on-bg-muted);
}

.values__cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: var(--space-4);
}

.values__form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.values__field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.values__field > :deep(.v-input) {
  margin-bottom: 0;
}

/* A field with a unit (the kit's affix box) and the select take the look ConsoleCard
   gives a plain input: its rules do not reach them. */
.values__field :deep(.v-input:not(.v-input--error) .v-input__box:not(:focus-within)) {
  border-color: var(--velo-border-light);
}

.values__field :deep(.v-select__label) {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.values__field :deep(.v-select:not(.v-select--error) .v-select__field:not(:focus)) {
  border-color: var(--velo-border-light);
  font-size: var(--velo-fs-16);
}

.values__flag {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.values__hint {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.values__save {
  align-self: flex-start;
}

.values__facts {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.values__fact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: var(--velo-size-40);
  border-bottom: 1px solid var(--velo-border-light);
  font-size: var(--velo-fs-14);
}

.values__fact:last-child {
  border-bottom: 0;
}

.values__fact dt {
  color: var(--velo-text-secondary);
}

.values__fact dd {
  min-width: 0;
  margin: 0;
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
  text-align: end;
}

/* Below 1200 px the menu is folded to icons: one column. */
@media (max-width: 1199px) {
  .values__cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
