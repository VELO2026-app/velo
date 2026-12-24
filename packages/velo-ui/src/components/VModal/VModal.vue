<!--
  @velo/ui -- VModal Component (Phase F4.1; migrated FE-145 P6b -- the
  modal family batch: VModal, VBottomSheet, VConfirmDialog)

  Reusable modal dialog with overlay, close on Escape/overlay click,
  enter/leave transitions. Content via default slot.

  Centered DIALOG at every width, over a frosted scrim (owner ask 2026-09-30:
  popups centered on screen, with a slight blur of the background). Form-style
  sheets that dock to the bottom remain VBottomSheet's job -- the two
  components split the DS: VModal = dialog, VBottomSheet = sheet.

  §7.2 seams cut by the move (the FE-142 baseline was pinned app-side
  first -- moving untested code is forbidden):
  - attrs-root: inheritAttrs:false + an explicit v-bind merge onto the
    teleported OVERLAY root. Before the move Vue silently dropped caller
    attrs on a Teleport root (the «the hard way» warning in VBottomSheet's
    header); now a caller class/data-* lands on the overlay deliberately.
  - i18n: the kit is pure -- the × button's aria-label arrives through the
    `closeLabel` prop and the application barrel re-anchors the localized
    t('ui.close') default until P3 (the VLoader pattern, pinned app-side
    by VModal.localized.test.ts).
  - the ref-counted body-scroll lock is the kit's own
    (src/useBodyScrollLock.ts, landed in P5). Escape goes through the
    kit's Escape stack (src/escapeStack.ts, FE-215): only the top open
    overlay closes on one press. Focus, the inert page and the backdrop
    tap come from src/overlayA11y.ts (FE-233).

  `dismissible` (FE-233): false turns every way a PERSON leaves (scrim tap,
  Escape, the × button, the host's native Back) into a `dismissAttempt` event
  instead of `close` -- for a form with unsaved edits, whose parent asks
  "Discard changes?" first (the same pair VBottomSheet has). The parent's own
  `open=false` and a screen kept alive off-stage (`onDeactivated`) still close
  the dialog without asking. Default true = byte-identical to before.

  `dialogLabel` (FE-523): the dialog's accessible name, set on the
  `role="dialog"` box. Caller attrs cannot name it: they land on the overlay.

  Usage:
    <VModal :open="showModal" close-label="Close" @close="showModal = false">
      <h2>Title</h2>
      <p>Content</p>
    </VModal>
-->

<template>
  <Teleport to="body">
    <!-- The frosted scrim is its OWN layer, faded on itself: an opacity
         animation on an ANCESTOR of a backdrop-filter makes WebKit drop the
         blur until the fade ends (it pops in). The dialog layer above it is
         transparent, so it can fade/scale freely. -->
    <Transition name="v-modal-scrim">
      <div v-if="open" ref="scrimEl" class="v-modal__scrim" aria-hidden="true" />
    </Transition>
    <Transition name="v-modal">
      <!-- §7.2 attrs-root: caller attrs merge HERE, onto the teleported
           overlay -- inheritAttrs is false above, so nothing rides Vue's
           (Teleport-blind) fallthrough. -->
      <div
        v-if="open"
        ref="overlayEl"
        class="v-modal__overlay"
        v-bind="attrs"
        @pointerdown="backdrop.onPointerdown"
        @pointerup="backdrop.onPointerup"
        @pointercancel="backdrop.onPointercancel"
        @click="backdrop.onClick"
      >
        <div
          ref="containerEl"
          class="v-modal__container"
          role="dialog"
          aria-modal="true"
          :aria-label="dialogLabel"
          tabindex="-1"
        >
          <button
            v-if="showClose"
            class="v-modal__close"
            :aria-label="closeLabel"
            @click="requestDismiss"
          >
            <IconClose :size="16" />
          </button>
          <div class="v-modal__scroll velo-kbd-scroll">
            <slot />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { onUnmounted, ref, watch, onDeactivated, useAttrs } from 'vue'
import { lockBodyScroll, unlockBodyScroll } from '../../useBodyScrollLock'
import { useEscapeLayer } from '../../escapeStack'
import { useBackdropDismiss, useOverlayLayer } from '../../overlayA11y'
import { IconClose } from '../../icons'

defineOptions({ inheritAttrs: false })
const attrs = useAttrs()

const props = withDefaults(
  defineProps<{
    open: boolean
    closeOnOverlay?: boolean
    showClose?: boolean
    /** The × button's aria-label. The kit's i18n seam (§7.2): undefined by
     *  default -- the app barrel anchors the localized t('ui.close') until
     *  P3 gives the kit its own i18n story, so the attribute is simply
     *  omitted for a pure kit consumer that passes none. */
    closeLabel?: string
    /** The dialog's accessible name (FE-523). Undefined: no name is set. */
    dialogLabel?: string
    /** False: every way a PERSON leaves (scrim, Escape, ×) emits
     *  `dismissAttempt` instead of `close` -- for a form with unsaved edits
     *  (FE-233). Does NOT guard the parent's own `open=false`, nor a tab
     *  switch (`onDeactivated`). Default true = byte-identical to before. */
    dismissible?: boolean
  }>(),
  {
    closeOnOverlay: true,
    showClose: true,
    dismissible: true,
  },
)

const emit = defineEmits<{
  close: []
  /** A dismissal was asked for while `dismissible` is false. */
  dismissAttempt: []
}>()

/**
 * A person asked to leave: scrim tap, Escape, the × button. A dismissible
 * dialog closes; otherwise the parent hears `dismissAttempt` and decides (a
 * form with unsaved edits asks first).
 */
function requestDismiss(): void {
  if (props.dismissible) emit('close')
  else emit('dismissAttempt')
}

// Its screen kept alive off-stage (TabRouterView, a dock tap while open):
// an overlay must not stay over the next screen -- close it like a dismiss.
onDeactivated(() => {
  if (props.open) emit('close')
})

const scrimEl = ref<HTMLElement | null>(null)
const overlayEl = ref<HTMLElement | null>(null)
const containerEl = ref<HTMLElement | null>(null)

// A backdrop tap closes only if the press began on the backdrop too (FE-233):
// selecting text and releasing outside the dialog must not dismiss it.
const backdrop = useBackdropDismiss(() => {
  if (props.closeOnOverlay) requestDismiss()
})

// Focus moves into the dialog and returns to the opener; the page under it
// is inert while open (FE-233).
useOverlayLayer(
  () => props.open,
  () => [scrimEl.value, overlayEl.value],
  () => containerEl.value,
)

// Escape closes only the top open overlay, not every open one (FE-215).
useEscapeLayer(() => props.open, requestDismiss)

// Lock body scroll when modal is open. Ref-counted (W16, PROMPT №409) so a
// second overlay (e.g. a VBottomSheet opened from inside this modal) closing
// first doesn't unlock the body while this one is still open. `locked` tracks
// whether THIS instance currently holds the lock, so lock/unlock stay paired
// 1:1 even if unmounted mid-open.
let locked = false
watch(
  () => props.open,
  (isOpen) => {
    if (isOpen && !locked) {
      locked = true
      lockBodyScroll()
    } else if (!isOpen && locked) {
      locked = false
      unlockBodyScroll()
    }
  },
  // immediate: an overlay mounted already open locks from the first frame
  // (FE-205) -- a plain watch only saw the later false→true flip.
  { immediate: true },
)

onUnmounted(() => {
  // Ensure the lock is released if the component unmounts while open.
  if (locked) {
    locked = false
    unlockBodyScroll()
  }
})
</script>

<style scoped>
.v-modal__scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  background: var(--velo-scrim);
  /* Light frosted glass over the page (owner ask 2026-09-30: a slight
     blur). -webkit- prefix for the Telegram webviews; a browser without
     backdrop-filter simply keeps the plain scrim. */
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.v-modal__overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: flex;
  /* Centered at EVERY width (owner ask 2026-09-30) -- the bottom-sheet
     posture moved entirely to VBottomSheet. */
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
}

.v-modal__container {
  position: relative;
  /* Takes programmatic focus on open (tabindex=-1); not a control, no ring. */
  outline: none;
  width: 100%;
  max-width: 420px;
  max-height: 85vh;
  /* Clip the scrollbar to the rounded corners so it never pokes above the
     sheet. The actual scrolling happens on .v-modal__scroll inside. */
  overflow: hidden;
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  /* A field on this white surface has no other edge: it keeps the card rim at rest, even when
     a skin clears the rim of the fields that sit on the page (--velo-border-input-rest). */
  --velo-border-input-rest: var(--velo-border-input-on-card);
  /* A floating sheet (the overlay leaves a gap on all sides) -> round ALL
     corners. Radius from the DS token (--radius-md=15), not a raw 20px. */
  border-radius: var(--radius-md);
  /* box-shadow: var(--shadow-xl) removed PROMPT №437 (operator ruling: VELO is
     flat). --shadow-xl was `none`, so this asked for a shadow and got nothing --
     a leftover from before the flat decision. Removing it renders identically.
     The modal is separated by its white rim + the scrim behind it. */
}

/* Inner scroll area: holds the padding and owns the vertical scroll, so the
   scrollbar stays within the container's rounded clip. */
.v-modal__scroll {
  max-height: 85vh;
  overflow-y: auto;
  padding: var(--space-5);
}

.v-modal__close {
  position: absolute;
  top: var(--space-4);
  right: var(--space-4);
  z-index: 1;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: var(--velo-bg-subtle);
  border-radius: var(--radius-full);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-muted);
  cursor: pointer;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast);
}

/* [FE-26] 44px touch-target bar: the × stays 32x32 visually (the modal
   header is deliberately tight); the tappable zone becomes 44x44 via an
   invisible overlay. The overlay is transparent, so it rides over the
   modal's own padding harmlessly. */
.v-modal__close::after {
  content: '';
  position: absolute;
  inset: calc(-1 * var(--velo-gap-6));
}

/* A tint, not --velo-border: a skin may draw borders in its text colour, and
   the × would then vanish into its own disc (FE-361). */
.v-modal__close:hover {
  background: var(--velo-glass-blue-15);
  color: var(--velo-text-primary);
}

/* -- Transitions --
   A centred dialog rises a little and settles; it leaves faster and travels
   less than it arrived. transform/opacity only. */
.v-modal-scrim-enter-active {
  transition: opacity var(--velo-dur-sheet) var(--velo-ease-out);
}

.v-modal-scrim-leave-active {
  transition: opacity var(--velo-dur-sheet-exit) var(--velo-ease-in);
}

.v-modal-scrim-enter-from,
.v-modal-scrim-leave-to {
  opacity: 0;
}

.v-modal-enter-active {
  transition:
    opacity var(--velo-dur-sheet) var(--velo-ease-out),
    transform var(--velo-dur-sheet) var(--velo-ease-out);
}

.v-modal-leave-active {
  transition:
    opacity var(--velo-dur-sheet-exit) var(--velo-ease-in),
    transform var(--velo-dur-sheet-exit) var(--velo-ease-in);
}

.v-modal-enter-from {
  opacity: 0;
  transform: translateY(12px) scale(0.985);
}

.v-modal-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.99);
}
</style>
