<!--
=============================================================================
VELO Frontend -- the master's link into his students (FE-443, BE-370)
=============================================================================

Landing for the students__<token> deeplink (route /students/join/:token,
standalone -- outside the shells, like /groups/join/:token). The link is
reusable and the join is idempotent, so the screen joins on mount.

Unlike the group landing it does not toast and leave: the person must see whom
they were added to (owner, call of 14.12). A new person gets here after
onboarding -- App.vue mounts the RouterView only then.

No mock exists for this screen: DS language, the state machine of GroupJoinView.
  joined           -> whose student, then the master's page or home
  403 (restricted) -> honest refusal, no retry
  404 / 422        -> the link does not work, no retry
  409 own_invite   -> the master opened their own link
  anything else    -> transient, offer a retry
=============================================================================
-->

<template>
  <div class="student-join">
    <div class="student-join__content velo-kbd-scroll">
      <!-- Joining -->
      <template v-if="joining">
        <VLoader size="lg" />
        <p class="student-join__subtitle">
          {{ t('common.inviteChecking') }}
        </p>
      </template>

      <!-- Whose student the person is now. The name stands on its own line: it
           arrives in the nominative, a sentence around it would not agree. -->
      <template v-else-if="joined">
        <h2 class="student-join__title">{{ t('masterScreens.studentJoin.title') }}</h2>
        <p class="student-join__name">{{ joined.master_name }}</p>
        <div class="student-join__actions">
          <VButton variant="primary" block @click="openMaster(joined.master_id)">{{
            t('masterScreens.studentJoin.schedule')
          }}</VButton>
          <VButton variant="outline" block @click="router.replace({ name: 'root' })">{{
            t('common.backHome')
          }}</VButton>
        </div>
      </template>

      <!-- Transient (network/timeout) -- offer a retry, not a dead-link verdict. -->
      <template v-else-if="transientError">
        <h2 class="student-join__title">
          {{ t('common.inviteCheckFailed') }}
        </h2>
        <p class="student-join__subtitle">
          {{ t('common.connProblem') }}
        </p>
        <div class="student-join__actions">
          <VButton variant="primary" block @click="join">{{ t('common.retry') }}</VButton>
        </div>
      </template>

      <template v-else-if="refusal">
        <h2 class="student-join__title">{{ refusal.title }}</h2>
        <p class="student-join__subtitle">{{ refusal.text }}</p>
        <div class="student-join__actions">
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
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routeParam } from '@/router/routeParam'
import { joinStudentInvite } from '@/api/masters'
import { ApiResponseError } from '@/api/client'
import type { JoinStudentInviteResponse } from '@/api/types'
import { VButton, VLoader } from '@/components/ui'

const route = useRoute()
const router = useRouter()

const joining = ref(true)
const transientError = ref(false)
const joined = ref<JoinStudentInviteResponse | null>(null)
const refusal = ref<{ title: string; text: string } | null>(null)

/** The words for a final answer of the backend, or null for a transient failure. */
function refusalFor(error: unknown): { title: string; text: string } | null {
  if (!(error instanceof ApiResponseError)) return null
  if (error.status === 403) {
    return {
      title: t('masterScreens.studentJoin.restricted.title'),
      text: t('masterScreens.studentJoin.restricted.text'),
    }
  }
  // 422: a token of another form, typed or cut by hand.
  if (error.status === 404 || error.status === 422) {
    return {
      title: t('masterScreens.studentJoin.invalid.title'),
      text: t('masterScreens.studentJoin.invalid.text'),
    }
  }
  if (error.code === 'own_invite') {
    return {
      title: t('masterScreens.studentJoin.own.title'),
      text: t('masterScreens.studentJoin.own.text'),
    }
  }
  return null
}

async function join(): Promise<void> {
  joining.value = true
  transientError.value = false
  try {
    joined.value = await joinStudentInvite(routeParam(route, 'token'))
  } catch (e) {
    refusal.value = refusalFor(e)
    transientError.value = refusal.value === null
  } finally {
    joining.value = false
  }
}

// A Mini App opened by a link has no history: the role's start screen goes
// under the master's page, so its back button leads somewhere.
async function openMaster(id: string): Promise<void> {
  await router.replace({ name: 'root' })
  await router.push({ name: 'user-master-public', params: { id } })
}

onMounted(join)
</script>

<style scoped>
.student-join {
  /* Fill AppFrame's stable height — never dvh/vh (collapse on keyboard). Canon §2. */
  min-height: 100%;
  background: transparent;
  display: flex;
  flex-direction: column;
}

.student-join__content {
  flex: 1;
  /* ROOT-LOCK: own the scroll (html/body/#app no longer absorb overflow). */
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  /* Standalone route (outside MobileLayout) — apply the screen rail directly
     so content matches the app's 24px rail (WS-1); clear the home indicator
     (--velo-safe-bottom, global.css; FE-240). */
  padding: var(--space-8) var(--velo-rail-pad-x) calc(var(--space-5) + var(--velo-safe-bottom));
  gap: var(--space-4);
}

.student-join__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  color: var(--velo-text-primary);
  text-align: center;
  -webkit-text-stroke: var(--velo-text-stroke-strong) var(--velo-text-primary);
}

.student-join__name {
  font-family: var(--font-body);
  font-size: var(--velo-fs-24);
  color: var(--velo-text-primary);
  text-align: center;
  margin: 0;
  max-width: 100%;
  /* A name with no break wraps inside the screen instead of panning it (FE-352). */
  overflow-wrap: anywhere;
}

.student-join__subtitle {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-secondary);
  text-align: center;
  max-width: var(--velo-content-width-narrow);
  line-height: 1.5;
  margin: 0;
}

.student-join__actions {
  width: 100%;
  max-width: var(--velo-content-width-narrow);
  margin-top: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
</style>
