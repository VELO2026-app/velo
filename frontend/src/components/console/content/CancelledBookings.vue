<!--
  VELO Frontend -- CancelledBookings (FE-271, BE-257)

  The cancelled bookings of a practice, under its roster and its Zoom
  attendance: who, the booking's status and when it was cancelled. The screen
  owns the request.

  Only a demo build mounts it (api/practiceCancellations.ts), and the card
  says the data is invented.
-->

<template>
  <!-- data-demo: the build matrix looks for this string (scripts/build-matrix.mjs). -->
  <ConsoleCard
    :title="t('console.practices.detail.cancelled.title')"
    flush
    data-demo="demo-booking-cancelled"
    data-testid="practice-cancelled"
  >
    <template #header-right>
      <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
    </template>

    <ConsoleLoading v-if="loading" data-testid="cancelled-loading" />
    <VEmptyState
      v-else-if="error"
      icon="warning"
      :title="t('console.practices.detail.cancelled.loadFailed')"
      :description="error"
    >
      <VButton size="sm" variant="outline" @click="emit('retry')">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <ConsoleTable
      v-else
      :columns="columns"
      :rows="rows"
      row-key="booking_id"
      :label="t('console.practices.detail.cancelled.label')"
    >
      <template #cell-name="{ row }">
        <PersonCell :name="row.name" :url="row.avatar_url" />
      </template>
      <template #cell-status="{ row }">
        <BookingStatusBadge :status="row.status" />
      </template>
      <template #cell-cancelled_at="{ row }">
        {{ formatWhen(row.cancelled_at, timezone) }}
      </template>
      <template #empty>{{ t('console.practices.detail.cancelled.empty') }}</template>
    </ConsoleTable>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import BookingStatusBadge from '@/components/console/content/BookingStatusBadge.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import type { CancelledBooking } from '@/api/practiceCancellations'
import { formatWhen } from '@/utils/console/date'

const props = defineProps<{
  /** The cancelled bookings, or null while there is no answer. */
  cancelled: CancelledBooking[] | null
  loading: boolean
  /** Why they could not be read; null -- it did not fail. */
  error: string | null
  /** The practice's time zone, for the time of a cancellation. */
  timezone: string
}>()

const emit = defineEmits<{ retry: [] }>()

// Spread: ConsoleTable rows are plain records, the API items are interfaces.
const rows = computed(() => (props.cancelled ?? []).map((booking) => ({ ...booking })))

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'name', label: t('console.practices.detail.cancelled.columns.name') },
  { key: 'status', label: t('console.practices.detail.cancelled.columns.status'), width: 150 },
  {
    key: 'cancelled_at',
    label: t('console.practices.detail.cancelled.columns.when'),
    width: 180,
  },
])
</script>
