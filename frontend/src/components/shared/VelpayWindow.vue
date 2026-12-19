<!--
  VELO Frontend -- VelpayWindow (FE-379; velpay contract 3.1, 3.4, 3.5)

  The payment page of velpay in a window over the app: the person pays
  without leaving. The page lives on its own origin (the instance's `pay`
  domain) in an iframe; the invoice's token is in the address fragment, so it
  reaches neither server logs nor a Referer.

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

  i18n: user.screens.topup.window.title, user.screens.topup.window.frameTitle
-->

<template>
  <VModal :open="shown" :close-on-overlay="false" @close="emit('close')">
    <div class="velpay-window ph-no-capture">
      <h2 class="velpay-window__title velo-type-title">
        {{ t('user.screens.topup.window.title') }}
      </h2>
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
import { platform } from '@/platform'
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
.velpay-window__title {
  font-family: var(--font-body);
  color: var(--velo-text-primary);
  margin: 0 var(--space-6) var(--space-4) 0;
}

.velpay-window__frame {
  display: block;
  width: 100%;
  height: min(64vh, 560px);
  border: 0;
  border-radius: var(--radius-md);
}
</style>
