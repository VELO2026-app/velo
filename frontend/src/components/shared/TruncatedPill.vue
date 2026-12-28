<!--
  VELO Frontend -- TruncatedPill (FE-521, FE-540, DSGN-53 variant 3)

  A tag or a selectable chip that stays on ONE line. When its text does not fit,
  the line ends with an ellipsis and a button of its own opens a card with the
  whole text. The button is the right end of the pill, as the DSGN-53 frames
  draw it: the two read as one shape, 44px tall. A text that fits looks exactly
  like a plain VTag / VChip: no button, no reserved space.

  The button is separate from the chip on purpose: in the tag palette a tap on
  the chip picks the tag, and two tags that start the same way must be told apart
  before that. The card is a VModal, so Escape, the host's Back and its own
  button close it and focus returns to the button that opened it.

  Built from the kit's VTag / VChip / VModal / VButton: not a kit component.
-->

<template>
  <span
    ref="rootEl"
    class="truncated-pill"
    :class="{ 'truncated-pill--clipped': clipped, 'truncated-pill--selectable': selectable }"
  >
    <VChip
      v-if="selectable"
      size="md"
      clickable
      :active="active"
      class="truncated-pill__pill"
      @click="emit('select')"
    >
      <span ref="textEl" class="truncated-pill__text">{{ label }}</span>
    </VChip>
    <VTag v-else class="truncated-pill__pill truncated-pill__pill--tag">
      <span ref="textEl" class="truncated-pill__text">{{ label }}</span>
    </VTag>

    <!-- `.stop`: the pill may sit in a row that opens a screen on a tap. -->
    <button
      v-if="clipped"
      ref="revealEl"
      type="button"
      class="truncated-pill__reveal"
      aria-haspopup="dialog"
      :aria-label="`${t('ui.expand')}: ${label}`"
      @click.stop="openCard"
    >
      <IconChevronRight :size="16" />
    </button>
  </span>

  <!-- Mounted only for a clipped text: a long list holds no dialog per row. -->
  <VModal
    v-if="clipped"
    :open="cardOpen"
    :show-close="false"
    :dialog-label="label"
    @close="cardOpen = false"
  >
    <p class="truncated-pill__full">{{ label }}</p>
    <VButton block @click="cardOpen = false">{{ t('ui.close') }}</VButton>
  </VModal>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { t } from '@/locales'
import { host } from '@/platform/host'
import { VButton, VChip, VModal, VTag } from '@/components/ui'
import { IconChevronRight } from '@/components/icons'
import { useElementSize } from '@/composables/useElementSize'

const props = withDefaults(
  defineProps<{
    label: string
    /** A selectable VChip instead of a static VTag. */
    selectable?: boolean
    /** The chip's selected state; a VTag has none. */
    active?: boolean
  }>(),
  { selectable: false, active: false },
)

const emit = defineEmits<{ select: [] }>()

const rootEl = ref<HTMLElement | null>(null)
const textEl = ref<HTMLElement | null>(null)
const revealEl = ref<HTMLButtonElement | null>(null)
const clipped = ref(false)
const cardOpen = ref(false)

const rootSize = useElementSize(rootEl)

/**
 * Compares the width the pill needs for the whole label with the width the root
 * got. The answer is the same with the button on screen and without it, so the
 * button cannot toggle itself. The 1px slack absorbs the integer rounding of
 * the layout widths; the ellipsis follows this same flag.
 */
function measure(): void {
  // The button stays while its card is open: focus goes back to it.
  if (cardOpen.value) return
  const root = rootEl.value
  const text = textEl.value
  const pill = text?.parentElement
  if (!root || !text || !pill) return
  const needed = pill.offsetWidth - text.clientWidth + text.scrollWidth
  clipped.value = needed - root.clientWidth > 1
}

// Never measured inside the size observer's own delivery: the button would
// resize the observed root within it, which is the "ResizeObserver loop" error
// (FE-362) that the app reports. The next frame measures.
let frame = 0

function scheduleMeasure(): void {
  if (frame) return
  frame = host.requestAnimationFrame(() => {
    frame = 0
    measure()
  })
}

// The root's size is the one thing the layout can change under the pill.
watch([rootSize, () => props.label, cardOpen], scheduleMeasure)

// The first answer comes before the first paint: a button that appears a frame
// later would push down everything under the pill.
onMounted(measure)

onBeforeUnmount(() => {
  if (frame) host.cancelAnimationFrame(frame)
})

/**
 * WebKit does not focus a tapped button, and inside a sheet the focus stays on
 * the sheet's panel: the card would hand it back there, not to the button.
 */
function openCard(): void {
  revealEl.value?.focus({ preventScroll: true })
  cardOpen.value = true
}
</script>

<style scoped>
.truncated-pill {
  display: inline-flex;
  align-items: stretch;
  min-width: 0;
  max-width: 100%;
}

/* The tag may get narrower than its one-line text: the text clips inside it.
   A chip keeps the kit's own minimum, its 44px tap target (FE-249). */
.truncated-pill__pill--tag {
  min-width: 0;
}

.truncated-pill__text {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.truncated-pill--clipped .truncated-pill__text {
  text-overflow: ellipsis;
}

/* A clipped pill gives up its right corners to the button, and the flex line
   stretches it to the button's height. Neither changes its width, which
   measure() reads. */
.truncated-pill--clipped .truncated-pill__pill {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.truncated-pill__reveal {
  /* Above a row's own full-size button (MasterGroupDetailView). */
  z-index: 1;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  min-width: var(--velo-size-44);
  min-height: var(--velo-size-44);
  padding: 0;
  border: 0;
  border-radius: var(--velo-radius-badge);
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  /* One step darker than the VTag's own fill, under any skin's blue. */
  background:
    linear-gradient(var(--velo-glass-blue-15), var(--velo-glass-blue-15)), var(--velo-blue-100);
  color: var(--velo-primary-dark);
  cursor: pointer;
}

/* The same for the VChip: its glass fill, border and round end. */
.truncated-pill--selectable .truncated-pill__reveal {
  border: 1px solid var(--velo-glass-border);
  border-left: 0;
  border-radius: var(--radius-full);
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  background:
    linear-gradient(var(--velo-glass-blue-15), var(--velo-glass-blue-15)), var(--velo-glass-blue-15);
  color: var(--velo-primary);
}

/* Drawn inside the button: outside it the ring would cut into the pill. */
.truncated-pill__reveal:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: -2px;
}

/* A picked chip has a solid border: its button carries the same outline, or
   the dark chip stands a pixel taller than the light button beside it. */
.truncated-pill__pill[data-velo-active] + .truncated-pill__reveal {
  border-color: var(--velo-primary);
}

/* That outline and the chip beside it are the ring's own colour: the ring
   stands further in, with the button's fill all round it. */
.truncated-pill__pill[data-velo-active] + .truncated-pill__reveal:focus-visible {
  outline-offset: -6px;
}

.truncated-pill__full {
  margin: 0 0 var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  text-align: center;
  overflow-wrap: anywhere;
}
</style>
