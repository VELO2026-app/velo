<!--
  VELO Frontend -- ConsoleCatalogView (FE-262, slice 3)

  The catalog module of the web console: the method taxonomy as a master-
  detail. Directions in a list on the left (with the count of their styles,
  hidden ones marked), the open direction on the right: name, order, a
  visibility switch and its styles (create, rename, reorder, hide). Below
  1200 px (the menu is folded, the content is a tablet's) the list becomes a
  row of pills above the open direction instead of a column beside it.

  Data: `GET /admin/taxonomy` (inactive items included), one Colada entry
  (composables/queries/admin.ts). Every write goes through the catalog
  mutations, which refetch it and refresh the taxonomy the rest of the app
  reads (the practice forms, the method pickers). Nothing is deleted: the API
  has no delete, a direction or a style is hidden instead. A role that only
  views the catalog (FE-370) reads it without the controls that write.

  Three tabs: the directions and styles above; the topics a client comes with
  (FE-382, BE-314), a flat list kept by CatalogTopics; and the instance's
  service kinds (FE-396, BE-318 -- how a session is sold: consultation, webinar,
  group therapy, training), a flat list kept by CatalogServiceKinds. The tab
  rides the URL (`?tab=directions|topics|service-kinds`).

  The API has no icon, description or usage counts: a demo build has a source
  of them (FE-271, BE-261, api/adminCatalogExtras.ts) and shows them, marked
  "demo data"; a normal build shows what the answer carries.
-->

<template>
  <ConsolePage
    :title="t('console.catalog.title')"
    :crumbs="t('console.groups.content')"
    :fill="!narrow && tab === 'directions'"
    testid="console-catalog"
  >
    <template v-if="!canManage || (extras && tab === 'directions')" #title-extra>
      <ConsoleBadge
        v-if="extras && tab === 'directions'"
        tone="warning"
        data-testid="catalog-demo-badge"
        >{{ t('console.finance.demo.badge') }}</ConsoleBadge
      >
      <ConsoleBadge v-if="!canManage" data-testid="catalog-view-only">{{
        t('console.catalog.viewOnly')
      }}</ConsoleBadge>
    </template>

    <template #tabs>
      <VSegment
        compact
        :model-value="tab"
        :options="tabOptions"
        :aria-label="t('console.catalog.tabs.label')"
        @update:model-value="setTab"
      />
    </template>

    <CatalogTopics v-if="tab === 'topics'" :can-manage="canManage" />

    <CatalogServiceKinds v-else-if="tab === 'service-kinds'" :can-manage="canManage" />

    <ConsoleLoading v-else-if="loading" data-testid="catalog-loading" />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('console.catalog.loadFailed')"
      :description="t('common.checkConnection')"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <div v-else-if="narrow" class="console-catalog__stack" data-testid="catalog-stacked">
      <CatalogDirectionList
        compact
        :can-manage="canManage"
        :directions="directions"
        :selected-id="selected?.id"
        :practice-counts="extras?.practiceCounts ?? null"
        @select="selectedId = $event"
      />
      <CatalogDirectionPanel
        v-if="selected"
        :key="selected.id"
        :can-manage="canManage"
        :direction="selected"
        v-bind="panelExtras"
        @retry-extras="extras?.retry()"
      />
    </div>

    <ConsoleSplit v-else :list-width="medium ? 300 : 400">
      <template #list>
        <CatalogDirectionList
          :can-manage="canManage"
          :directions="directions"
          :selected-id="selected?.id"
          :practice-counts="extras?.practiceCounts ?? null"
          @select="selectedId = $event"
        />
      </template>
      <template #detail>
        <CatalogDirectionPanel
          v-if="selected"
          :key="selected.id"
          :can-manage="canManage"
          :direction="selected"
          v-bind="panelExtras"
          @retry-extras="extras?.retry()"
        />
      </template>
    </ConsoleSplit>
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState, VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import ConsoleSplit from '@/components/console/ConsoleSplit.vue'
import CatalogDirectionList from '@/components/console/content/CatalogDirectionList.vue'
import CatalogDirectionPanel from '@/components/console/content/CatalogDirectionPanel.vue'
import CatalogServiceKinds from '@/components/console/content/CatalogServiceKinds.vue'
import CatalogTopics from '@/components/console/content/CatalogTopics.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import { useCatalogExtras } from '@/components/console/content/useCatalogExtras'
import type { DirectionExtrasPatch } from '@/api/adminCatalogExtras'
import { useConsoleWidth } from '@/composables/useConsoleWidth'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { adminTaxonomyQuery, onFailedRequest } from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { useToast } from '@/composables/useToast'

const toast = useToast()

type CatalogTab = 'directions' | 'topics' | 'service-kinds'
const TABS: readonly [CatalogTab, ...CatalogTab[]] = ['directions', 'topics', 'service-kinds']

// A tab of the catalog is a screen of its own: nothing else rides the URL.
const { value: tab, set: setTab } = useUrlChoice('tab', TABS, [])
const tabOptions = computed<SegmentOption[]>(() => [
  { value: 'directions', label: t('console.catalog.tabs.directions') },
  { value: 'topics', label: t('console.catalog.tabs.topics') },
  { value: 'service-kinds', label: t('console.catalog.tabs.serviceKinds') },
])

const { narrow, medium } = useConsoleWidth()
const { manages } = useConsoleAccess()
const canManage = computed(() => manages('catalog'))

const catalog = useQuery(adminTaxonomyQuery)
const directions = computed(() => catalog.data.value ?? [])
const { loading, failed } = screenQueryState(catalog)

// A failed refetch over a catalog shown (after a write, a return to the app)
// is told: the tree may lack what was just written.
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

// Icons, descriptions and counts; null in a build with no source of them.
const extras = useCatalogExtras()
const panelExtras = computed(() => {
  const id = selected.value?.id
  if (!extras || id === undefined) return {}
  return {
    extras: extras.directions.get(id) ?? null,
    extrasError: extras.error !== null,
    styleUsage: extras.styles,
    saveExtras: (patch: DirectionExtrasPatch) => extras.save(id, patch),
  }
})
</script>

<style scoped>
.console-catalog__stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
</style>
