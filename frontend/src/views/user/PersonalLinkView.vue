<!--
=============================================================================
VELO Frontend -- the one-time link of a one-on-one session (FE-446, BE-368)
=============================================================================

Landing for the personal__<token> deeplink (route /one-on-one/:token,
standalone -- outside the shells, like /students/join/:token). It opens the
link on mount and goes on to the practice screen, where the person asks to be
booked. The first signed-in person who opens the link spends it, so a new
person spends it after onboarding: App.vue mounts the RouterView only then.

No mock exists for this screen: DS language, the state machine of
views/master/StudentJoinView.
  opened                -> the practice screen
  409 link_used         -> someone spent it, or the master issued a newer one
  404 / 422             -> the link does not work
  409 own_link          -> the master opened their own link
  409 practice_not_open -> it has started or was cancelled
  403 blocked           -> the master or the school restricted the person
  anything else         -> transient, offer a retry
=============================================================================
-->

<template>
  <div class="personal-link">
    <div class="personal-link__content velo-kbd-scroll">
      <!-- Opening; it stays up until the practice screen takes over. -->
      <template v-if="opening">
        <VLoader size="lg" />
        <p class="personal-link__subtitle">
          {{ t('common.inviteChecking') }}
        </p>
      </template>

      <!-- Transient (network/timeout) -- offer a retry, not a dead-link verdict. -->
      <template v-else-if="transientError">
        <h2 class="personal-link__title">
          {{ t('common.inviteCheckFailed') }}
        </h2>
        <p class="personal-link__subtitle">
          {{ t('common.connProblem') }}
        </p>
        <div class="personal-link__actions">
          <VButton variant="primary" block @click="open">{{ t('common.retry') }}</VButton>
        </div>
      </template>

      <template v-else-if="refusal">
        <h2 class="personal-link__title">{{ refusal.title }}</h2>
        <p class="personal-link__subtitle">{{ refusal.text }}</p>
        <div class="personal-link__actions">
          <VButton variant="primary" block @click="router.replace({ name: 'root' })">
            {{ t('common.backHome') }}
          </VButton>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routeParam } from '@/router/routeParam'
import { openOneOnOneLink } from '@/api/oneOnOne'
import { ApiResponseError } from '@/api/client'
import { VButton, VLoader } from '@/components/ui'

const route = useRoute()
const router = useRouter()

interface Refusal {
  title: string
  text: string
}

const opening = ref(true)
const transientError = ref(false)
const refusal = ref<Refusal | null>(null)

/** The words for a final answer of the backend, or null for a transient failure. */
function refusalFor(error: unknown): Refusal | null {
  if (!(error instanceof ApiResponseError)) return null
  // 422: a token of another form, typed or cut by hand.
  if (error.status === 404 || error.status === 422) {
    return {
      title: t('user.screens.personalLink.invalid.title'),
      text: t('user.screens.personalLink.invalid.text'),
    }
  }
  if (error.status === 403) {
    return {
      title: t('user.screens.personalLink.restricted.title'),
      text: t('user.screens.personalLink.restricted.text'),
    }
  }
  switch (error.code) {
    case 'link_used':
      return {
        title: t('user.screens.personalLink.used.title'),
        text: t('user.screens.personalLink.used.text'),
      }
    case 'own_link':
      return {
        title: t('user.screens.personalLink.own.title'),
        text: t('user.screens.personalLink.own.text'),
      }
    case 'practice_not_open':
      return {
        title: t('user.screens.personalLink.closed.title'),
        text: t('user.screens.personalLink.closed.text'),
      }
    default:
      return null
  }
}

// The answer of a screen the person has left must not take them anywhere.
let left = false
onBeforeUnmount(() => {
  left = true
})

async function open(): Promise<void> {
  opening.value = true
  transientError.value = false
  try {
    const { practice_id } = await openOneOnOneLink(routeParam(route, 'token'))
    if (left) return
    // Replace: "back" from the practice must not come here and open it again.
    // With no history under it, its own "back" leads home (router/backOrHome).
    await router.replace({ name: 'practice-detail', params: { id: practice_id } })
  } catch (e) {
    refusal.value = refusalFor(e)
    transientError.value = refusal.value === null
    opening.value = false
  }
}

onMounted(open)
</script>

<style scoped>
.personal-link {
  /* Fill AppFrame's stable height — never dvh/vh (collapse on keyboard). Canon §2. */
  min-height: 100%;
  background: transparent;
  display: flex;
  flex-direction: column;
}

.personal-link__content {
  flex: 1;
  /* ROOT-LOCK: own the scroll (html/body/#app no longer absorb overflow). */
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  /* Standalone route (outside MobileLayout) — the screen rail and the home
     indicator, as on the other invitation screens (FE-240). */
  padding: var(--space-8) var(--velo-rail-pad-x) calc(var(--space-5) + var(--velo-safe-bottom));
  gap: var(--space-4);
}

.personal-link__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  color: var(--velo-text-primary);
  text-align: center;
  -webkit-text-stroke: var(--velo-text-stroke-strong) var(--velo-text-primary);
}

.personal-link__subtitle {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-secondary);
  text-align: center;
  max-width: var(--velo-content-width-narrow);
  line-height: 1.5;
  margin: 0;
}

.personal-link__actions {
  width: 100%;
  max-width: var(--velo-content-width-narrow);
  margin-top: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
</style>
