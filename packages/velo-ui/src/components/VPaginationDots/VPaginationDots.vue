<!--
  @velo/ui -- VPaginationDots (DS component; migrated FE-140 batch B)

  Canonical "screen-switch" dots — the single source for the dot indicator used
  by multi-step wizards (master apply) and intro carousels (onboarding).
  Operator-canonized 2026-06-27, replacing the older 13×7 pill:
    active   = 13×13 circle, --velo-text-primary
    inactive = 7×7 circle,   --velo-glass-blue-700-60   (brand text @ 60%)

  Placement is the CONSUMER's responsibility (wizard = top-left, carousel =
  bottom-center) — this renders only the dot row.

  [FE-300] `interactive`: the row becomes ONE control (a slider over the slides: a tap
  picks the nearest dot, Arrow keys / Home / End move it), emitting `select(index)`.
  One 44px-high control, not a button per dot: the dots are 7px apart by 8, and a
  44px target for each would overlap its neighbours. `label` names it for assistive
  technology. Off (default), the row is decoration, hidden from assistive technology.

  Usage: <VPaginationDots :total="3" :active="step" />   (active is 0-based)
         <VPaginationDots :total="3" :active="step" interactive label="Slides" @select="go" />
-->

<template>
  <div
    ref="rootEl"
    class="v-pagination-dots"
    :class="{ 'v-pagination-dots--interactive': interactive }"
    :role="interactive ? 'slider' : 'presentation'"
    :aria-hidden="interactive ? undefined : 'true'"
    :tabindex="interactive ? 0 : undefined"
    :aria-label="interactive ? label : undefined"
    :aria-valuemin="interactive ? 1 : undefined"
    :aria-valuemax="interactive ? total : undefined"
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
import { ref } from 'vue'

const props = withDefaults(
  defineProps<{
    /** Total number of dots (steps / slides). */
    total: number
    /** Active dot index, 0-based. */
    active?: number
    /** One slider control that emits `select` (FE-300); off = decoration. */
    interactive?: boolean
    /** The control's accessible name; used when `interactive`. */
    label?: string
  }>(),
  { active: 0, interactive: false },
)

const emit = defineEmits<{
  /** The slide the user picked, 0-based; never the one already active. */
  select: [index: number]
}>()

const rootEl = ref<HTMLElement | null>(null)

function pick(index: number): void {
  const next = Math.min(Math.max(index, 0), props.total - 1)
  if (next !== props.active) emit('select', next)
}

/** A tap picks the dot whose centre is nearest to it. */
function onClick(event: MouseEvent): void {
  if (!props.interactive || !rootEl.value) return
  let nearest = props.active
  let best = Number.POSITIVE_INFINITY
  rootEl.value.querySelectorAll('.v-pagination-dots__dot').forEach((dot, index) => {
    const box = dot.getBoundingClientRect()
    const distance = Math.abs(event.clientX - (box.left + box.width / 2))
    if (distance < best) {
      best = distance
      nearest = index
    }
  })
  pick(nearest)
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.interactive || event.isComposing || event.defaultPrevented) return
  const target: Record<string, number> = {
    ArrowRight: props.active + 1,
    ArrowDown: props.active + 1,
    ArrowLeft: props.active - 1,
    ArrowUp: props.active - 1,
    Home: 0,
    End: props.total - 1,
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

/* [FE-300] The interactive row is one 44px-high target; the dots keep their size and gap. */
.v-pagination-dots--interactive {
  justify-content: center;
  min-height: var(--velo-size-44);
  padding-inline: var(--space-3);
  border-radius: var(--radius-full);
  cursor: pointer;
}

.v-pagination-dots--interactive:focus-visible {
  outline: 2px solid var(--velo-border-input-ring);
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
