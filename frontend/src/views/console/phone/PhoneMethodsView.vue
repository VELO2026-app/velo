<!--
  VELO Frontend -- PhoneMethodsView (FE-450)

  The method changes on a phone: the queue of the web moderation screen
  (MethodRequestsPanel), which stacks its "now" and "offered" columns at this
  width. Complaints and past decisions stay on a computer.
-->

<template>
  <PhoneScreen
    :title="t('console.moderation.tabs.methods')"
    :parent="{ name: 'console-dashboard' }"
    testid="phone-methods"
  >
    <MethodRequestsPanel />
  </PhoneScreen>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import MethodRequestsPanel from '@/components/console/requests/MethodRequestsPanel.vue'
import PhoneScreen from '@/components/console/phone/PhoneScreen.vue'
</script>
