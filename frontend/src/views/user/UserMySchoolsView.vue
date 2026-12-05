<!--
  VELO Frontend -- UserMySchoolsView (schools FE-19 / GT P3)

  The my-schools screen (i18n:user.screens.userMySchools.title) for the
  user zone (route /user/my-schools). FE-327: the profile's entry row
  (i18n:user.screens.userProfile.section.account) is gone -- schools have their
  own tab in the dock (SchoolsView, route /user/schools); this screen is the back
  target of the school page (SchoolPageView, listRoute). A FLAT list of GET /schools/mine
  -- the schools I PARTICIPATE in, by join time. FE-93: /mine's curated rows
  are the master list's curator tab (i18n:masterScreens.masterSchools.tab.curator)
  and every management surface
  behind them 403s outside master mode, so this zone lists memberships only
  (a curator switched to user mode reads as an ordinary member). Rows are
  the shared SchoolRow; tap -> the school page in this zone.

  The honest empty state names the only way in: an invite link from a curator
  -- there is no catalogue and no search (v1 non-goal, owner-ruled).
-->

<template>
  <div class="ucg">
    <VHeader
      :title="t('user.screens.userMySchools.title')"
      show-back
      @back="router.push({ name: 'user-profile' })"
    />

    <div class="ucg__content">
      <div v-if="loading" class="ucg__state">
        <VLoader size="lg" />
      </div>

      <VEmptyState
        v-else-if="error"
        icon="warning"
        :title="t('school.loadFailed')"
        :description="t('user.screens.userMySchools.loadFailedHint')"
      >
        <template #action>
          <VButton variant="outline" @click="load">{{ t('common.retry') }}</VButton>
        </template>
      </VEmptyState>

      <VEmptyState
        v-else-if="!schools.length"
        icon="group"
        :title="t('user.screens.userMySchools.empty.title')"
        :description="t('user.screens.userMySchools.empty.text')"
      />

      <template v-else>
        <SchoolRow
          v-for="school in schools"
          :key="school.id"
          :school="school"
          @open="router.push({ name: 'user-school', params: { id: $event } })"
        />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { getMySchools } from '@/api/schools'
import type { SchoolMineItem } from '@/api/types'
import SchoolRow from '@/components/shared/SchoolRow.vue'
import { VButton, VEmptyState, VLoader } from '@/components/ui'
import VHeader from '@/components/layout/VHeader.vue'

const router = useRouter()

const loading = ref(true)
const error = ref(false)
const schools = ref<SchoolMineItem[]>([])

async function load(): Promise<void> {
  loading.value = true
  error.value = false
  try {
    const res = await getMySchools()
    // FE-93: this zone lists the schools I PARTICIPATE in -- the curated
    // rows /mine still returns (relation is role-independent) are the
    // master list's curator tab (i18n:masterScreens.masterSchools.tab.curator).
    schools.value = res.items.filter((school) => school.relation !== 'curator')
  } catch {
    error.value = true
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<style scoped>
.ucg {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.ucg__content {
  flex: 1;
  padding: var(--space-2) 0 var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.ucg__state {
  display: flex;
  justify-content: center;
  padding: var(--space-6) 0;
}
</style>
