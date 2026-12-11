<!--
  VELO Frontend -- the web stub's QR code (FE-293, mock-up DSGN-42)

  The bot's link as a QR code on a white tile, with the caption under it:
  someone at a computer opens the bot with their phone's camera. Its own
  chunk (WebStubView loads it from 744 px), our own encoder (utils/qr, owner
  1.12: no dependency). A link too long for the encoder draws nothing: the
  button and the name next to it still lead to the bot.

  The code is decorative for assistive technology: the same link is the
  button and the name, so the image is hidden and only the caption reads.
-->

<template>
  <figure v-if="svg" class="web-stub-qr" data-testid="web-stub-qr">
    <div class="web-stub-qr__tile">
      <svg
        class="web-stub-qr__code"
        :viewBox="`0 0 ${svg.side} ${svg.side}`"
        shape-rendering="crispEdges"
        aria-hidden="true"
      >
        <path :d="svg.path" />
      </svg>
    </div>
    <figcaption class="web-stub-qr__caption">{{ caption ?? t('auth.web.qr') }}</figcaption>
  </figure>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { encodeQr, qrSvg } from '@/utils/qr'

const props = defineProps<{
  /** The link the code carries: the instance's TELEGRAM_BOT_URL. */
  url: string
  /** Under the code; by default it offers the code next to the button (FE-293). */
  caption?: string | undefined
}>()

const svg = computed(() => {
  const code = encodeQr(props.url)
  return code ? qrSvg(code) : null
})
</script>

<style scoped>
.web-stub-qr {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  width: 200px;
  margin: 0;
}

/* The tile is the code's quiet zone: white, as VCard (DSGN-42). */
.web-stub-qr__tile {
  width: 200px;
  height: 200px;
  border-radius: var(--radius-md);
  background: var(--velo-bg-card-solid);
  overflow: hidden;
}

.web-stub-qr__code {
  display: block;
  width: 100%;
  height: 100%;
  fill: var(--velo-text-primary);
}

.web-stub-qr__caption {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  line-height: 1.5;
  color: var(--velo-text-primary);
  text-align: center;
  text-wrap: balance;
}
</style>
