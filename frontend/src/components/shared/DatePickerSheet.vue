<!--
  VELO Frontend -- DatePickerSheet (Phase-3 master DS)

  Bottom-sheet date picker for the practice form (operator SVG 2026-06-11,
  title i18n:shared.datePicker.title). Two modes in one sheet (Q2=A):
    - calendar: Mon-first month grid; selected day = filled primary circle;
      adjacent-month days dimmed; ‹ › month nav; tap the "Month Year"
      header →
    - wheel: month + year VWheel columns; pick → back to the grid.

  v-model is an ISO date string 'YYYY-MM-DD' (what the form stores). `min`
  (optional 'YYYY-MM-DD') disables earlier days; `max` (optional, same format)
  disables later ones -- FE-70 passes max=today because an external activity
  cannot have happened in the future. Emits update:modelValue + close on save.

  The sheet holds only a real date inside those bounds (FE-461): a day the month
  does not have becomes its last one, a date past a bound becomes the bound --
  on open, on a month arrow, on the way back from the wheels and on save. The
  arrows and the wheels do not reach a month outside the bounds.

  Save and the way back to the calendar take what the wheels show at the press,
  a scroll that has not settled included. A swipe inside the wheel mode never
  drags the sheet (FE-460); one on the calendar still does.
-->

<template>
  <VBottomSheet
    :open="open"
    :title="title ?? t('shared.datePicker.title')"
    :save-label="t('ui.save')"
    @save="save"
    @close="$emit('close')"
  >
    <!-- Calendar mode -->
    <div v-if="mode === 'calendar'" class="dps">
      <div class="dps__head">
        <button type="button" class="dps__month" @click="mode = 'wheel'">
          {{ MONTHS[viewMonth] }} {{ viewYear }}
          <svg class="dps__chev dps__chev--sm" viewBox="0 0 9 14"><path d="M2 2L7 7L2 12" /></svg>
        </button>
        <div class="dps__nav">
          <button
            type="button"
            class="dps__navbtn"
            :aria-label="t('ui.prevMonth')"
            :disabled="prevMonthDisabled"
            @click="shiftMonth(-1)"
          >
            <svg class="dps__chev" viewBox="0 0 14 22"><path d="M11 2L3 11L11 20" /></svg>
          </button>
          <button
            type="button"
            class="dps__navbtn"
            :aria-label="t('ui.nextMonth')"
            :disabled="nextMonthDisabled"
            @click="shiftMonth(1)"
          >
            <svg class="dps__chev" viewBox="0 0 14 22"><path d="M3 2L11 11L3 20" /></svg>
          </button>
        </div>
      </div>

      <div class="dps__grid">
        <span v-for="wd in WEEKDAYS" :key="wd" class="dps__wd">{{ wd }}</span>
        <button
          v-for="(cell, i) in cells"
          :key="i"
          type="button"
          class="dps__day"
          :class="{
            'dps__day--dim': !cell.current,
            'dps__day--sel': cell.selected,
            'dps__day--disabled': cell.disabled,
          }"
          :disabled="!cell.current || cell.disabled"
          @click="selectDay(cell.day)"
        >
          {{ cell.day }}
        </button>
      </div>
    </div>

    <!-- Month/year wheel mode -->
    <div v-else class="dps__wheels" data-velo-own-drag>
      <button type="button" class="dps__month dps__month--open" @click="showCalendar">
        {{ MONTHS[viewMonth] }} {{ viewYear }}
        <svg class="dps__chev dps__chev--sm" viewBox="0 0 14 9"><path d="M2 2L7 7L12 2" /></svg>
      </button>
      <div class="dps__wheelrow">
        <VWheel
          ref="monthWheel"
          :model-value="String(viewMonth)"
          :options="monthOptions"
          @update:model-value="viewMonth = Number($event)"
        />
        <VWheel
          ref="yearWheel"
          :model-value="String(viewYear)"
          :options="yearOptions"
          @update:model-value="onYearPicked"
        />
      </div>
    </div>
  </VBottomSheet>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { getLocale, t } from '@/locales'
import { daysInMonth, firstWeekdayMonFirst, shiftMonthParts } from '@/utils/calendarMath'
import { weekdayAbbrUpper } from '@/utils/displayHelpers'
import { todayLocalISO } from '@/utils/format'
import { VBottomSheet, VWheel } from '@/components/ui'

// tz-i18n 2.2b: title fallback via shared.datePicker.title; save/nav labels
// and calendar names from catalogs.

const props = withDefaults(
  defineProps<{
    open: boolean
    modelValue?: string
    /** Optional ISO 'YYYY-MM-DD' lower bound; earlier days are disabled. */
    min?: string
    /** Optional ISO 'YYYY-MM-DD' upper bound; later days are disabled.
     *  FE-70: the external-activity form passes max=today (nothing that has
     *  not happened yet can be recorded). */
    max?: string
    /** Sheet title (default i18n:shared.datePicker.title). */
    title?: string | undefined
  }>(),
  { modelValue: '', min: '', max: '' },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  close: []
}>()

// tz-i18n 2.2b: month names via Intl (nominative, capitalized), weekday
// abbreviations via the shared display.weekdayAbbr keys.
const MONTHS = Array.from({ length: 12 }, (_, m) => {
  const name = new Intl.DateTimeFormat(getLocale(), { month: 'long' }).format(
    new Date(Date.UTC(2026, m, 1)),
  )
  return name.charAt(0).toUpperCase() + name.slice(1)
})
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7].map(weekdayAbbrUpper)

const mode = ref<'calendar' | 'wheel'>('calendar')

// Viewed month + the selected day (defaults to today / modelValue on open).
const viewYear = ref(0)
const viewMonth = ref(0)
const selDay = ref<number | null>(null)

// Mounted in wheel mode only.
const monthWheel = ref<InstanceType<typeof VWheel> | null>(null)
const yearWheel = ref<InstanceType<typeof VWheel> | null>(null)

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 'YYYY-MM' of the viewed month, comparable with a bound's prefix. */
const viewYm = computed((): string => `${viewYear.value}-${pad2(viewMonth.value + 1)}`)

/** Make the view, and the chosen day with it, a real date inside [min, max]. */
function pullIntoRange(): void {
  const last = daysInMonth(viewYear.value, viewMonth.value + 1)
  let ymd = `${viewYm.value}-${pad2(Math.min(selDay.value ?? 1, last))}`
  if (props.min && ymd < props.min) ymd = props.min
  if (props.max && ymd > props.max) ymd = props.max
  viewYear.value = Number(ymd.slice(0, 4))
  viewMonth.value = Number(ymd.slice(5, 7)) - 1
  if (selDay.value !== null) selDay.value = Number(ymd.slice(8, 10))
}

function initFromModel(): void {
  // Read as parts, not through Date, which rolls a 31st of February over into March.
  const base = props.modelValue || props.min || todayLocalISO()
  viewYear.value = Number(base.slice(0, 4))
  viewMonth.value = Number(base.slice(5, 7)) - 1
  selDay.value = props.modelValue ? Number(base.slice(8, 10)) : null
  pullIntoRange()
  mode.value = 'calendar'
}

// Re-init each time the sheet opens.
watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) initFromModel()
  },
  { immediate: true },
)

/** The months (0..11) of the viewed year that lie inside the bounds. */
const monthRange = computed(() => {
  const bound = (ymd: string, open: number): number =>
    Number(ymd.slice(0, 4)) === viewYear.value ? Number(ymd.slice(5, 7)) - 1 : open
  return { first: bound(props.min, 0), last: bound(props.max, 11) }
})

// No past months (operator 2026-06-17); `max` mirrors it at the upper edge (FE-70).
const monthOptions = computed(() =>
  MONTHS.map((label, i) => ({ value: String(i), label })).filter(
    (_, i) => i >= monthRange.value.first && i <= monthRange.value.last,
  ),
)

const yearOptions = computed(() => {
  const now = new Date().getFullYear()
  const start = props.min ? Number(props.min.slice(0, 4)) : Math.min(now, viewYear.value || now)
  // `max` caps the wheel's upper edge too (FE-70): a diary of what HAPPENED
  // cannot reach for a year beyond the bound. Without `max` the previous
  // now+5 horizon is byte-identical.
  const maxY = props.max ? Number(props.max.slice(0, 4)) : null
  const end = maxY !== null ? Math.min(now + 5, maxY) : now + 5
  const years: { value: string; label: string }[] = []
  for (let y = start; y <= end; y++) years.push({ value: String(y), label: String(y) })
  return years
})

// The month arrows stop at the bounds: past one every cell would be disabled.
const prevMonthDisabled = computed(() => !!props.min && viewYm.value <= props.min.slice(0, 7))
const nextMonthDisabled = computed(() => !!props.max && viewYm.value >= props.max.slice(0, 7))

interface Cell {
  day: number
  current: boolean
  selected: boolean
  disabled: boolean
}

const cells = computed((): Cell[] => {
  const leading = firstWeekdayMonFirst(viewYear.value, viewMonth.value + 1)
  const dim = daysInMonth(viewYear.value, viewMonth.value + 1)
  const prevDays = daysInMonth(
    viewMonth.value === 0 ? viewYear.value - 1 : viewYear.value,
    viewMonth.value === 0 ? 12 : viewMonth.value,
  )
  const total = Math.ceil((leading + dim) / 7) * 7
  const out: Cell[] = []
  for (let i = 0; i < total; i++) {
    const dayNum = i - leading + 1
    if (i < leading) {
      out.push({ day: prevDays - leading + 1 + i, current: false, selected: false, disabled: true })
    } else if (dayNum <= dim) {
      const ymd = `${viewYm.value}-${pad2(dayNum)}`
      out.push({
        day: dayNum,
        current: true,
        selected: selDay.value === dayNum,
        disabled: (!!props.min && ymd < props.min) || (!!props.max && ymd > props.max),
      })
    } else {
      out.push({ day: dayNum - dim, current: false, selected: false, disabled: true })
    }
  }
  return out
})

function shiftMonth(delta: number): void {
  const shifted = shiftMonthParts(viewYear.value, viewMonth.value + 1, delta)
  viewYear.value = shifted.year
  viewMonth.value = shifted.month - 1
  // Keep the selected day only if it still belongs to the new month view.
  if (selDay.value !== null && selDay.value > daysInMonth(viewYear.value, viewMonth.value + 1)) {
    selDay.value = null
  }
  pullIntoRange()
}

function selectDay(day: number): void {
  selDay.value = day
}

/** The month list follows the year: hold the month its wheel now shows. */
function onYearPicked(value: string): void {
  viewYear.value = Number(value)
  const { first, last } = monthRange.value
  viewMonth.value = Math.min(Math.max(viewMonth.value, first), last)
}

/** A wheel reports its value once the scroll settles: take what is still on its way (FE-460). */
function flushWheels(): void {
  monthWheel.value?.flush()
  yearWheel.value?.flush()
}

function showCalendar(): void {
  // Before the wheels unmount: a value they report afterwards is dropped.
  flushWheels()
  pullIntoRange()
  mode.value = 'calendar'
}

function save(): void {
  flushWheels()
  pullIntoRange()
  if (selDay.value === null) return
  emit('update:modelValue', `${viewYm.value}-${pad2(selDay.value)}`)
  emit('close')
}
</script>

<style scoped>
.dps {
  display: flex;
  flex-direction: column;
}

.dps__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--space-3);
}

.dps__month {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  color: var(--velo-primary);
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
}

.dps__month--open {
  margin-bottom: var(--space-4);
}

.dps__nav {
  display: inline-flex;
  align-items: center;
  gap: var(--space-5);
}

.dps__navbtn {
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  display: flex;
}

.dps__navbtn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.dps__chev {
  width: 14px;
  height: 22px;
  fill: none;
  stroke: var(--velo-primary);
  stroke-width: 3;
  stroke-linecap: round;
}

.dps__chev--sm {
  width: 9px;
  height: 14px;
  stroke-width: 2;
}

.dps__grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  row-gap: var(--velo-gap-6);
  justify-items: center;
}

.dps__wd {
  height: 30px;
  display: flex;
  align-items: center;
  font-size: var(--velo-fs-14);
  color: var(--velo-primary);
  opacity: 0.7;
}

.dps__day {
  width: 37px;
  height: 37px;
  border-radius: var(--radius-full);
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-primary);
  background: none;
  border: 1px solid var(--velo-primary);
  cursor: pointer;
  transition: background-color var(--transition-fast);
}

.dps__day--dim {
  border-color: transparent;
  opacity: 0.35;
  cursor: default;
}

.dps__day--disabled {
  border-color: transparent;
  opacity: 0.3;
  cursor: not-allowed;
}

.dps__day--sel {
  background: var(--velo-primary);
  color: var(--velo-white);
  border-color: var(--velo-primary);
}

/* Wheel mode */
.dps__wheels {
  display: flex;
  flex-direction: column;
}

.dps__wheelrow {
  display: flex;
  justify-content: center;
  gap: var(--space-8);
}
</style>
