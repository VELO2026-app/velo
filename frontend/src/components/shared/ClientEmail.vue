<!--
  VELO Frontend -- ClientEmail (FE-489)

  A client's address under his name on the psychologist's screens, with a copy button. The
  server fills `email` only where the instance setting allows it, so a null draws nothing.
  Personal data: the whole line carries `ph-no-capture` (no recording, no autocapture), and no
  attribute holds the address.
-->

<template>
  <div v-if="email" class="client-email ph-no-capture" data-testid="client-email">
    <span ref="text" class="client-email__text">{{ email }}</span>
    <button
      type="button"
      class="client-email__copy velo-tap-target"
      :aria-label="t('masterScreens.clientEmail.copy')"
      data-testid="client-email-copy"
      @click="copy"
    >
      <IconCopy :size="16" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { IconCopy } from '@/components/icons'
import { useToast } from '@/composables/useToast'
import { t } from '@/locales'
import { selectElementText } from '@/platform/dom'
import { host } from '@/platform/host'

const props = defineProps<{
  /** The address; null or absent -- no line. */
  email?: string | null | undefined
}>()

const toast = useToast()
const text = ref<HTMLElement | null>(null)

async function copy(): Promise<void> {
  if (!props.email) return
  try {
    await host.navigator.clipboard.writeText(props.email)
    toast.success(t('masterScreens.clientEmail.copied'))
  } catch {
    // No clipboard (plain http, an old WebView, a denied permission): the address is
    // selected, so the system's own copy takes it.
    if (text.value) selectElementText(text.value)
    toast.error(t('masterScreens.clientEmail.copyFailed'))
  }
}
</script>

<style scoped>
.client-email {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  max-width: 100%;
}

.client-email__text {
  min-width: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  /* An address has no spaces: it wraps instead of panning the screen (FE-352). */
  overflow-wrap: anywhere;
  user-select: text;
}

/* A 33 px box around a 16 px glyph, its tap area grown to 44 px by velo-tap-target; the
   negative margin keeps the box from stretching the line. */
.client-email__copy {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: var(--space-8);
  height: var(--space-8);
  margin-block: calc(-1 * var(--space-2));
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: none;
  color: var(--velo-text-secondary);
  cursor: pointer;
}
</style>
