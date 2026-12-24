<!--
  VELO Frontend -- TruncatedPill (FE-521, DSGN-53 variant 3)

  A tag or a selectable chip that stays on ONE line. When its text does not fit,
  the line ends with an ellipsis and a button of its own opens a card with the
  whole text. A text that fits looks exactly like a plain VTag / VChip: no
  button, no reserved space.

  The button is separate from the chip on purpose: in the tag palette a tap on
  the chip picks the tag, and two tags that start the same way must be told apart
  before that. The card is a VModal, so Escape, the host's Back and its own
  button close it and focus returns to the button that opened it.

  Built from the kit's VTag / VChip / VModal / VButton: not a kit component.
-->

<template>
  <span ref="rootEl" class="truncated-pill" :class="{ 'truncated-pill--clipped': clipped }">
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
      class="truncated-pill__reveal velo-tap-target"
      aria-haspopup="dialog"
      :aria-label="`${t('ui.expand')}: ${label}`"
      @click.stop="openCard"
    >
      <IconChevronRight class="truncated-pill__icon" :size="16" />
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
import { onBeforeUnmount, ref, watch } from 'vue'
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
  align-items: center;
  gap: var(--space-2);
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

.truncated-pill__reveal {
  /* Above a row's own full-size button (MasterGroupDetailView). */
  z-index: 1;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-36);
  height: var(--velo-size-36);
  padding: 0;
  border: 1px solid var(--velo-glass-border);
  border-radius: var(--radius-full);
  background: var(--velo-glass-blue-15);
  color: var(--velo-primary);
  cursor: pointer;
}

.truncated-pill__reveal:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

/* The set has one chevron, pointing right; here it opens downwards. */
.truncated-pill__icon {
  transform: rotate(90deg);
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
