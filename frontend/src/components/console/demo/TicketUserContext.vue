<!--
  VELO Frontend -- TicketUserContext (FE-271)

  What the support console knows about the person who wrote: role, practices,
  the next booking, payments (only with the payments option, and only for a
  role that may see money) and the number of appeals. Demo builds only
  (api/supportExtras.ts, BE-259).
-->

<template>
  <section class="user-context" data-testid="ticket-user-context">
    <ConsoleBadge tone="warning" class="user-context__badge" data-testid="context-demo-badge">
      {{ t('console.finance.demo.badge') }}
    </ConsoleBadge>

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
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import { DASH } from '@/components/console/people/peopleTable'
import type { UserRole } from '@/api/types'
import { adminFigures, adminSupportUserContextQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { consoleHasPayments } from '@/utils/console/options'
import { formatDate, formatMoney } from '@/utils/format'

const props = defineProps<{
  /** The person who opened the ticket. */
  userId: string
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
  useQuery(() => adminSupportUserContextQuery(props.userId)),
  (e) => toast.error(extractApiError(e, t('console.support.user.loadFailed'))),
)

function roleName(role: UserRole | null): string {
  if (role === null) return DASH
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
    ...(consoleHasPayments() && maySeeMoney(true)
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

.user-context__badge {
  align-self: flex-start;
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
