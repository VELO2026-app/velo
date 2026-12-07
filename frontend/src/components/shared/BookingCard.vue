<!--
  VELO Frontend -- BookingCard Component (screen 17, My reservations)

  Thin wrapper around the shared PracticeListCard. Renders a booking with
  its date in the meta-left slot and a status badge in the badge slot.

  The parent (MyBookingsView) decides which badge to show via the `badge` prop
  (live / tomorrow / done / cancelled / no_show). This card just renders.

  Layout / spacing live in PracticeListCard.vue (DS).

  Usage:
    <BookingCard :booking="b" :badge="badgeFor(b)" @click="openDetail(b)" />
-->

<template>
  <PracticeListCard
    :practice="booking.practice"
    :when="formattedDate"
    :duration="durationText"
    :clickable="clickable"
    @click="$emit('click')"
  >
    <template #badge>
      <VBadge
        v-if="badge"
        :variant="vbadgeVariant"
        :class="{ 'booking-card__badge--missed': badge.variant === 'no_show' }"
      >
        <span v-if="badge.variant === 'live'" class="booking-card__live-dot" />
        <component :is="badgeIcon" v-else-if="badgeIcon" :size="12" />
        {{ badge.label }}
      </VBadge>
    </template>
  </PracticeListCard>
</template>

<script setup lang="ts">
import { computed, type Component } from 'vue'
import { formatCardDateTime, formatDuration } from '@/utils/format'
import { IconCheck, IconClock, IconClose } from '@/components/icons'
import { VBadge } from '@/components/ui'
import PracticeListCard from '@/components/shared/PracticeListCard.vue'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import type { BookingWithPracticeResponse } from '@/api/types'

/** Badge descriptor passed by the parent (null = no badge). */
import type { BookingBadge } from './bookingBadge'

const props = withDefaults(
  defineProps<{
    booking: BookingWithPracticeResponse
    badge?: BookingBadge | null
    clickable?: boolean
  }>(),
  {
    badge: null,
    clickable: true,
  },
)

defineEmits<{
  click: []
}>()

// One table per mapping: the Record type makes a new badge variant fail here.
const BADGE_ICON: Record<BookingBadge['variant'], Component | null> = {
  tomorrow: IconClock,
  done: IconCheck,
  cancelled: IconClose,
  no_show: null, // i18n:user.screens.myBookings.status.noShow
  live: null,
}
const badgeIcon = computed(() => (props.badge ? BADGE_ICON[props.badge.variant] : null))

// Map the booking status to a DS VBadge variant (no hand-rolled badge styling).
// live / done -> success (teal), tomorrow -> warning (peach), cancelled ->
// error, no_show -> muted. teal aligns to the DS canon (teal-600).
type BadgeTone = 'success' | 'warning' | 'error' | 'muted'
const BADGE_TONE: Record<BookingBadge['variant'], BadgeTone> = {
  live: 'success',
  done: 'success',
  tomorrow: 'warning',
  cancelled: 'error',
  no_show: 'muted', // i18n:user.screens.myBookings.status.noShow — low-key blue-grey, no drama
}
const vbadgeVariant = computed<BadgeTone>(() =>
  props.badge ? BADGE_TONE[props.badge.variant] : 'success',
)

// F5: render the date in the viewer's own profile timezone (the profile decides).
const viewerTz = useViewerTimezone()

// [FE-300] The date line is the design's `DD.MM • HH:MM`; the duration cell keeps only the duration.
const formattedDate = computed(() =>
  formatCardDateTime(props.booking.practice.scheduled_at, viewerTz.value),
)

const durationText = computed(() => formatDuration(props.booking.practice.duration_minutes))
</script>

<style scoped>
/* [FE-300] The "missed" badge of the design (VBadge Tone=muted, i18n:user.screens.myBookings.status.noShow): 27 high with no
   vertical padding, 6px at the sides. Only this state: DSGN-44 keeps these parameters for it
   alone. The selector doubles the class to beat the kit's own padding whatever the CSS order. */
.booking-card__badge--missed.v-badge {
  min-height: 27px;
  padding-block: 0;
  padding-inline: var(--velo-gap-6);
}

/* Only the "live" pulse dot is bespoke — the badge shell itself is the DS VBadge
   (success/warning/error). The dot lives inside the badge slot. */
.booking-card__live-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-full);
  background: var(--velo-teal-600);
  flex-shrink: 0;
}
</style>
