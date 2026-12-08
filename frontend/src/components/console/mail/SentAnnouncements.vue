<!--
  VELO Frontend -- SentAnnouncements (FE-271, BE-256)

  The "sent" card of the mail module: one row per announcement with its title,
  its channels and who sent it, whom it was for, how many got it and when;
  paged, the latest first.

  A failed refetch over rows on screen (a return to the app, a send from the
  form) keeps them and is told once. The data is invented and the card says so
  (api/adminAnnouncements.ts). Only a demo build mounts it.
-->

<template>
  <!-- data-demo: the build matrix looks for this string (scripts/build-matrix.mjs). -->
  <ConsoleCard
    :title="t('console.mail.history.title')"
    flush
    data-testid="announcement-history"
    data-demo="demo-announcement:history"
  >
    <template #header-right>
      <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
    </template>

    <ConsoleLoading v-if="loading" data-testid="history-loading" />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('console.mail.history.loadFailed')"
      :description="errorText"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <template v-else>
      <ConsoleTable :columns="columns" :rows="rows" :label="t('console.mail.history.tableLabel')">
        <template #cell-title="{ row }">
          <span class="sent__stack">
            <span class="sent__title">{{ row.title }}</span>
            <span class="sent__audience">{{ row.audience }}</span>
            <span class="sent__sub">{{ row.sub }}</span>
          </span>
        </template>
        <template #empty>{{ t('console.mail.history.none') }}</template>
      </ConsoleTable>
      <ConsolePager
        v-if="total > 0"
        :page="page"
        :page-size="ADMIN_SENT_PAGE_SIZE"
        :total="total"
        :shown="rows.length"
        @update:page="page = $event"
      />
    </template>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useQuery } from '@pinia/colada'
import { t } from '@/locales'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { formatStamp } from '@/components/console/finance/financeFormat'
import { capitalize } from '@/components/console/finance/reportFormat'
import type { SentAnnouncement } from '@/api/adminAnnouncements'
import {
  ADMIN_SENT_PAGE_SIZE,
  adminSentAnnouncementsQuery,
  onFailedRequest,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { formatCount } from '@/utils/format'

const toast = useToast()
const zone = useViewerTimezone()

const page = ref(1)
const query = useQuery(() => adminSentAnnouncementsQuery(page.value))
const { loading, failed } = screenQueryState(query)
const errorText = computed(() =>
  extractApiError(query.error.value, t('console.mail.history.loadFailed')),
)
onFailedRequest(
  query,
  (e) => {
    if (query.data.value !== undefined)
      toast.error(extractApiError(e, t('console.mail.history.loadFailed')))
  },
  () => String(page.value),
)

function retry(): void {
  void query.refetch()
}

const total = computed(() => query.data.value?.total ?? 0)
// A page past the end (a history that shrank) goes to the last one.
watch(
  () => query.data.value,
  (data) => {
    if (data === undefined) return
    const last = Math.max(1, Math.ceil(data.total / ADMIN_SENT_PAGE_SIZE))
    if (page.value > last) page.value = last
  },
)

/** Whom it was for, as the audience picker words it. */
function audienceOf(item: SentAnnouncement): string {
  if (item.audience === 'all' || item.audience === 'masters') {
    return t(`console.mail.audience.${item.audience}`)
  }
  if (item.audience_name === null) return t(`console.mail.extras.audience.${item.audience}`)
  const name = { name: item.audience_name }
  return capitalize(
    item.audience === 'company'
      ? t('console.mail.extras.toCompany', name)
      : t('console.mail.extras.toDirection', name),
  )
}

const rows = computed(() =>
  (query.data.value?.items ?? []).map((item) => ({
    id: item.id,
    title: item.title,
    sub: [
      ...item.channels.map((channel) => t(`console.mail.extras.channels.${channel}`)),
      item.sent_by_name,
    ].join(' · '),
    audience: audienceOf(item),
    reach: formatCount(item.recipients),
    when: formatStamp(item.sent_at, zone.value),
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'title', label: t('console.mail.history.columns.announcement') },
  { key: 'reach', label: t('console.mail.history.columns.reach'), width: 80, align: 'end' },
  { key: 'when', label: t('console.mail.history.columns.when'), width: 100 },
])
</script>

<style scoped>
.sent__stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-hairline);
  min-width: 0;
  /* The lines are taller than the row's minimum: keep them off the rules. */
  padding-block: var(--space-2);
}

.sent__title {
  overflow-wrap: anywhere;
}

.sent__audience {
  font-size: var(--velo-fs-12);
}

.sent__sub {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
