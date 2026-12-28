<!--
  VELO Frontend -- MeetRoundButton: one control of a meet call (FE-197)

  A round button with an icon. `off` is a device that is turned off, `alert`
  one that did not open; `danger` leaves the call. The name is always there
  for a screen reader and shown under the button on a computer and on a phone
  held upright; a phone on its side has no room for it. `stateText` says
  whether a device is on: a screen reader hears it everywhere, the eye reads it
  on the upright phone (FE-548, DSGN-80).
-->

<template>
  <button
    type="button"
    class="meet-round"
    :class="{ 'meet-round--off': off, 'meet-round--danger': danger }"
    :aria-label="label"
    :title="label"
    :aria-pressed="pressed"
    :aria-describedby="stateText ? stateId : undefined"
    :aria-busy="busy || undefined"
    @click="busy || emit('click')"
  >
    <span class="meet-round__disc">
      <slot />
      <span v-if="alert" class="meet-round__alert" aria-hidden="true">!</span>
    </span>
    <span class="meet-round__caption" aria-hidden="true">{{ caption }}</span>
    <span v-if="stateText" :id="stateId" class="meet-round__state" aria-hidden="true">{{
      stateText
    }}</span>
  </button>
</template>

<script setup lang="ts">
import { useId } from 'vue'

withDefaults(
  defineProps<{
    /** What a press does, for a screen reader. */
    label: string
    /** The word under the button. */
    caption: string
    /** The second word under it: whether the device is on. */
    stateText?: string
    pressed?: boolean | undefined
    off?: boolean
    danger?: boolean
    alert?: boolean
    busy?: boolean
  }>(),
  { stateText: '', pressed: undefined, off: false, danger: false, alert: false, busy: false },
)
const emit = defineEmits<{ click: [] }>()
const stateId = useId()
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

.meet-round--off .meet-round__disc {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
}

.meet-round--danger .meet-round__disc {
  background: var(--velo-error);
  color: var(--velo-white);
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

.meet-round__caption,
.meet-round__state {
  display: none;
  font-size: var(--velo-fs-12);
  line-height: 1.3;
}

.meet-round__caption {
  white-space: nowrap;
}

@media (min-width: 720px) and (min-height: 481px) {
  .meet-round__caption {
    display: block;
  }
}

/* A phone held upright: a smaller disc, the name under it and, for a device,
   whether it is on. */
@media (max-width: 719px) and (orientation: portrait) {
  .meet-round__disc {
    width: var(--velo-size-44);
    height: var(--velo-size-44);
  }

  .meet-round__caption,
  .meet-round__state {
    display: block;
    max-width: 100%;
    font-size: var(--velo-fs-10);
    font-weight: var(--velo-fw-body);
    line-height: var(--velo-lh-tight);
    text-align: center;
  }

  /* A long name takes a second line, at its soft hyphen where the words have
     one, and is never cut. */
  .meet-round__caption {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>
