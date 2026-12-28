<!--
  VELO Frontend -- CheckinSentNote (FE-546)

  Stands where the Check-in button was once the check-in is sent and until the
  practice starts (i18n:user.screens.checkin.sentNote). The words are the
  brands' (locales/brand-keys.json).
-->

<template>
  <p class="checkin-sent">{{ t('user.screens.checkin.sentNote') }}</p>
</template>

<script setup lang="ts">
import { t } from '@/locales'
</script>

<style scoped>
.checkin-sent {
  margin: 0;
  /* Centred beside a button (the dashboard's two-column row) and on its own. */
  align-self: center;
  text-align: center;
  color: var(--velo-text-on-bg-muted);
}
</style>
