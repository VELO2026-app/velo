<!--
  VELO Frontend -- VelpayWindow (FE-379; velpay contract 3.1, 3.3a, 3.4, 3.5)

  The payment page of velpay in a window over the app: the person pays
  without leaving. The page lives on its own origin (the instance's `pay`
  domain) in an iframe; the invoice's token is in the address fragment, so it
  reaches neither server logs nor a Referer.

  The window takes the whole screen (contract 3.3a, FE-524): the page draws no
  header of its own in it, an agent's form fills it, and the page asks for at
  least 320 x 568 px. A window wider than a phone holds a column of 480 px.
  The one thing the app keeps is the close button, in a row above the page.
  The row is never given up (FE-534): an agent's form has controls of its own
  in that corner -- WayForPay's language switcher is one -- and a button over
  the page would take their taps and close the window. So on a screen lower
  than 612 px (the row plus 568) the page gets what is left under the row,
  less than 568 px, and scrolls.
  The window has no visible title; the title names the dialog.

  The page talks back with `postMessage`. A message is believed only when
  BOTH hold: `event.origin` is the origin of the page's address, and
  `event.source` is this iframe's window. Two signals exist:
    - `velpay.close`         -> the window asks to close (emitted as `close`);
    - `velpay.open_external` -> an agent's address is opened by the platform
                                (Telegram: openLink), but only when its host
                                is one of `externalHosts`, the list the
                                backend gives with the top-up options.
  A signal never says anything about money: the owner of this component
  decides the outcome from the backend (useTopupFlow), never from here.

  Closing by the person (x, Escape) is the same `close`. The scrim does not
  close it: a stray tap must not drop a form half filled.

  While the window is shown the app does not lay out for the keyboard
  (holdKeyboardLayout): the card fields are inside the iframe, and a window
  that moves with the keyboard moves them from under the finger (FE-465).

  i18n: user.screens.topup.window.title, user.screens.topup.window.frameTitle,
  ui.close
-->

<template>
  <VModal
    :open="shown"
    :close-on-overlay="false"
    :show-close="false"
    :dialog-label="t('user.screens.topup.window.title')"
    @close="emit('close')"
  >
    <div class="velpay-window ph-no-capture" :style="{ paddingTop: contentSafeTopCss }">
      <div class="velpay-window__bar">
        <button
          type="button"
          class="velpay-window__close"
          :aria-label="t('ui.close')"
          @click="emit('close')"
        >
          <IconClose :size="16" />
        </button>
      </div>
      <!-- No `sandbox`: the page needs its own storage, forms, popups and the
           Payment Request API, and it is a separate origin anyway. `allow`
           hands it the payment permission, which a cross-origin frame does
           not have by default. -->
      <iframe
        ref="frame"
        class="velpay-window__frame"
        :src="url ?? undefined"
        :title="t('user.screens.topup.window.frameTitle')"
        allow="payment"
      />
    </div>
  </VModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { t } from '@/locales'
import { VModal } from '@/components/ui'
import { IconClose } from '@/components/icons'
import { platform } from '@/platform'
import { useSafeArea } from '@/composables/useSafeArea'
import { holdKeyboardLayout } from '@/composables/useViewportGeometry'
import { offWindowEvent, onWindowEvent } from '@/platform/dom'
import { isTrustedExternalUrl, pageOrigin, parseVelpaySignal } from '@/utils/velpay'

const props = defineProps<{
  /** Whether the window is shown. */
  open: boolean
  /** The payment page's address with the invoice token after `#`. */
  url: string | null
  /** The hosts of agents' pages the app may open outside the window. */
  externalHosts: readonly string[]
}>()

const emit = defineEmits<{
  /** The page asked to close, or the person did. */
  close: []
}>()

const frame = ref<HTMLIFrameElement | null>(null)
const { contentSafeTopCss } = useSafeArea()

/** The origin the page's signals must come from; null for an address that may not be shown. */
const origin = computed(() => (props.url === null ? null : pageOrigin(props.url)))
const shown = computed(() => props.open && origin.value !== null)

let releaseKeyboardLayout: (() => void) | null = null
function letKeyboardLayoutGo(): void {
  releaseKeyboardLayout?.()
  releaseKeyboardLayout = null
}
watch(
  shown,
  (isShown) => {
    if (isShown) releaseKeyboardLayout ??= holdKeyboardLayout()
    else letKeyboardLayoutGo()
  },
  { immediate: true },
)
onBeforeUnmount(letKeyboardLayoutGo)

function onMessage(event: MessageEvent): void {
  if (origin.value === null || event.origin !== origin.value) return
  const pageWindow = frame.value?.contentWindow
  if (!pageWindow || event.source !== pageWindow) return
  const signal = parseVelpaySignal(event.data)
  if (signal === null) return
  if (signal.type === 'velpay.close') {
    emit('close')
  } else if (isTrustedExternalUrl(signal.url, props.externalHosts)) {
    platform.openLink(signal.url)
  }
}

// The listener lives only while the window is open.
watch(
  () => props.open,
  (open) => {
    if (open) onWindowEvent('message', onMessage)
    else offWindowEvent('message', onMessage)
  },
  { immediate: true },
)

onBeforeUnmount(() => offWindowEvent('message', onMessage))
</script>

<style scoped>
/* Fixed to the dialog's overlay, which is the whole screen. */
.velpay-window {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  max-width: 480px;
  margin-inline: auto;
  padding-bottom: var(--velo-safe-bottom);
  background: var(--velo-bg-card-solid);
}

/* The row of the close button. It never shrinks: nothing of the app lies over
   the page. */
.velpay-window__bar {
  position: relative;
  flex: 0 0 var(--velo-size-44);
}

/* 32px to see, 44px to touch. */
.velpay-window__close {
  position: absolute;
  top: var(--velo-gap-6);
  right: var(--velo-gap-6);
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: linear-gradient(var(--velo-bg-subtle) 0 0) var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
  cursor: pointer;
}

.velpay-window__close::after {
  content: '';
  position: absolute;
  inset: calc(-1 * var(--velo-gap-6));
}

/* All that the row leaves. `min-height: 0` lets the frame go below the 150px
   an iframe has by itself. */
.velpay-window__frame {
  flex: 1;
  min-height: 0;
  width: 100%;
  border: 0;
}
</style>
