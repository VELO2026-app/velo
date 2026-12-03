<!--
  VELO Frontend -- CalendarPracticeCard (DS, 2026-05)

  Thin wrapper around the shared PracticeListCard. Adds calendar-list-specific
  metadata (time + duration) and a paid/free badge derived from the practice.

  Layout / spacing live in PracticeListCard.vue (DS).

  Usage:
    <CalendarPracticeCard :practice="p" @click="goToDetail" />
-->

<template>
  <PracticeListCard
    :practice="practice"
    :when="time"
    :duration="duration"
    @click="$emit('click', practice.id)"
  >
    <template #badge>
      <VBadge :variant="badge.variant">
        <IconCheck v-if="badge.paid" :size="12" />
        {{ badge.label }}
      </VBadge>
    </template>
    <!-- No school-audience marker here: school practices are listed like any
         other practice (owner 2026-10-02 retired the FE-24 "For school"
         badge); the master zone keeps its audience_unavailable warning
         instead. -->
  </PracticeListCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { isOptionEnabled } from '@/platform/instance'
import { formatCardDateTime, formatTime, formatDuration, formatMoney } from '@/utils/format'
import { IconCheck } from '@/components/icons'
import { VBadge } from '@/components/ui'
import PracticeListCard from '@/components/shared/PracticeListCard.vue'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import type { PracticeResponse } from '@/api/types'

const props = withDefaults(
  defineProps<{
    practice: PracticeResponse
    /** Show date+time instead of time only. The calendar groups by day, so
     *  the date is not needed there (default). On the master's page
     *  practices span different days — show the date there (showDate). */
    showDate?: boolean
  }>(),
  { showDate: false },
)

defineEmits<{
  click: [id: string]
}>()

// F5: render the time in the viewer's own profile timezone (the profile decides).
const viewerTz = useViewerTimezone()

// The `when` cell: `DD.MM • HH:MM` (showDate, the master's page -- practices
// span different days) or the time only (the calendar -- already grouped by day).
const time = computed(() =>
  props.showDate
    ? formatCardDateTime(props.practice.scheduled_at, viewerTz.value)
    : formatTime(props.practice.scheduled_at, viewerTz.value),
)

// The duration meta cell: the duration alone (FE-300: the time of day moved into
// the `when` cell with the date).
const duration = computed(() => formatDuration(props.practice.duration_minutes))

// Badge: paid (VBadge success/teal) > free / price (VBadge blue). Rendered via
// the DS VBadge component — no hand-rolled badge styling (DS source of truth).
interface Badge {
  label: string
  variant: 'success' | 'blue'
  paid: boolean
}

const badge = computed<Badge>(() => {
  if (props.practice.is_paid) {
    return { label: t('calendarCard.paid'), variant: 'success', paid: true }
  }
  if (props.practice.is_free) {
    return { label: t('common.free'), variant: 'blue', paid: false }
  }
  if (!isOptionEnabled('payments')) {
    // PM-22 p.2: payments are off -- a paid practice shows no price.
    return {
      label: t('user.screens.practiceDetail.state.bookingUnavailable'),
      variant: 'blue',
      paid: false,
    }
  }
  return {
    label: formatMoney(props.practice.price_cents, props.practice.currency),
    variant: 'blue',
    paid: false,
  }
})
</script>
