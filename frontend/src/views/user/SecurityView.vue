<!--
  VELO Frontend -- SecurityView (FE-281): sign-in and security

  The screen of the person's ways into the account
  (i18n:user.screens.security.title), reached from the profile hub while the
  instance option login_email is on (the route carries meta.option, so with
  the option off the guard sends a visit to the 404 screen, and the hub rows
  are not drawn). One column of blocks, each its own file in views/user/security/:

    1. SecurityEmailBlock    -- add, change, remove the address (code from a letter);
    2. SecurityPasswordBlock -- set the first password, change it;
    3. SecurityTelegramBlock -- link Telegram (from a browser), unlink it.

  WHERE THE NEXT BLOCKS GO (FE-286: live sessions, notification channels):
  below the list above, each a SecurityBlock-framed component of its own, so
  this file only gains a line per block.

  The same screen serves both zones: /user/profile/security (user-security)
  and /master/profile/security (master-security), as the edit-profile and
  timezone screens do. It reads the account from the auth store and fetches
  nothing on open.
-->

<template>
  <div class="security">
    <VHeader :title="t('user.screens.security.title')" show-back @back="router.back()" />
    <div class="security__content">
      <SecurityEmailBlock />
      <SecurityPasswordBlock />
      <SecurityTelegramBlock />
    </div>
  </div>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router'
import { t } from '@/locales'
import { VHeader } from '@/components/layout'
import SecurityEmailBlock from './security/SecurityEmailBlock.vue'
import SecurityPasswordBlock from './security/SecurityPasswordBlock.vue'
import SecurityTelegramBlock from './security/SecurityTelegramBlock.vue'

const router = useRouter()
</script>

<style scoped>
.security {
  display: flex;
  flex-direction: column;
  margin: calc(-1 * var(--space-4));
}

.security__content {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: 0 var(--space-4) var(--space-4);
}
</style>
