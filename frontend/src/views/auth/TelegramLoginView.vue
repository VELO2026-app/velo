<!--
  VELO Frontend -- Login screen outside Telegram (Standalone phase 3)

  The ONLY way into the app from a browser or the home-screen app: the
  sign-in CTA (i18n:auth.loginCta) -> Telegram's page (the person confirms in Telegram) ->
  back to RETURN_PATH, where useAuth.ts finishes the sign-in on a fresh page
  load. The account is the one the Mini App uses for this Telegram account;
  a new person gets one on the first sign-in.

  What the screen says comes from loginNotice: why the last attempt did not
  get in (useAuth.ts, LoginNotice), worded here as a phrase -- never an error
  code. Pressing the button again clears it. The sign-in carries the address
  the person was on (loginDestination), so it ends there, not on the role's zone.

  Same look as TelegramStubView (01_Welcome.png): logo, title, pill button.

  FE-282: while the instance option login_email is on, a second way in sits
  under the button -- i18n:auth.email.choose swaps the Telegram block for the
  email sign-in (EmailLoginForm), and i18n:auth.loginCta swaps it back. From
  the email sign-in i18n:auth.email.register opens the sign-up
  (EmailRegisterForm) and i18n:auth.email.forgot the password reset
  (EmailResetForm). A sign-up already started is kept while the person looks
  at the email sign-in (FE-289); going to Telegram ends it, and the reset is
  always a new one. With the option off the screen is the Telegram one alone.

  FE-195: the sign-up's documents take the whole screen: the logo, the name and
  the switches stand aside until the person goes on or back.
-->

<template>
  <div
    class="login velo-kbd-scroll"
    :class="{ 'login--documents': documentsOpen }"
    data-testid="login"
  >
    <template v-if="!documentsOpen">
      <div class="login__logo">
        <VeloLogo :size="way === 'telegram' ? 120 : 72" />
      </div>
      <h1 class="login__title">{{ t('common.brandName') }}</h1>
    </template>
    <template v-if="way === 'telegram'">
      <p class="login__message">{{ t('auth.tagline1') }}<br />{{ t('auth.tagline2') }}</p>
      <button type="button" class="login__button" :disabled="starting" @click="onLogin">
        {{ starting ? t('auth.loginOpening') : t('auth.loginCta') }}
      </button>
      <p v-if="notice" class="login__notice" role="alert">{{ notice }}</p>
      <p v-else class="login__hint">{{ t('auth.sameAccount') }}</p>
    </template>
    <!-- FE-289: a started sign-up survives a look at the email sign-in -- a
         new start costs one of the four codes an hour. Only the sign-up: the
         sign-in keeps nothing (its password goes with it), a reset that has
         ended has nothing to come back to (its "password changed" step would
         come back instead of a new reset), and a way to Telegram ends it all:
         that block is outside this cache. -->
    <KeepAlive v-else include="EmailRegisterForm">
      <EmailLoginForm v-if="way === 'email'" :initial-address="resetAddress" />
      <EmailRegisterForm v-else-if="way === 'register'" @documents="documentsOpen = $event" />
      <EmailResetForm v-else @sign-in="onResetDone" />
    </KeepAlive>
    <div v-if="emailOn && !documentsOpen" class="login__switches">
      <button
        v-for="target in switches"
        :key="target"
        type="button"
        class="login__switch"
        @click="way = target"
      >
        {{ SWITCH_LABEL[target] }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, defineAsyncComponent, ref } from 'vue'
import { VeloLogo } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { isOptionEnabled } from '@/platform/instance'
import { usePageRestored } from '@/composables/usePageRestored'
import {
  loginDestination,
  loginNotice,
  loginNoticeFor,
  type LoginNotice,
} from '@/composables/useAuth'

// FE-282: the email forms load on the first switch to them -- most people
// sign in with Telegram, and the login screen is in the startup bundle (and
// so in the PWA precache, src/pwa/precache-shell.ts); the forms are not.
const EmailLoginForm = defineAsyncComponent(() => import('./EmailLoginForm.vue'))
const EmailRegisterForm = defineAsyncComponent(() => import('./EmailRegisterForm.vue'))
const EmailResetForm = defineAsyncComponent(() => import('./EmailResetForm.vue'))

// tz-i18n: phrases resolve per notice code from auth.notice.*.
const PHRASES: Record<LoginNotice, string> = {
  get cancelled(): string {
    return t('auth.notice.cancelled')
  },
  get foreign(): string {
    return t('auth.notice.foreign')
  },
  get expired(): string {
    return t('auth.notice.expired')
  },
  get telegram_failed(): string {
    return t('auth.notice.telegram_failed')
  },
  get deactivated(): string {
    return t('auth.notice.deactivated')
  },
  get rate_limited(): string {
    return t('auth.notice.rate_limited')
  },
  get unavailable(): string {
    return t('auth.notice.unavailable')
  },
  get network(): string {
    return t('auth.notice.network')
  },
}

const authStore = useAuthStore()
const starting = ref(false)
// FE-282: the email way in exists only on an instance that turns it on.
const emailOn = isOptionEnabled('login_email')
type Way = 'telegram' | 'email' | 'register' | 'reset'
const way = ref<Way>('telegram')
// The sign-up is on its documents step (FE-195).
const documentsOpen = ref(false)
// The address a finished password reset hands to the email sign-in.
const resetAddress = ref('')

/** The label of the switch to each way in (tz-i18n: resolved per read). */
const SWITCH_LABEL: Record<Way, string> = {
  get telegram(): string {
    return t('auth.loginCta')
  },
  get email(): string {
    return t('auth.email.choose')
  },
  get register(): string {
    return t('auth.email.register')
  },
  get reset(): string {
    return t('auth.email.forgot')
  },
}

/** The switches under each way: the email sign-in leads to the sign-up. */
const SWITCHES: Record<Way, readonly Way[]> = {
  telegram: ['email'],
  email: ['reset', 'register', 'telegram'],
  register: ['email', 'telegram'],
  reset: ['email', 'telegram'],
}
const switches = computed(() => SWITCHES[way.value])

/** A reset is done: the email sign-in, with the address filled in. */
function onResetDone(address: string): void {
  resetAddress.value = address
  way.value = 'email'
}
const notice = computed(() => (loginNotice.value ? PHRASES[loginNotice.value] : null))

// The browser's Back from Telegram may restore this page from its cache with
// the button still waiting for a page that did not go (usePageRestored).
usePageRestored(() => {
  starting.value = false
})

async function onLogin(): Promise<void> {
  loginNotice.value = null
  starting.value = true
  try {
    // Leaves the page for Telegram on success; the button stays disabled
    // until the browser navigates away.
    await authStore.startBrowserLogin(loginDestination.value)
  } catch (error) {
    loginNotice.value = loginNoticeFor(error)
    starting.value = false
  }
}
</script>

<style scoped>
.login {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  /* Fill AppFrame's content area (it owns viewport height + safe-area once,
     app-wide). A fresh 100dvh here double-applies and makes content jump. */
  min-height: 100%;
  /* ROOT-LOCK: own the scroll (html/body/#app no longer absorb overflow). */
  overflow-y: auto;
  padding: var(--space-5);
  background: transparent;
  text-align: center;
}

/* A screen of its own, from the top: the step holds its button at the bottom. */
.login--documents {
  align-items: stretch;
  justify-content: flex-start;
}

.login__logo {
  margin-bottom: var(--space-2);
}

.login__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-48);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0 0 var(--space-4) 0;
}

.login__message {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-secondary);
  margin: 0 0 var(--space-8) 0;
  max-width: 280px;
  line-height: 1.5;
}

.login__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  max-width: var(--velo-content-width);
  height: var(--velo-size-50);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  border-radius: var(--radius-full);
  border: 1px solid var(--velo-glass-border);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
  box-shadow: var(--velo-shadow-glow);
  background: var(--velo-primary);
  color: var(--velo-white);
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

.login__button:hover {
  opacity: 0.9;
}

.login__button:disabled {
  opacity: 0.6;
  cursor: default;
}

.login__notice,
.login__hint {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  margin: var(--space-4) 0 0 0;
  max-width: 280px;
  line-height: 1.4;
}

.login__notice {
  color: var(--velo-text-primary);
}

.login__hint {
  color: var(--velo-text-muted);
}

/* FE-282: the switches between the ways in -- text buttons, not more pills,
   so each block keeps one call to action. */
.login__switches {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-1);
  margin: var(--space-6) 0 0 0;
}

.login__switch {
  padding: var(--space-2) var(--space-3);
  border: none;
  background: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}
</style>
