<!--
  VELO Frontend -- "/open/<value>" (FE-287)

  The browser door of a notification e-mail's "Open" button. The router guard
  (openLinkGuard) sends a signed-in person on before this screen is made; it
  stays for two cases:
    - a value that is no link: the "no such link" screen below, with a way home;
    - a person who was signed out when the address opened: the sign-in screen
      was up and the address stayed, so the guard did not run again after the
      sign-in. This screen resolves it the same way, once the person is in.
-->

<template>
  <div
    v-if="destination === null"
    class="open-link velo-kbd-scroll"
    data-testid="open-link-missing"
  >
    <IconLink :size="64" class="open-link__icon" />
    <h1 class="open-link__title">{{ t('auth.openLinkMissing.title') }}</h1>
    <p class="open-link__text">{{ t('auth.openLinkMissing.text') }}</p>
    <button class="open-link__btn" @click="router.push('/')">{{ t('common.backHome') }}</button>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { t } from '@/locales'
import { IconLink } from '@/components/icons'
import { resolveOpenLink } from '@/router/deepLinks'
import { optionalRouteParam, routeParam } from '@/router/routeParam'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

// The value is read from the route, but a leaving screen sees the NEXT route
// (no `value` any more): keep the last one, or the "no such link" text would
// flash while the redirect below is leaving.
const value = ref(routeParam(route, 'value'))
watch(
  () => optionalRouteParam(route, 'value'),
  (next) => {
    if (next !== null) value.value = next
  },
)

const destination = computed(() => resolveOpenLink(value.value, auth.role))

watch(
  destination,
  (to) => {
    if (to) void router.replace(to)
  },
  { immediate: true },
)
</script>

<style scoped>
.open-link {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  /* Fill AppFrame's stable height — never dvh (collapses on keyboard). Canon §2. */
  min-height: 100%;
  /* ROOT-LOCK: own the scroll (html/body/#app no longer absorb overflow). */
  overflow-y: auto;
  text-align: center;
  padding: var(--space-5);
  background: transparent;
}
.open-link__icon {
  margin-bottom: var(--space-4);
  color: var(--velo-text-muted);
}
.open-link__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin-bottom: var(--space-2);
}
.open-link__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  /* Text on the page itself, as NotFoundView's: on a gradient page the muted
     ink is under 4.5:1 (goodo, 4.29:1). */
  color: var(--velo-text-on-bg-muted);
  margin-bottom: var(--space-5);
}
.open-link__btn {
  padding: var(--space-3) var(--space-5);
  background: var(--velo-primary);
  color: var(--velo-white);
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  border: 1px solid var(--velo-glass-border);
  border-radius: var(--radius-full);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
  box-shadow: var(--velo-shadow-glow);
  cursor: pointer;
  transition: opacity var(--transition-fast);
}
.open-link__btn:hover {
  opacity: 0.9;
}
</style>
