<!--
  VELO Frontend -- ConsoleInstanceSettingsView (FE-436)

  The Settings module of a normal build: the instance alone -- the values the
  admin changes on the fly and what the instance was rolled out with. The
  roles, the team and the journal have no source outside a demo build
  (ConsoleSettingsView.vue), so there are no tabs and every admin may change
  the values: the server knows one admin role.
-->

<template>
  <ConsolePage
    :title="t('console.modules.settings')"
    :crumbs="t('console.groups.system')"
    testid="console-settings"
  >
    <InstancePanel can-manage />
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import ConsolePage from '@/components/console/ConsolePage.vue'
import InstancePanel from '@/components/console/settings/InstancePanel.vue'
</script>
