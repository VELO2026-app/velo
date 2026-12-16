<!--
  VELO Frontend -- NotificationsView (Profile redesign Screen E; rebuilt T-26)

  The student's notification preferences: the header over the shared block of
  switches, components/shared/NotificationSettings.vue, which says what the rows
  are and why. The web console draws the same block for an admin at a computer
  (FE-428).

  Route: /user/profile/notifications (name: 'user-notifications')
-->

<template>
  <div class="notifications">
    <VHeader
      :title="t('user.screens.notifications.title')"
      show-back
      @back="backOrHome(router, 'user-dashboard')"
    />

    <NotificationSettings class="notifications__content" />
  </div>
</template>

<script setup lang="ts">
import { backOrHome } from '@/router/backOrHome'
import { t } from '@/locales'
import { useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import NotificationSettings from '@/components/shared/NotificationSettings.vue'

const router = useRouter()
</script>

<style scoped>
.notifications {
  display: flex;
  flex-direction: column;
  /* Break out of the layout's content padding so VHeader spans full width. */
  margin: calc(-1 * var(--space-4));
}

.notifications__content {
  padding: 0 var(--space-4) var(--space-8);
}
</style>
