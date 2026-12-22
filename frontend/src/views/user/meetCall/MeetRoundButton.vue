<!--
  VELO Frontend -- MeetRoundButton: one control of a meet call (FE-197)

  A round button with an icon. `off` is a device that is turned off, `alert`
  one that did not open; `danger` leaves the call. The name is always there
  for a screen reader and shown under the button where there is room for it.
-->

<template>
  <button
    type="button"
    class="meet-round"
    :class="{ 'meet-round--off': off, 'meet-round--danger': danger }"
    :aria-label="label"
    :title="label"
    :aria-pressed="pressed"
    :aria-busy="busy || undefined"
    @click="busy || emit('click')"
  >
    <span class="meet-round__disc">
      <slot />
      <span v-if="alert" class="meet-round__alert" aria-hidden="true">!</span>
    </span>
    <span class="meet-round__caption" aria-hidden="true">{{ caption }}</span>
  </button>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    /** What a press does, for a screen reader. */
    label: string
    /** The word under the button on a wide screen. */
    caption: string
    pressed?: boolean | undefined
    off?: boolean
    danger?: boolean
    alert?: boolean
    busy?: boolean
  }>(),
  { pressed: undefined, off: false, danger: false, alert: false, busy: false },
)
const emit = defineEmits<{ click: [] }>()
</script>

<style scoped>
.meet-round {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-1);
  padding: 0;
  border: 0;
  background: none;
  color: var(--velo-text-primary);
  font: inherit;
  cursor: pointer;
}

.meet-round__disc {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-50);
  height: var(--velo-size-50);
  border-radius: var(--radius-full);
  background: var(--velo-bg-card-solid);
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast),
    transform var(--velo-dur-press) var(--velo-ease-out);
}

.meet-round:active .meet-round__disc {
  transform: scale(0.94);
}

.meet-round[aria-busy] .meet-round__disc {
  opacity: 0.6;
}

.meet-round:focus-visible {
  outline: none;
}

.meet-round:focus-visible .meet-round__disc {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.meet-round--off .meet-round__disc {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
}

.meet-round--danger .meet-round__disc {
  background: var(--velo-error);
  color: var(--velo-white);
}

.meet-round__alert {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  top: calc(-1 * var(--velo-gap-2));
  right: calc(-1 * var(--velo-gap-2));
  width: 18px;
  height: 18px;
  border-radius: var(--radius-full);
  background: var(--velo-danger-text);
  color: var(--velo-white);
  font-size: var(--velo-fs-12);
  line-height: 1;
}

.meet-round__caption {
  display: none;
  font-size: var(--velo-fs-12);
  line-height: 1.3;
  white-space: nowrap;
}

@media (min-width: 720px) and (min-height: 481px) {
  .meet-round__caption {
    display: block;
  }
}
</style>
