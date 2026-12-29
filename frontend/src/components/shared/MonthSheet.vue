<!--
  VELO Frontend -- MonthSheet (FE-402, DSGN-64)

  The month view of a WeekStrip's calendar: a bottom sheet with a Monday-first
  month grid. A dot marks a day with practices; the day the screen shows is
  filled. A tap on a day picks it and closes the sheet; closing keeps the
  screen's day; the arrows only change the month on view. Days before
  `minDate` and the neighbouring months' days cannot be picked, and the back
  arrow stops at the month of `minDate` -- the strip never goes into the past.

  Dumb component, as WeekStrip is: the screen owns the open state, the month
  on view and the dots (they depend on its own data and filters).

  Usage:
    <MonthSheet
      v-model:month="month"
      :open="monthOpen"
      :selected-date="store.selectedDate"
      :min-date="todayKey"
      :marked-days="markedDays"
      :loading="marks.loading.value"
      :error="marksError"
      @retry="marks.refetch()"
      @select="store.showDay"
      @close="monthOpen = false"
    />
-->

<template>
  <VBottomSheet :open="open" @close="emit('close')">
    <div class="month-sheet">
      <div class="month-sheet__top">
        <h2 class="month-sheet__title">{{ t('ui.pickerChooseDate') }}</h2>
        <button
          type="button"
          class="month-sheet__round"
          :aria-label="t('ui.close')"
          @click="emit('close')"
        >
          <IconClose :size="16" />
        </button>
      </div>

      <div class="month-sheet__head">
        <button
          type="button"
          class="month-sheet__round month-sheet__prev"
          :aria-label="t('ui.prevMonth')"
          :disabled="month <= minDate.slice(0, 7)"
          @click="shift(-1)"
        >
          <IconChevronRight :size="20" />
        </button>
        <span class="month-sheet__month velo-type-heading" aria-live="polite">{{
          monthLabel
        }}</span>
        <button
          type="button"
          class="month-sheet__round month-sheet__next"
          :aria-label="t('ui.nextMonth')"
          @click="shift(1)"
        >
          <IconChevronRight :size="20" />
        </button>
      </div>

      <div class="month-sheet__grid">
        <span v-for="wd in WEEKDAYS" :key="wd" class="month-sheet__weekday velo-type-caption">{{
          wd
        }}</span>
        <button
          v-for="cell in cells"
          :key="cell.key"
          type="button"
          class="month-sheet__day"
          :class="{
            'month-sheet__day--selected': cell.selected,
            'month-sheet__day--marked': cell.marked,
          }"
          :data-day="cell.key"
          :disabled="cell.disabled"
          :aria-pressed="cell.selected"
          :aria-label="cell.label"
          @click="pick(cell.key)"
        >
          <span class="velo-type-body">{{ cell.day }}</span>
          <span class="month-sheet__dot" />
        </button>
      </div>

      <div class="month-sheet__foot velo-type-caption" aria-live="polite">
        <template v-if="error">
          <span>{{ error }}</span>
          <VButton size="sm" variant="outline" @click="emit('retry')">
            {{ t('common.retry') }}
          </VButton>
        </template>
        <VLoader v-else-if="loading" size="sm" />
        <template v-else>
          <span class="month-sheet__legend-dot" aria-hidden="true" />
          <span>{{ t('tabs.practices') }}</span>
        </template>
      </div>
    </div>
  </VBottomSheet>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { getLocale, t } from '@/locales'
import { VBottomSheet, VButton, VLoader } from '@/components/ui'
import { IconChevronRight, IconClose } from '@/components/icons'
import { monthGrid, shiftMonthParts } from '@/utils/calendarMath'
import { weekdayAbbrUpper } from '@/utils/displayHelpers'
import { formatLongDate } from '@/utils/format'

const props = defineProps<{
  open: boolean
  /** The month on view, 'YYYY-MM'. */
  month: string
  /** The day the screen shows, 'YYYY-MM-DD'. */
  selectedDate: string
  /** The first day that can be picked, 'YYYY-MM-DD'. */
  minDate: string
  /** Day keys that hold a practice. */
  markedDays: ReadonlySet<string>
  /** The dots are still on their way. */
  loading?: boolean
  /** The dots failed to load: what to say. The grid stays usable. */
  error?: string | null
}>()

const emit = defineEmits<{
  'update:month': [month: string]
  select: [dateKey: string]
  close: []
  retry: []
}>()

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7].map(weekdayAbbrUpper)

const year = computed(() => Number(props.month.slice(0, 4)))
const monthNumber = computed(() => Number(props.month.slice(5, 7)))

const monthLabel = computed(() => {
  // The probe is a UTC midnight: read it in UTC, or a device west of UTC names the month before.
  const name = new Intl.DateTimeFormat(getLocale(), { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year.value, monthNumber.value - 1, 1)),
  )
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${year.value}`
})

const cells = computed(() =>
  monthGrid(year.value, monthNumber.value).map((cell) => {
    const disabled = !cell.inMonth || cell.key < props.minDate
    // A neighbour's day and a past one are neither filled nor dotted.
    const marked = !disabled && props.markedDays.has(cell.key)
    const date = formatLongDate(cell.key)
    return {
      ...cell,
      disabled,
      marked,
      selected: cell.inMonth && cell.key === props.selectedDate,
      label: marked ? `${date}, ${t('tabs.practices')}` : date,
    }
  }),
)

function shift(delta: number): void {
  const next = shiftMonthParts(year.value, monthNumber.value, delta)
  emit('update:month', `${next.year}-${String(next.month).padStart(2, '0')}`)
}

function pick(dateKey: string): void {
  emit('select', dateKey)
  emit('close')
}
</script>

<style scoped>
.month-sheet {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.month-sheet__top,
.month-sheet__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.month-sheet__title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--velo-fs-20);
  font-weight: var(--velo-fw-heading);
  color: var(--velo-text-primary);
}

.month-sheet__month {
  color: var(--velo-text-primary);
}

.month-sheet__round {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  padding: 0;
  border: none;
  border-radius: var(--velo-radius-pill);
  background: var(--velo-bg-subtle);
  color: var(--velo-primary);
  cursor: pointer;
}

.month-sheet__round:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.month-sheet__prev svg {
  transform: rotate(180deg);
}

.month-sheet__grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: var(--velo-gap-3);
}

.month-sheet__weekday {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  color: var(--velo-text-secondary);
}

.month-sheet__day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  height: var(--velo-size-46);
  padding: 0;
  border: none;
  border-radius: var(--velo-radius-12);
  background: transparent;
  color: var(--velo-primary);
  cursor: pointer;
  transition: background-color var(--transition-fast);
}

/* Past days and the neighbouring months. Opacity, not a muted colour: a skin's
   muted text may read the same as the day numbers. */
.month-sheet__day:disabled {
  opacity: 0.3;
  cursor: default;
}

.month-sheet__day--selected {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
  font-weight: var(--velo-fw-heading);
}

.month-sheet__day--selected span {
  font-weight: inherit;
}

/* The dot keeps its place on every day, so the numbers stay in line. */
.month-sheet__dot {
  width: 5px;
  height: 5px;
  border-radius: var(--radius-full);
}

.month-sheet__day--marked .month-sheet__dot {
  background: currentColor;
}

/* As tall as its tallest usual content, so the sheet does not jump as the dots arrive. */
.month-sheet__foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  min-height: var(--velo-size-36);
  color: var(--velo-primary);
}

.month-sheet__legend-dot {
  width: 5px;
  height: 5px;
  border-radius: var(--radius-full);
  background: currentColor;
}
</style>
