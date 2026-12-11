<!--
  VELO Frontend -- ConsoleNotificationsView (FE-428)

  The admin's own notification preferences in the web console: the same switches
  a phone shows (components/shared/NotificationSettings.vue), in one narrow
  column. Not a console module: it is about the signed-in person, so no role
  level closes it and the menu opens it from the account card
  (components/console/ConsoleSidebar.vue).

  It is where the "unsubscribe" link of a mailing letter lands for an admin at a
  computer, which has no user zone (router/guards.ts, userZoneGuard).

  Route: /admin/notifications (name: 'console-notifications')
-->

<template>
  <ConsolePage :title="t('console.notifications.title')" testid="console-notifications">
    <NotificationSettings class="console-notifications" />
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import ConsolePage from '@/components/console/ConsolePage.vue'
import NotificationSettings from '@/components/shared/NotificationSettings.vue'
</script>

<style scoped>
/* A switch stays within sight of its label on a wide screen. */
.console-notifications {
  width: 100%;
  max-width: 640px;
}
</style>
