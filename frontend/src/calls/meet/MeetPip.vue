<!--
  VELO Frontend -- MeetPip: the person's own picture in a corner (FE-197)

  Floats over the stage while there is one other person in the call. It can
  be dragged out of the way and settles in the nearest corner; the position
  is a convenience, so there is no keyboard way and nothing is lost without
  one.
-->

<template>
  <div
    ref="element"
    class="meet-pip"
    :class="[`meet-pip--${corner}`, { 'meet-pip--dragged': dragged }]"
    :style="dragged ? { transform: `translate(${shift.x}px, ${shift.y}px)` } : undefined"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="drop"
    @pointercancel="cancel"
  >
    <slot />
  </div>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue'

type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

const element = ref<HTMLElement | null>(null)
const corner = ref<Corner>('top-right')
const dragged = ref(false)
const shift = reactive({ x: 0, y: 0 })
let from: { x: number; y: number } | null = null

function start(event: PointerEvent): void {
  from = { x: event.clientX, y: event.clientY }
  element.value?.setPointerCapture(event.pointerId)
}

function move(event: PointerEvent): void {
  if (!from) return
  shift.x = event.clientX - from.x
  shift.y = event.clientY - from.y
  // A tap that trembles is not a drag.
  if (Math.hypot(shift.x, shift.y) > 4) dragged.value = true
}

function drop(): void {
  const box = element.value?.getBoundingClientRect()
  const stage = element.value?.offsetParent?.getBoundingClientRect()
  if (dragged.value && box && stage) {
    const low = box.top + box.height / 2 > stage.top + stage.height / 2
    const right = box.left + box.width / 2 > stage.left + stage.width / 2
    corner.value = `${low ? 'bottom' : 'top'}-${right ? 'right' : 'left'}`
  }
  cancel()
}

function cancel(): void {
  from = null
  dragged.value = false
  shift.x = 0
  shift.y = 0
}
</script>

<style scoped>
.meet-pip {
  position: absolute;
  z-index: 3;
  width: clamp(96px, 27%, 220px);
  aspect-ratio: 3 / 4;
  border-radius: var(--radius-md);
  outline: 2px solid var(--velo-bg-card-solid);
  touch-action: none;
  cursor: grab;
}

.meet-pip--dragged {
  cursor: grabbing;
}

.meet-pip--top-left {
  top: var(--space-3);
  left: var(--space-3);
}

.meet-pip--top-right {
  top: var(--space-3);
  right: var(--space-3);
}

.meet-pip--bottom-left {
  bottom: var(--space-3);
  left: var(--space-3);
}

.meet-pip--bottom-right {
  right: var(--space-3);
  bottom: var(--space-3);
}

@media (min-width: 720px) {
  .meet-pip {
    aspect-ratio: 16 / 10;
  }
}
</style>
