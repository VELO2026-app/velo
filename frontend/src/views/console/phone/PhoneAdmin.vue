<!--
  VELO Frontend -- PhoneAdmin (FE-450)

  The admin on a phone: what ConsoleShell shows where the web console does not
  open (inside Telegram or in a small window). It answers the console's own
  addresses with the operations of PM-49, so a bot's link and a saved address
  work on both. An address outside that list says it is a computer's.

  The counters' failure is told here, once, whichever screen is open: the web
  console's menu does that at a computer.
-->

<template>
  <component :is="screen" :key="screenKey" />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, type Component } from 'vue'
import { useRoute } from 'vue-router'
import { onFailedRequest, useAdminStats } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import PhoneCatalogView from '@/views/console/phone/PhoneCatalogView.vue'
import PhoneElsewhereView from '@/views/console/phone/PhoneElsewhereView.vue'
import PhoneHomeView from '@/views/console/phone/PhoneHomeView.vue'
import PhoneMasterView from '@/views/console/phone/PhoneMasterView.vue'
import PhoneMastersView from '@/views/console/phone/PhoneMastersView.vue'
import PhoneMethodsView from '@/views/console/phone/PhoneMethodsView.vue'
import PhoneSupportView from '@/views/console/phone/PhoneSupportView.vue'

const route = useRoute()
const toast = useToast()

const stats = useAdminStats()
onFailedRequest(stats.query, (error) =>
  toast.error(extractApiError(error, t('storeErrors.admin.dashboard'))),
)

const SCREENS: Partial<Record<string, Component>> = {
  'console-dashboard': PhoneHomeView,
  'console-masters': PhoneMastersView,
  'console-masters-detail': PhoneMasterView,
  'console-catalog': PhoneCatalogView,
  'console-support': PhoneSupportView,
}

const screen = computed<Component>(() => {
  const name = String(route.name ?? '')
  // Of the requests, the method changes alone: complaints are a computer's.
  if (name === 'console-moderation') {
    return route.query.tab === 'methods' ? PhoneMethodsView : PhoneElsewhereView
  }
  return SCREENS[name] ?? PhoneElsewhereView
})
// A master's screen reads its id once: another master is another screen.
const screenKey = computed(() => `${String(route.name)}:${String(route.params.id ?? '')}`)
</script>
