<!--
  VELO Frontend -- RolesPanel (FE-270, FE-368)

  The "roles and rights" tab of the settings: the matrix of module x role
  levels, the "new role" button and -- demo only -- "look at the console as"
  a role. The rows are the modules this instance has (the menu's own filter),
  one row per unit of access (BE-252). The owner's column never changes; the
  other cells change at once and say so in the journal, and the role's name in
  the head opens its form (rename, delete). A role somebody holds is not
  deleted, so the form is told how many hold it. With more roles than the
  card holds, the matrix scrolls sideways under its module column.
-->

<template>
  <div class="roles">
    <p class="roles__note">{{ t('console.settings.roles.note') }}</p>

    <div class="roles__bar">
      <div class="roles__preview">
        <span class="roles__preview-label" aria-hidden="true">{{
          t('console.settings.roles.previewAs')
        }}</span>
        <VSelect
          flush
          outlined
          :aria-label="t('console.settings.roles.previewAs')"
          :model-value="viewedId"
          :options="roleOptions"
          :disabled="switching"
          @update:model-value="onViewAs"
        />
      </div>
      <VButton v-if="canManage" size="sm" variant="primary" @click="creating = true">
        {{ t('console.settings.roles.newRole') }}
      </VButton>
    </div>

    <PeopleListCard
      :loading="loading"
      :failed="failed"
      :error-title="t('console.settings.roles.loadFailed')"
      @retry="query.refetch()"
    >
      <!-- Without the controls nothing inside takes focus: the box itself does,
           so the keyboard can still scroll to the last role. -->
      <div
        class="roles__scroll"
        :role="canManage ? undefined : 'group'"
        :aria-label="canManage ? undefined : t('console.settings.roles.matrix')"
        :tabindex="canManage ? undefined : 0"
      >
        <ConsoleTable
          class="roles__matrix"
          :columns="columns"
          :rows="rows"
          :label="t('console.settings.roles.matrix')"
        >
          <template v-for="column in editableColumns" :key="column.role.id" #[column.head]>
            <button
              type="button"
              class="roles__role"
              :aria-label="t('console.settings.roles.edit', { role: column.role.name })"
              @click="editing = column.role"
            >
              <span class="roles__role-name">{{ column.role.name }}</span>
              <IconPen :size="14" aria-hidden="true" />
            </button>
          </template>
          <template #cell-module="{ row }">{{ row.label }}</template>
          <template v-for="column in roleColumns" :key="column.role.id" #[column.slot]="{ row }">
            <AccessCell
              :level="levelOf(column.role, row.id)"
              :label="
                t('console.settings.roles.cell', { role: column.role.name, module: row.label })
              "
              :editable="canManage && !column.role.is_owner"
              :busy="saving !== null"
              @change="(level) => setLevel(column.role.id, row.id, level)"
            />
          </template>
        </ConsoleTable>
      </div>
    </PeopleListCard>

    <RoleCreateModal
      :open="creating"
      :taken="roles.map((role) => role.name)"
      @close="creating = false"
    />
    <RoleEditModal
      :open="editing !== null"
      :role="editing"
      :taken="roles.filter((role) => role.id !== editing?.id).map((role) => role.name)"
      :holders="holders"
      @close="editing = null"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VSelect } from '@/components/ui'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import AccessCell from '@/components/console/settings/AccessCell.vue'
import RoleCreateModal from '@/components/console/settings/RoleCreateModal.vue'
import RoleEditModal from '@/components/console/settings/RoleEditModal.vue'
import { IconPen } from '@/components/icons'
import { useRolePreview } from '@/components/console/settings/useRolePreview'
import { setAdminRoleAccess, type AccessLevel, type AdminRole } from '@/api/adminAccess'
import {
  adminMyAccessQuery,
  adminRolesQuery,
  adminTeamQuery,
  loadMyAdminAccess,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { isOptionEnabled } from '@/platform/instance'
import {
  CONSOLE_MODULES,
  consoleModuleVisible,
  consoleRouteName,
  type ConsoleModuleKey,
} from '@/utils/console/modules'

const props = defineProps<{
  /** The viewer may change roles (settings: manage). */
  canManage: boolean
}>()

const router = useRouter()
const toast = useToast()

const query = useQuery(adminRolesQuery)
const { loading, failed } = screenQueryState(query)
const roles = computed<AdminRole[]>(() => query.data.value ?? [])
// A failed refetch over the matrix shown is told once.
onFailedRequest(query, (error) => {
  if (query.data.value !== undefined)
    toast.error(extractApiError(error, t('console.settings.roles.loadFailed')))
})

// The rows are the instance's modules; the role's own levels do not hide one
// here -- the matrix is where the levels are set.
const rows = computed(() =>
  CONSOLE_MODULES.filter((m) => consoleModuleVisible(m, isOptionEnabled, null)).map((m) => ({
    id: m.key,
    label: t(`console.modules.${m.key}`),
  })),
)

const MODULE_WIDTH = 190
const ROLE_WIDTH = 140
const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'module', label: t('console.settings.roles.module'), width: MODULE_WIDTH },
  ...roles.value.map((role) => ({ key: role.id, label: role.name, width: ROLE_WIDTH })),
])
// A dynamic slot name leaves the row untyped; this names what its id is.
const roleColumns = computed(() => roles.value.map((role) => ({ role, slot: `cell-${role.id}` })))
/** The heads that open a role's form: any but the owner's, for a role that may manage. */
const editableColumns = computed(() =>
  props.canManage
    ? roles.value.filter((r) => !r.is_owner).map((role) => ({ role, head: `head-${role.id}` }))
    : [],
)
/** The cell whose change is in flight, `<role>:<module>`, and the level chosen. */
const saving = ref<{ cell: string; level: AccessLevel } | null>(null)
// While it is in flight the cell shows the choice, not the level it replaces.
const levelOf = (role: AdminRole, module: ConsoleModuleKey): AccessLevel =>
  saving.value?.cell === `${role.id}:${module}` ? saving.value.level : role.access[module]
const setAccess = useAdminMutation(
  'setRoleAccess',
  (v: { roleId: string; module: ConsoleModuleKey; level: AccessLevel }) =>
    setAdminRoleAccess(v.roleId, v.module, v.level),
)

async function setLevel(
  roleId: string,
  module: ConsoleModuleKey,
  level: AccessLevel,
): Promise<void> {
  saving.value = { cell: `${roleId}:${module}`, level }
  try {
    await setAccess.mutateAsync({ roleId, module, level })
  } catch (e) {
    toast.error(extractApiError(e, t('console.settings.roles.saveFailed')))
  } finally {
    saving.value = null
  }
}

const creating = ref(false)

// -- Rename or delete a role ---------------------------------------------------

/** The role whose form is open: as it was when opened. */
const editing = ref<AdminRole | null>(null)
const team = useQuery(adminTeamQuery)
/** How many hold that role; null while the team is not known. */
const holders = computed(() => {
  const members = team.data.value
  return members === undefined
    ? null
    : members.filter((m) => m.role_id === editing.value?.id).length
})

// -- Look at the console as a role (demo) -------------------------------------

const mine = useQuery(adminMyAccessQuery)
const viewedId = computed(() => mine.data.value?.role.id ?? '')
const roleOptions = computed(() => roles.value.map((r) => ({ value: r.id, label: r.name })))
const { viewAs, busy: switching } = useRolePreview()

// The effect is on the menu and the screens, so a switch to another role goes
// to the first module it may open.
async function onViewAs(roleId: string): Promise<void> {
  const owner = roles.value.find((r) => r.id === roleId)?.is_owner === true
  if (!(await viewAs(owner ? null : roleId)) || owner) return
  const access = (await loadMyAdminAccess())?.access ?? null
  const first = CONSOLE_MODULES.find((m) => consoleModuleVisible(m, isOptionEnabled, access))
  void router.push(first ? { name: consoleRouteName(first.key) } : { name: 'console-no-access' })
}
</script>

<style scoped>
.roles {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.roles__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  /* Text on the page itself: the skin's page-text pair. */
  color: var(--velo-text-on-bg-muted);
}

.roles__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.roles__preview {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.roles__preview-label {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-on-bg-muted);
  white-space: nowrap;
}

.roles__scroll {
  overflow-x: auto;
}

.roles__scroll:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: -2px;
}

.roles__matrix {
  min-width: max-content;
}

/* A role's name in the head: a button that looks like the head's own words. */
.roles__role {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  min-height: var(--velo-size-32);
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.roles__role-name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.roles__role svg {
  flex: none;
}

.roles__role:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

/* The module column stays while the roles scroll under it. */
.roles__matrix :deep([role='row'] > :first-child) {
  position: sticky;
  left: 0;
  z-index: 1;
  align-self: stretch;
  background: var(--velo-bg-card-solid);
}

/* The head row is tinted over the card: the same mix, opaque, not a tint twice. */
.roles__matrix :deep(.console-table__row--head > :first-child) {
  background:
    linear-gradient(var(--velo-bg-subtle), var(--velo-bg-subtle)), var(--velo-bg-card-solid);
}
</style>
