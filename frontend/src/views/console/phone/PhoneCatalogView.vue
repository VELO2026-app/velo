<!--
  VELO Frontend -- PhoneCatalogView (FE-450)

  The catalog on a phone: add, rename, hide and restore directions, styles,
  topics and service kinds, with the web catalog's own parts, the list of
  directions as pills above the open one. The order of any of them changes on a
  computer only (PM-49), so no order field is here. The tab rides the URL.
-->

<template>
  <PhoneScreen
    :title="t('console.modules.catalog')"
    :parent="{ name: 'console-dashboard' }"
    testid="phone-catalog"
  >
    <VSegment
      compact
      :model-value="tab"
      :options="tabOptions"
      :aria-label="t('console.catalog.tabs.label')"
      @update:model-value="setTab"
    />

    <CatalogTopics v-if="tab === 'topics'" :can-manage="canManage" phone />

    <CatalogServiceKinds v-else-if="tab === 'service-kinds'" :can-manage="canManage" phone />

    <ConsoleLoading v-else-if="loading" data-testid="catalog-loading" />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('console.catalog.loadFailed')"
      :description="t('common.checkConnection')"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <template v-else>
      <CatalogDirectionList
        compact
        :can-manage="canManage"
        :directions="directions"
        :selected-id="selected?.id"
        @select="selectedId = $event"
      />
      <CatalogDirectionPanel
        v-if="selected"
        :key="selected.id"
        :can-manage="canManage"
        :direction="selected"
        phone
      />
    </template>

    <p class="phone-catalog__note">{{ t('console.phone.catalogOrder') }}</p>
  </PhoneScreen>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState, VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import CatalogDirectionList from '@/components/console/content/CatalogDirectionList.vue'
import CatalogDirectionPanel from '@/components/console/content/CatalogDirectionPanel.vue'
import CatalogServiceKinds from '@/components/console/content/CatalogServiceKinds.vue'
import CatalogTopics from '@/components/console/content/CatalogTopics.vue'
import PhoneScreen from '@/components/console/phone/PhoneScreen.vue'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { adminTaxonomyQuery, onFailedRequest } from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { useToast } from '@/composables/useToast'

const toast = useToast()

type CatalogTab = 'directions' | 'topics' | 'service-kinds'
const TABS: readonly [CatalogTab, ...CatalogTab[]] = ['directions', 'topics', 'service-kinds']

const { value: tab, set: setTab } = useUrlChoice('tab', TABS, [])
const tabOptions = computed<SegmentOption[]>(() => [
  { value: 'directions', label: t('console.catalog.tabs.directions') },
  { value: 'topics', label: t('console.catalog.tabs.topics') },
  { value: 'service-kinds', label: t('console.catalog.tabs.serviceKinds') },
])

const { manages } = useConsoleAccess()
const canManage = computed(() => manages('catalog'))

const catalog = useQuery(adminTaxonomyQuery)
const directions = computed(() => catalog.data.value ?? [])
const { loading, failed } = screenQueryState(catalog)
onFailedRequest(catalog, () => {
  if (catalog.data.value !== undefined) toast.error(t('console.catalog.loadFailed'))
})

function retry(): void {
  void catalog.refetch()
}

// The open direction: the one picked, else the first (also after the picked
// one is gone from the answer).
const selectedId = ref<string | null>(null)
const selected = computed(
  () => directions.value.find((d) => d.id === selectedId.value) ?? directions.value[0],
)
</script>

<style scoped>
/* The web tables on a phone: tighter rows, a finger's targets, and a row
   being edited gives the name a line of its own. */
:deep(.console-table__row) {
  gap: var(--space-2);
  padding-inline: var(--space-1);
}

:deep(.console-table__row:has(.v-input)) {
  flex-wrap: wrap;
  justify-content: flex-end;
  padding-block: var(--space-2);
}

:deep(.console-table__row:has(.v-input) > .console-table__cell:first-child) {
  flex-basis: 100%;
}

/* The one-line "add" form gives the field a line of its own too. */
:deep(.console-add-row) {
  flex-wrap: wrap;
  justify-content: flex-end;
}

:deep(.console-card .console-add-row > .v-input) {
  flex-basis: 100%;
}

:deep(.catalog-styles__icon),
:deep(.catalog-topics__icon),
:deep(.catalog-service-kinds__icon) {
  width: var(--velo-size-44);
  height: var(--velo-size-44);
}

.phone-catalog__note {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
