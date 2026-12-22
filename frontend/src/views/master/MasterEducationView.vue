<!--
  VELO Frontend -- MasterEducationView (FE-405, BE-137)

  The master's education documents, reached from the settings of the profile
  hub: what each is and whether an admin has checked it; a tap opens the scan.
  Read only: a document sent with the application is changed through support,
  and the link below the list leads there.

  The sentence on top says what the statuses mean for the master: nothing
  sent, everything on review, everything checked, or some of each. What a
  client sees is the instance's own rule (setting `education_documents_public`,
  which the app is not told), so the words are the brand package's.

  Route: /master/profile/education (master-education, hideTabBar).
-->

<template>
  <div class="master-education">
    <VHeader
      :title="t('masterScreens.masterProfile.settings')"
      show-back
      @back="backOrHome(router, 'master-dashboard')"
    />

    <div class="master-education__content">
      <h2 class="master-education__title velo-type-heading">{{ t('education.title') }}</h2>

      <div v-if="loading" class="master-education__loader"><VLoader size="lg" /></div>
      <LoadErrorState v-else-if="failed" @retry="retry" />

      <template v-else-if="documents">
        <VCard class="master-education__card">
          <p class="master-education__hint velo-type-body">{{ hint }}</p>
        </VCard>

        <VCard class="master-education__card">
          <h3 class="master-education__title velo-type-heading">{{ t('education.mine.list') }}</h3>
          <p v-if="!documents.length" class="master-education__hint velo-type-body">
            {{ t('education.mine.none') }}
          </p>
          <EducationDocumentRow
            v-for="doc in documents"
            :key="doc.id"
            :document="doc"
            :status="doc.status"
            @open="viewing = doc.id"
          />
        </VCard>

        <LoadErrorState v-if="refreshFailed" @retry="retry" />

        <button type="button" class="master-education__support" @click="toSupport">
          {{ t('education.mine.support') }}
        </button>

        <DocumentViewer v-model="viewing" :documents="documents" :load="getMyDocumentFile" />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { getMyDocumentFile } from '@/api/masters'
import { VHeader } from '@/components/layout'
import DocumentViewer from '@/components/shared/DocumentViewer.vue'
import EducationDocumentRow from '@/components/shared/EducationDocumentRow.vue'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import { VCard, VLoader } from '@/components/ui'
import { useSentDocuments } from '@/composables/queries/educationDocuments'
import { t } from '@/locales'
import { backOrHome } from '@/router/backOrHome'

const router = useRouter()
const { documents, loading, failed, refreshFailed, retry } = useSentDocuments()

/** The document open in the viewer. */
const viewing = ref<string | null>(null)

const hint = computed(() => {
  const all = documents.value ?? []
  const verified = all.filter((doc) => doc.status === 'verified').length
  if (!all.length) return t('education.mine.hint.none')
  if (!verified) return t('education.mine.hint.review')
  return verified === all.length
    ? t('education.mine.hint.verified')
    : t('education.mine.hint.partial')
})

function toSupport(): void {
  void router.push({ name: 'master-support' })
}
</script>

<style scoped>
.master-education {
  display: flex;
  flex-direction: column;
  margin: calc(-1 * var(--space-4));
}

.master-education__content {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: 0 var(--space-4) var(--space-4);
}

/* The sizes and weights are the text roles' (velo-type-heading, velo-type-body). */
.master-education__title {
  margin: 0;
  color: var(--velo-text-primary);
}

.master-education__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-10) 0;
}

.master-education__card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.master-education__hint {
  margin: 0;
  color: var(--velo-text-secondary);
}

.master-education__support {
  align-self: center;
  min-height: var(--velo-size-44);
  border: 0;
  background: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  cursor: pointer;
}
</style>
