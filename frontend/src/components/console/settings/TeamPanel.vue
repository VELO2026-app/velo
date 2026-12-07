<!--
  VELO Frontend -- TeamPanel (FE-270)

  The "team" tab of the settings: who is in the admin and in which role. A
  member's role changes at once and lands in the journal. The owner keeps the
  owner's role and nobody is given it here, so the instance cannot lose its
  owner. Adding or removing a member has no contract yet (BE-252 asks only
  for roles), so neither is here.
-->

<template>
  <PeopleListCard
    :loading="loading"
    :failed="failed"
    :error-title="t('console.settings.team.loadFailed')"
    @retry="retry"
  >
    <ConsoleTable :columns="columns" :rows="rows" :label="t('console.settings.team.table')">
      <template #cell-member="{ row }">
        <PersonCell
          :name="row.member.name"
          :url="row.member.avatar_url"
          :sub="row.member.username ? `@${row.member.username}` : undefined"
        />
      </template>
      <template #cell-role="{ row }">
        <div v-if="canManage && !row.role?.is_owner" class="team__role">
          <VSelect
            flush
            outlined
            :aria-label="t('console.settings.team.roleOf', { name: row.member.name })"
            :model-value="
              saving?.userId === row.member.user_id ? saving.roleId : row.member.role_id
            "
            :options="assignable"
            :disabled="saving !== null"
            @update:model-value="(roleId) => setRole(row.member.user_id, roleId)"
          />
        </div>
        <ConsoleBadge v-else :tone="row.role?.is_owner ? 'info' : 'muted'">{{
          row.role?.name
        }}</ConsoleBadge>
      </template>
      <template #empty>{{ t('console.settings.team.empty') }}</template>
    </ConsoleTable>
  </PeopleListCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useQuery } from '@pinia/colada'
import { VSelect } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import { setAdminMemberRole } from '@/api/adminAccess'
import {
  adminRolesQuery,
  adminTeamQuery,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

defineProps<{
  /** The viewer may give roles (settings: manage). */
  canManage: boolean
}>()

const toast = useToast()

const team = useQuery(adminTeamQuery)
const roles = useQuery(adminRolesQuery)
const teamState = screenQueryState(team)
const rolesState = screenQueryState(roles)
// A table needs both: without the roles a row cannot name its role.
const loading = computed(() => teamState.loading.value || rolesState.loading.value)
const failed = computed(() => teamState.failed.value || rolesState.failed.value)
function retry(): void {
  void team.refetch()
  void roles.refetch()
}
const tell = (error: unknown): void => {
  toast.error(extractApiError(error, t('console.settings.team.loadFailed')))
}
onFailedRequest(team, (error) => {
  if (team.data.value !== undefined) tell(error)
})

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'member', label: t('console.settings.team.member') },
  { key: 'role', label: t('console.settings.team.role'), width: 240 },
])
const rows = computed(() =>
  (team.data.value ?? []).map((member) => ({
    id: member.user_id,
    member,
    role: roles.data.value?.find((r) => r.id === member.role_id),
  })),
)
/** The roles a member may be given: any but the owner's. */
const assignable = computed(() =>
  (roles.data.value ?? []).filter((r) => !r.is_owner).map((r) => ({ value: r.id, label: r.name })),
)

/** The member whose role is being saved, and the role chosen (the select shows it meanwhile). */
const saving = ref<{ userId: string; roleId: string } | null>(null)
const mutation = useAdminMutation('setMemberRole', (v: { userId: string; roleId: string }) =>
  setAdminMemberRole(v.userId, v.roleId),
)

async function setRole(userId: string, roleId: string): Promise<void> {
  saving.value = { userId, roleId }
  try {
    await mutation.mutateAsync({ userId, roleId })
    toast.success(t('console.settings.team.saved'))
  } catch (e) {
    toast.error(extractApiError(e, t('console.settings.team.saveFailed')))
  } finally {
    saving.value = null
  }
}
</script>

<style scoped>
.team__role {
  width: 100%;
}

.team__role > * {
  width: 100%;
}
</style>
