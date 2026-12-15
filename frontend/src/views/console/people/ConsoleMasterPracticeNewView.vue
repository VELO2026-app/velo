<!--
  VELO Frontend -- ConsoleMasterPracticeNewView (FE-451)

  "Create a practice" for one master (console-masters-new-practice,
  /admin/masters/:id/practice-new), opened from the master's card. Reads the
  master and hands a verified one to the form (PracticeForMasterForm). Says
  why there is no form otherwise: the master is not verified, the card is the
  admin's own (an own practice is created in master mode), the role only views
  Masters, or the read failed.

  A computer's screen: the admin on a phone has no create form (PhoneAdmin
  answers this address with "on a computer").
-->

<template>
  <ConsolePage
    :title="t('masterScreens.createPractice.title')"
    :crumbs="crumbs"
    testid="console-master-practice-new"
  >
    <template #actions>
      <VButton variant="ghost" @click="back">{{ t('console.masters.newPractice.back') }}</VButton>
    </template>

    <div v-if="loading" class="practice-new__state"><VLoader size="lg" /></div>
    <VEmptyState
      v-else-if="notFound"
      icon="notfound"
      :title="t('console.masters.actions.masterNotFound')"
    />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('common.loadError')"
      :description="errorText"
    >
      <VButton size="sm" variant="outline" @click="query.refetch()">{{
        t('common.retry')
      }}</VButton>
    </VEmptyState>
    <VEmptyState v-else-if="blocked" icon="warning" :title="blocked" />
    <PracticeForMasterForm v-else-if="master" :master="master" @master-stale="query.refetch()" />
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState, VLoader } from '@/components/ui'
import ConsolePage from '@/components/console/ConsolePage.vue'
import PracticeForMasterForm from '@/components/console/people/PracticeForMasterForm.vue'
import { ApiResponseError } from '@/api/client'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { adminMasterQuery, onFailedRequest } from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { routeParam } from '@/router/routeParam'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const authStore = useAuthStore()

const masterId = routeParam(route, 'id')
const query = useQuery(() => adminMasterQuery(masterId))
const { loading, failed } = screenQueryState(query)
const master = computed(() => query.data.value ?? null)

const { manages } = useConsoleAccess()

const notFound = computed(
  () =>
    failed.value &&
    query.error.value instanceof ApiResponseError &&
    query.error.value.status === 404,
)
const errorText = computed(() =>
  extractApiError(query.error.value, t('adminScreens.adminMasterReview.dataLoadError')),
)
// A refresh failing on top of a form already shown stays a toast.
onFailedRequest(query, (e) => {
  if (master.value !== null) {
    toast.error(extractApiError(e, t('adminScreens.adminMasterReview.dataLoadError')))
  }
})

/** Why this master gets no form; '' when they do. */
const blocked = computed(() => {
  if (!master.value) return ''
  if (!manages('masters')) return t('console.masters.newPractice.viewOnly')
  if (master.value.id === authStore.user?.id) return t('console.masters.actions.ownProfile')
  if (master.value.master_status !== 'verified') {
    return t('console.masters.newPractice.refusal.notVerified')
  }
  return ''
})

const crumbs = computed(() => `${t('console.groups.people')} · ${t('console.modules.masters')}`)

function back(): void {
  void router.push({ name: 'console-masters-detail', params: { id: masterId } })
}
</script>

<style scoped>
.practice-new__state {
  display: flex;
  justify-content: center;
  padding: var(--space-10) 0;
}
</style>
