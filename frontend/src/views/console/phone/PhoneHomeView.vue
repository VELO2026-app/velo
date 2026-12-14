<!--
  VELO Frontend -- PhoneHomeView (FE-450)

  The home of the admin on a phone: what waits for the admin (master
  applications, method changes, open tickets -- a tap opens the queue), the
  invite of a master, the sections that work on a phone, and the rest, which
  stays on a computer: its link, the mode switches (FE-415) and sign-out.

  The list of operations is PM-49. A module the admin's role may not open is
  not offered (demo builds, FE-270).
-->

<template>
  <PhoneScreen :title="t('console.phone.title')" testid="phone-home">
    <ConsoleCard :title="t('console.dashboard.attention.title')">
      <div v-if="failed" class="phone-home__failed" role="alert">
        <span>{{ t('console.dashboard.attention.loadFailed') }}</span>
        <VButton size="sm" variant="outline" data-testid="phone-counters-retry" @click="reload">{{
          t('common.retry')
        }}</VButton>
      </div>
      <AttentionQueues :queues="queues" />
    </ConsoleCard>

    <VButton
      v-if="manages('masters')"
      variant="primary"
      block
      data-testid="phone-invite"
      @click="inviteOpen = true"
    >
      {{ t('console.masters.invite') }}
    </VButton>

    <nav v-if="sections.length" :aria-label="t('console.navLabel')">
      <ConsoleCard flush>
        <RouterLink
          v-for="section in sections"
          :key="section.key"
          class="phone-home__section"
          :to="{ name: consoleRouteName(section.key) }"
          :data-testid="`phone-section-${section.key}`"
        >
          <component :is="section.icon" :size="20" aria-hidden="true" />
          <span class="phone-home__section-name">{{ t(`console.modules.${section.key}`) }}</span>
          <IconArrowRight :size="20" aria-hidden="true" />
        </RouterLink>
      </ConsoleCard>
    </nav>

    <ConsoleCard :title="t('console.phone.restTitle')">
      <p class="phone-home__rest">{{ t('console.phone.rest') }}</p>
      <PhoneActions />
    </ConsoleCard>

    <MasterInviteModal :open="inviteOpen" shareable @close="inviteOpen = false" />
  </PhoneScreen>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { VButton } from '@/components/ui'
import { IconArrowRight } from '@/components/icons'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import AttentionQueues from '@/components/console/overview/AttentionQueues.vue'
import MasterInviteModal from '@/components/console/people/MasterInviteModal.vue'
import PhoneActions from '@/components/console/phone/PhoneActions.vue'
import PhoneScreen from '@/components/console/phone/PhoneScreen.vue'
import { useAttentionQueues } from '@/composables/console/useAttentionQueues'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { consoleRouteName } from '@/utils/console/modules'
import { CONSOLE_ICONS } from '@/utils/console/nav'

const { queues, failed, reload } = useAttentionQueues(['verifications', 'methods', 'tickets'])
const { allows, manages } = useConsoleAccess()
const inviteOpen = ref(false)

// The sections that work on a phone, with the menu's own icons.
const SECTIONS = ['masters', 'support', 'catalog'] as const

const sections = computed(() =>
  SECTIONS.filter((key) => allows(key)).map((key) => ({ key, icon: CONSOLE_ICONS[key] })),
)
</script>

<style scoped>
.phone-home__failed {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.phone-home__section {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: var(--velo-size-44);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--velo-radius-12);
  color: var(--velo-text-primary);
  text-decoration: none;
}

.phone-home__section:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: -2px;
}

.phone-home__section-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--velo-fs-16);
}

.phone-home__rest {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
