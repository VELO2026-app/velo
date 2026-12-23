<!--
  VELO Frontend -- MasterInvitesPanel (FE-369)

  The "invitations" tab of the console masters list: the issued invite links
  (GET /admin/masters/invites, BE-298) -- who issued, when, and what became of
  the link: open until a day, used, revoked or run out -- and "revoke" for an
  open one, for a role that manages Masters. The link itself is shown once, by
  "Invite a master": here only its last characters tell it apart.

  "Used" names who OPENED the link: that leads to the application form and does
  not say the person became a master.

  Background refetch keeps the table on screen; a failed one is told once.
-->

<template>
  <PeopleListCard
    :loading="loading"
    :failed="failed"
    :error-title="t('console.masters.invites.loadFailed')"
    data-testid="master-invites"
    @retry="query.refetch()"
  >
    <ConsoleTable :columns="columns" :rows="rows" :label="t('console.masters.tabs.invites')">
      <template #cell-link="{ row }">…{{ row.invite.link_tail }}</template>
      <template #cell-by="{ row }">{{ row.invite.issued_by_name ?? DASH }}</template>
      <template #cell-at="{ row }">{{ row.issued }}</template>
      <template #cell-status="{ row }">
        <span class="invites__status">
          <ConsoleBadge :tone="row.tone">{{ row.state }}</ConsoleBadge>
          <span v-if="row.detail" class="invites__detail">{{ row.detail }}</span>
        </span>
      </template>
      <template #cell-action="{ row }">
        <VButton v-if="row.open && canManage" size="sm" variant="outline" @click="ask(row.invite)">
          {{ t('console.masters.invites.revoke') }}
        </VButton>
      </template>
      <template #empty>{{ t('console.masters.invites.empty') }}</template>
    </ConsoleTable>
    <ConsolePager
      :page="page"
      :page-size="CONSOLE_PAGE_SIZE"
      :total="total"
      :shown="rows.length"
      @update:page="setPage"
    />
  </PeopleListCard>

  <VConfirmDialog
    :open="asked !== null"
    :message="t('console.masters.invites.confirm', { tail: asked?.link_tail ?? '' })"
    :confirm-label="t('console.masters.invites.revoke')"
    danger
    :loading="revoking"
    @confirm="revoke"
    @cancel="asked = null"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VConfirmDialog } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { formatDay } from '@/components/console/finance/financeFormat'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import { DASH } from '@/components/console/people/peopleTable'
import { revokeMasterInvite } from '@/api/admin'
import { ApiResponseError } from '@/api/client'
import type { AdminMasterInvite } from '@/api/types'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { lastPageOf } from '@/composables/console/useRouteListState'
import { useClampedPage } from '@/composables/console/useUrlPage'
import {
  ADMIN_INVALIDATES,
  adminMasterInvitesQuery,
  CONSOLE_PAGE_SIZE,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { invalidateKeys } from '@/composables/queries/invalidation'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import type { ConsoleTone } from '@/utils/console/tone'

const toast = useToast()
const queryCache = useQueryCache()
const zone = useViewerTimezone()
const { manages } = useConsoleAccess()
const canManage = computed(() => manages('masters'))

const { page, setPage, clampTo } = useClampedPage()
const query = useQuery(() => adminMasterInvitesQuery(page.value))
const { loading, failed } = screenQueryState(query)
const total = computed(() => query.data.value?.total ?? 0)
clampTo(() => lastPageOf(query.data.value?.total, CONSOLE_PAGE_SIZE))
onFailedRequest(query, (e) => {
  if (query.data.value !== undefined)
    toast.error(extractApiError(e, t('console.masters.invites.loadFailed')))
})

const date = (iso: string): string => formatDay(iso, zone.value)

/** What became of a link: its word, the colour and the line under it. */
function stateOf(invite: AdminMasterInvite): { state: string; tone: ConsoleTone; detail: string } {
  switch (invite.status) {
    case 'used':
      return {
        state: t('console.masters.invites.used'),
        tone: 'success',
        // The name is gone with the account.
        detail: [invite.used_by_name, invite.used_at && date(invite.used_at)]
          .filter(Boolean)
          .join(' · '),
      }
    case 'revoked':
      return {
        state: t('console.masters.invites.revokedState'),
        tone: 'muted',
        detail: invite.revoked_at ? date(invite.revoked_at) : '',
      }
    case 'expired':
      return {
        state: t('console.masters.invites.expired'),
        tone: 'muted',
        detail: date(invite.expires_at),
      }
    case 'active':
      return {
        state: t('console.masters.invites.open'),
        tone: 'info',
        detail: t('console.masters.invites.until', { date: date(invite.expires_at) }),
      }
  }
}

const rows = computed(() =>
  (query.data.value?.items ?? []).map((invite) => ({
    id: invite.id,
    invite,
    issued: date(invite.issued_at),
    open: invite.status === 'active',
    ...stateOf(invite),
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'link', label: t('console.masters.invites.link'), width: 90 },
  { key: 'by', label: t('console.masters.invites.by') },
  { key: 'at', label: t('console.masters.invites.at'), width: 110, secondary: true },
  { key: 'status', label: t('console.masters.columns.status'), width: 240 },
  { key: 'action', label: '', width: 120, align: 'end' },
])

// -- Revoke, after a confirm --
const asked = ref<AdminMasterInvite | null>(null)
const revoking = ref(false)
const mutation = useAdminMutation('revokeInvite', (id: string) => revokeMasterInvite(id))

function ask(invite: AdminMasterInvite): void {
  asked.value = invite
}

async function revoke(): Promise<void> {
  const invite = asked.value
  if (!invite || revoking.value) return
  revoking.value = true
  try {
    await mutation.mutateAsync(invite.id)
    asked.value = null
    toast.success(t('console.masters.invites.done'))
  } catch (e) {
    toast.error(extractApiError(e, t('console.masters.invites.failed')))
    // Used, revoked or run out meanwhile: the question is over, the list is read again.
    if (e instanceof ApiResponseError && e.status === 409) {
      asked.value = null
      void invalidateKeys(queryCache, ADMIN_INVALIDATES.revokeInvite)
    }
  } finally {
    revoking.value = false
  }
}
</script>

<style scoped>
.invites__status {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  min-width: 0;
  padding: var(--space-2) 0;
}

.invites__detail {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}
</style>
