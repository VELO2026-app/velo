<!--
  VELO Frontend -- PhoneSupportView (FE-450)

  Support on a phone: the open tickets and the ones this admin holds, then one
  ticket at a time (take it, answer, close it with a status), with the web
  screen's own list and conversation. Closed tickets and the statistics stay
  on a computer. A bot's message notification opens its ticket here
  (`?ticket=`). With a ticket open, back returns to the list.
-->

<template>
  <PhoneScreen
    :title="t('console.modules.support')"
    :parent="{ name: 'console-dashboard' }"
    :on-back="ticket.urlId.value ? ticket.clear : undefined"
    :fill="ticket.urlId.value === null"
    testid="phone-support"
  >
    <VSegment v-if="ticket.urlId.value === null" v-model="tabModel" compact :options="tabOptions" />
    <TicketsPanel :scope="tab" phone />
  </PhoneScreen>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { VSegment } from '@/components/ui'
import PhoneScreen from '@/components/console/phone/PhoneScreen.vue'
import TicketsPanel from '@/components/console/requests/TicketsPanel.vue'
import { TICKET_FILTER_PARAMS } from '@/components/console/requests/ticketFilters'
import { useSupportTabLabel } from '@/components/console/requests/useSupportTabLabel'
import { useUrlSelection } from '@/composables/console/useUrlSelection'
import { useUrlTab } from '@/composables/console/useUrlTab'

// The filters stay when the tab changes, as on the web screen.
const { tab, tabModel } = useUrlTab(['open', 'mine'], TICKET_FILTER_PARAMS)
const ticket = useUrlSelection('ticket')

const tabLabel = useSupportTabLabel()
const tabOptions = computed(() => [
  { value: 'open', label: tabLabel('open', t('console.support.tabs.open')) },
  { value: 'mine', label: tabLabel('mine', t('console.support.tabs.mine')) },
])
</script>

<style scoped>
/* A finger's target: the web list's filter pills are a mouse's. */
:deep(.request-chip--filter) {
  min-height: var(--velo-size-44);
}

/* And the text-link "refresh" under the conversation. */
:deep(.ticket-detail__link) {
  min-height: var(--velo-size-44);
  padding-inline: var(--space-3);
}
</style>
