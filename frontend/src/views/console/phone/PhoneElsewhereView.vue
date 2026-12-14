<!--
  VELO Frontend -- PhoneElsewhereView (FE-450)

  A console address the admin on a phone does not work: finance, analytics,
  users, complaints and the rest of PM-49. It says the section is a
  computer's, gives its link and the ways on (FE-415).
-->

<template>
  <PhoneScreen :title="title" :parent="{ name: 'console-dashboard' }" testid="phone-elsewhere">
    <ConsoleCard>
      <p class="phone-elsewhere__text">{{ t('console.phone.elsewhere') }}</p>
      <PhoneActions />
    </ConsoleCard>
  </PhoneScreen>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import PhoneActions from '@/components/console/phone/PhoneActions.vue'
import PhoneScreen from '@/components/console/phone/PhoneScreen.vue'
import { consoleModuleOf } from '@/utils/console/modules'

const route = useRoute()

const title = computed(() => {
  const module = consoleModuleOf(route.name)
  return module === null ? t('console.phone.title') : t(`console.modules.${module}`)
})
</script>

<style scoped>
.phone-elsewhere__text {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
