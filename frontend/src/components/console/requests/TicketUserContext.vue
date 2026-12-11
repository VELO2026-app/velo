<!--
  VELO Frontend -- TicketUserContext (FE-271, from the API since FE-391)

  What the support console knows about the person who wrote: role, practices
  attended, the next booking, payments (only with the payments option, and only
  for a role that may see money) and the number of appeals. All of it is the
  `opener_context` of the ticket's own read (GET /support/tickets/{id}).
-->

<template>
  <section class="user-context" data-testid="ticket-user-context">
    <div v-if="loading" class="user-context__center"><VLoader size="sm" /></div>

    <div v-else-if="error" class="user-context__failed" data-testid="context-failed">
      <p class="user-context__error">{{ t('console.support.user.loadFailed') }}</p>
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </div>

    <dl v-else-if="context" class="user-context__facts">
      <div v-for="fact in facts" :key="fact.key" class="user-context__fact">
        <dt>{{ fact.label }}</dt>
        <dd :data-testid="`context-${fact.key}`">{{ fact.value }}</dd>
      </div>
    </dl>
  </section>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VLoader } from '@/components/ui'
import type { UserRole } from '@/api/types'
import { adminFigures, adminSupportOpenerContextQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { consoleHasPayments } from '@/utils/console/options'
import { formatDate, formatMoney } from '@/utils/format'

const props = defineProps<{
  /** The ticket whose opener the panel is about (its comms thread id). */
  ticketId: string
}>()

const toast = useToast()
const viewerTz = useViewerTimezone()
const { maySeeMoney } = useConsoleAccess()

const {
  data: context,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() => adminSupportOpenerContextQuery(props.ticketId)),
  (e) => toast.error(extractApiError(e, t('console.support.user.loadFailed'))),
)

function roleName(role: UserRole): string {
  if (role === 'admin') return t('adminScreens.adminUsers.roleAdmin')
  return role === 'master'
    ? t('adminScreens.adminUsers.roleMaster')
    : t('adminScreens.adminUsers.roleUser')
}

const facts = computed(() => {
  const person = context.value
  if (!person) return []
  const rows = [
    { key: 'role', value: roleName(person.role) },
    { key: 'practices', value: String(person.practices_count) },
    {
      key: 'next',
      value: person.next_practice_at
        ? formatDate(person.next_practice_at, viewerTz.value)
        : t('console.support.user.noNext'),
    },
    ...(consoleHasPayments() && maySeeMoney()
      ? [{ key: 'paid', value: formatMoney(person.paid_cents, person.currency, undefined, true) }]
      : []),
    { key: 'tickets', value: String(person.tickets_count) },
  ]
  return rows.map((row) => ({ ...row, label: t(`console.support.user.${row.key}`) }))
})
</script>

<style scoped>
.user-context {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.user-context__center {
  display: flex;
  justify-content: center;
  padding: var(--space-3) 0;
}

.user-context__failed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
}

.user-context__error {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.user-context__facts {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.user-context__fact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 42px;
  border-bottom: 1px solid var(--velo-border-light);
  font-size: var(--velo-fs-14);
}

.user-context__fact dt {
  flex-shrink: 0;
  color: var(--velo-text-secondary);
}

.user-context__fact dd {
  margin: 0;
  min-width: 0;
  text-align: right;
  color: var(--velo-text-primary);
}
</style>
