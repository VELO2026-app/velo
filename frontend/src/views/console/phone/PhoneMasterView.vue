<!--
  VELO Frontend -- PhoneMasterView (FE-450)

  One master on a phone: who it is, the education documents (to look at), the questionnaire with the methods and the
  topics (read only: editing stays on a computer), and what a phone decides --
  approve or reject a pending application (MasterReviewCard), revoke a verified
  master's status (MasterRightsCard, with the preview of what stays behind).
  A bot's application notification opens this screen.

  A verdict leaves for the "under review" list, the queue the admin works
  through; a revoke stays and the card shows the new status. A role that only
  views Masters (demo builds) reads the card and changes nothing.
-->

<template>
  <PhoneScreen
    class="phone-master"
    :title="master ? masterDisplayName(master) : t('console.modules.masters')"
    :parent="{ name: 'console-masters' }"
    testid="phone-master"
  >
    <div v-if="loading" class="phone-master__state"><VLoader size="lg" /></div>

    <!-- A failed load is told with a retry; a missing master is a dead end of its own. -->
    <VEmptyState
      v-else-if="notFound"
      icon="notfound"
      :title="t('adminScreens.adminMasterReview.notFound')"
      :description="t('adminScreens.adminMasterReview.notFoundHint')"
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

    <template v-else-if="master">
      <ConsoleCard>
        <div class="phone-master__summary">
          <PersonCell
            :name="masterDisplayName(master)"
            :url="master.avatar_url"
            :sub="accountLines(master.telegram_id, master.account_email)"
          />
          <ConsoleBadge :tone="masterStatusTone(master.master_status)">{{
            masterStatusLabel(master.master_status)
          }}</ConsoleBadge>
        </div>
        <div v-if="chips.length" class="phone-master__chips">
          <ConsoleBadge
            v-for="(chip, i) in chips"
            :key="`${chip.label}-${i}`"
            :tone="chip.muted ? 'muted' : 'info'"
          >
            {{ chip.label }}
          </ConsoleBadge>
        </div>
        <p v-else class="phone-master__muted">
          {{ t('adminScreens.adminMasters.directionsMissing') }}
        </p>
      </ConsoleCard>

      <MasterDocumentsCard :master="master" readonly />
      <MasterProfileForm :master="master" readonly />
      <MasterTopicsCard :master="master" readonly />

      <MasterReviewCard v-if="isPending && canManage" :master="master" @decided="toQueue" />
      <ConsoleCard v-else-if="!isVerified" :title="t('console.masters.detail.review')">
        <p v-if="isPending" class="phone-master__muted">
          {{ t('console.masters.detail.reviewViewOnly') }}
        </p>
        <p v-else class="phone-master__muted">
          {{ t('adminScreens.adminMasterReview.alreadyProcessed')
          }}<strong>{{ masterStatusLabel(master.master_status) }}</strong>
        </p>
      </ConsoleCard>
      <MasterRightsCard v-else-if="canManage" :master="master" revoke-only />
    </template>
  </PhoneScreen>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState, VLoader } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import MasterDocumentsCard from '@/components/console/people/MasterDocumentsCard.vue'
import MasterProfileForm from '@/components/console/people/MasterProfileForm.vue'
import MasterReviewCard from '@/components/console/people/MasterReviewCard.vue'
import MasterRightsCard from '@/components/console/people/MasterRightsCard.vue'
import MasterTopicsCard from '@/components/console/people/MasterTopicsCard.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import {
  accountLines,
  masterStatusLabel,
  masterStatusTone,
  methodChips,
} from '@/components/console/people/peopleTable'
import PhoneScreen from '@/components/console/phone/PhoneScreen.vue'
import { ApiResponseError } from '@/api/client'
import { adminMasterQuery, onFailedRequest } from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { routeParam } from '@/router/routeParam'
import { masterDisplayName } from '@/utils/adminHelpers'

const route = useRoute()
const router = useRouter()
const toast = useToast()

const masterId = routeParam(route, 'id')
const query = useQuery(() => adminMasterQuery(masterId))
const { loading, failed } = screenQueryState(query)
const master = computed(() => query.data.value ?? null)

const { manages } = useConsoleAccess()
const canManage = computed(() => manages('masters'))

const notFound = computed(
  () =>
    failed.value &&
    query.error.value instanceof ApiResponseError &&
    query.error.value.status === 404,
)
const errorText = computed(() =>
  extractApiError(query.error.value, t('adminScreens.adminMasterReview.dataLoadError')),
)
// A refresh failing on top of a card already shown stays a toast.
onFailedRequest(query, (e) => {
  if (master.value !== null) {
    toast.error(extractApiError(e, t('adminScreens.adminMasterReview.dataLoadError')))
  }
})

const isPending = computed(() => master.value?.master_status === 'pending')
const isVerified = computed(() => master.value?.master_status === 'verified')
const chips = computed(() => (master.value ? methodChips(master.value) : []))

/** After a verdict: the "under review" tab, the next application in the queue. */
function toQueue(): void {
  void router.push({ name: 'console-masters', query: { tab: 'pending' } })
}
</script>

<style scoped>
.phone-master__state {
  display: flex;
  justify-content: center;
  padding: var(--space-10) 0;
}

.phone-master__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.phone-master__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.phone-master__muted {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

/* A phone has no room for the questionnaire's caption column: caption above value. */
.phone-master :deep(.field-row) {
  flex-direction: column;
  gap: 0;
}

.phone-master :deep(.field-row__label) {
  flex-basis: auto;
}

.phone-master :deep(.field-row__body) {
  align-self: stretch;
}
</style>
