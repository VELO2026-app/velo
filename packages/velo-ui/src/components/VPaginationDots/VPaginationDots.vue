<!--
  @velo/ui -- VPaginationDots (DS component; migrated FE-140 batch B)

  Canonical "screen-switch" dots — the single source for the dot indicator used
  by multi-step wizards (master apply) and intro carousels (onboarding).
  Operator-canonized 2026-06-27, replacing the older 13×7 pill:
    active   = 13×13 circle, --velo-text-primary
    inactive = 7×7 circle,   --velo-glass-blue-700-60   (brand text @ 60%)

  Placement is the CONSUMER's responsibility (wizard = top-left, carousel =
  bottom-center) — this renders only the dot row.

  [FE-300] `interactive`: the row becomes ONE control, a slider over the slides. A tap picks
  the nearest dot; Right/Up step on, Left/Down step back, Home and End jump to the ends; each
  emits `select(index)`. One control and not a button per dot: the dot centres are 15-18px
  apart, so a 44px target for each would cover its neighbours. The tap area is a 44px band
  around the row, an overlay, so the row keeps its height and nothing around it moves. `max`
  stops the control short of the last dot; the dots past it only show progress. `label` names
  the control for assistive technology and is required with `interactive`. Off (default), the
  row is decoration, hidden from assistive technology.

  Usage: <VPaginationDots :total="3" :active="step" />   (active is 0-based)
         <VPaginationDots :total="3" :active="step" interactive label="Slides" @select="go" />
-->

<template>
  <div
    class="v-pagination-dots"
    :class="{ 'v-pagination-dots--interactive': interactive }"
    :role="interactive ? 'slider' : 'presentation'"
    :aria-hidden="interactive ? undefined : 'true'"
    :tabindex="interactive ? 0 : undefined"
    :aria-label="interactive ? label : undefined"
    :aria-valuemin="interactive ? 1 : undefined"
    :aria-valuemax="interactive ? last + 1 : undefined"
    :aria-valuenow="interactive ? active + 1 : undefined"
    @click="onClick"
    @keydown="onKeydown"
  >
    <span
      v-for="i in total"
      :key="i"
      class="v-pagination-dots__dot"
      :class="{ 'v-pagination-dots__dot--active': i - 1 === active }"
      :data-velo-active="i - 1 === active || undefined"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

type DotsProps = {
  /** Total number of dots (steps / slides). */
  total: number
  /** Active dot index, 0-based. */
  active?: number
  /** The highest index the control can pick, 0-based; default: the last dot. */
  max?: number
} & (
  | {
      /** Off (default): the row is decoration. */
      interactive?: false
      /** Unused while the row is decoration. */
      label?: string
    }
  | {
      /** One slider control that emits `select` (FE-300). */
      interactive?: boolean
      /** The control's accessible name. */
      label: string
    }
)

const props = withDefaults(defineProps<DotsProps>(), { active: 0, interactive: false })

const emit = defineEmits<{
  /** The slide the user picked, 0-based; never the one already active. */
  select: [index: number]
}>()

const last = computed(() => props.max ?? props.total - 1)

function pick(index: number): void {
  const next = Math.min(Math.max(index, 0), last.value)
  if (next !== props.active) emit('select', next)
}

/** A tap picks the dot whose centre is nearest to it; a dot past `max` picks nothing. */
function onClick(event: MouseEvent): void {
  if (!props.interactive) return
  const row = event.currentTarget as HTMLElement
  let nearest = props.active
  let best = Number.POSITIVE_INFINITY
  row.querySelectorAll('.v-pagination-dots__dot').forEach((dot, index) => {
    const box = dot.getBoundingClientRect()
    const distance = Math.abs(event.clientX - (box.left + box.width / 2))
    if (distance < best) {
      best = distance
      nearest = index
    }
  })
  if (nearest <= last.value) pick(nearest)
}

/** The keys of the ARIA slider pattern. */
function onKeydown(event: KeyboardEvent): void {
  if (!props.interactive || event.isComposing || event.defaultPrevented) return
  const target: Record<string, number> = {
    ArrowRight: props.active + 1,
    ArrowUp: props.active + 1,
    ArrowLeft: props.active - 1,
    ArrowDown: props.active - 1,
    Home: 0,
    End: last.value,
  }
  const index = target[event.key]
  if (index === undefined) return
  event.preventDefault()
  pick(index)
}
</script>

<style scoped>
.v-pagination-dots {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.v-pagination-dots--interactive {
  position: relative;
  border-radius: var(--radius-full);
  cursor: pointer;
}

/* [FE-300] The tap area: 44px high around the row and wider on each side. An overlay, so the
   row keeps the height of the decorative one (VSegment's formula). */
.v-pagination-dots--interactive::after {
  content: '';
  position: absolute;
  inset: min(0px, calc((100% - var(--velo-size-44)) / 2)) calc(-1 * var(--space-3));
}

.v-pagination-dots--interactive:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: var(--space-1);
}

.v-pagination-dots__dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-full);
  /* Inactive = brand text @ 60%. No 0.6-alpha token exists; this is now the
     single canonical home for the value (operator-canonized 2026-06-27). */
  background: var(--velo-glass-blue-700-60);
  transition:
    width var(--transition-fast),
    height var(--transition-fast),
    background var(--transition-fast);
}

.v-pagination-dots__dot--active {
  width: 13px;
  height: 13px;
  background: var(--velo-text-primary);
}
</style>
