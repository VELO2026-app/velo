<!--
  VELO Frontend -- PhoneScreen (FE-450)

  The frame of one screen of the admin on a phone (views/console/phone): a
  header with a back button, the title and the screen's actions, then the
  content. The frame owns the scroll. The content is a column no wider than a
  large phone, so a phone turned sideways keeps the same layout.

  Back returns to the screen this one was opened from when that was an admin
  screen, else it opens `parent` (a screen opened by a bot's link). A screen
  with no `parent` is the home and has no back button.

  Slots: `actions` (buttons right of the title), default (the content).
-->

<template>
  <section
    class="phone-screen velo-kbd-scroll"
    :class="{ 'phone-screen--fill': fill }"
    :data-testid="testid"
  >
    <div class="phone-screen__column">
      <header class="phone-screen__top">
        <VBackButton
          v-if="parent"
          :aria-label="t('ui.back')"
          data-testid="phone-back"
          @click="back"
        />
        <h1 class="phone-screen__title">{{ title }}</h1>
        <slot name="actions" />
      </header>
      <slot />
    </div>
  </section>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { useRouter, type RouteLocationRaw } from 'vue-router'
import { VBackButton } from '@/components/ui'
import { host } from '@/platform/host'
import { CONSOLE_BASE } from '@/utils/console/modules'

const props = withDefaults(
  defineProps<{
    /** Screen title. */
    title: string
    /** Where back leads with no admin screen behind; none -- no back button. */
    parent?: RouteLocationRaw | undefined
    /** data-testid of the root. */
    testid?: string | undefined
    /** The content fills the screen height and scrolls inside (a conversation). */
    fill?: boolean
    /** Replaces the history step: a state of this screen that back closes first. */
    onBack?: (() => void) | undefined
  }>(),
  { parent: undefined, testid: 'phone-screen', fill: false, onBack: undefined },
)

const router = useRouter()

function back(): void {
  if (props.onBack) {
    props.onBack()
    return
  }
  const previous = (host.history.state as { back?: string | null } | null)?.back
  if (previous && previous.startsWith(`${CONSOLE_BASE}/`)) router.back()
  else if (props.parent) void router.push(props.parent)
}
</script>

<style scoped>
.phone-screen {
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  overflow-x: hidden;
  overflow-y: auto;
}

.phone-screen__column {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: 100%;
  max-width: 600px;
  min-height: 100%;
  margin: 0 auto;
  box-sizing: border-box;
  padding: var(--space-4) var(--space-4) calc(var(--space-8) + var(--velo-safe-bottom));
}

.phone-screen--fill {
  overflow: hidden;
}

.phone-screen--fill .phone-screen__column {
  height: 100%;
  min-height: 0;
  padding-bottom: var(--velo-safe-bottom);
}

.phone-screen__top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  min-height: var(--velo-size-44);
}

.phone-screen__title {
  flex: 1 1 0;
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: var(--velo-fs-22);
  font-weight: inherit;
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}
</style>
