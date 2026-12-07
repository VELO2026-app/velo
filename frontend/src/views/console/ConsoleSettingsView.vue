<!--
  VELO Frontend -- ConsoleSettingsView (FE-270)

  The Settings module of the web console: the role matrix, the admin team and
  the action journal. Their data exists in a demo build only (api/adminAccess.ts),
  so a normal build opens the placeholder instead (views/console/consoleScreens.ts)
  and the title here is marked "demo data". A viewer whose role may only view
  the module sees the same screens without the controls.

  The tab rides the URL (`?tab=roles|team|journal`, roles by default). The
  design's "instance" tab has no data to save yet, so it is not here.
-->

<template>
  <ConsolePage
    :title="t('console.modules.settings')"
    :crumbs="t('console.groups.system')"
    testid="console-settings"
  >
    <template #title-extra>
      <ConsoleBadge tone="warning" data-testid="settings-demo-badge">{{
        t('console.settings.demo.badge')
      }}</ConsoleBadge>
    </template>

    <template #tabs>
      <VSegment
        compact
        :model-value="tab"
        :options="tabOptions"
        :aria-label="t('console.settings.tabs.label')"
        @update:model-value="setTab"
      />
    </template>

    <RolesPanel v-if="tab === 'roles'" :can-manage="canManage" />
    <TeamPanel v-else-if="tab === 'team'" :can-manage="canManage" />
    <JournalPanel v-else />
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import { countedLabel } from '@/components/console/finance/financeFormat'
import JournalPanel from '@/components/console/settings/JournalPanel.vue'
import RolesPanel from '@/components/console/settings/RolesPanel.vue'
import TeamPanel from '@/components/console/settings/TeamPanel.vue'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { adminTeamQuery } from '@/composables/queries/admin'

type SettingsTab = 'roles' | 'team' | 'journal'

const TABS: readonly [SettingsTab, ...SettingsTab[]] = ['roles', 'team', 'journal']

// A new tab drops what belonged to the journal.
const { value: tab, set: setTab } = useUrlChoice('tab', TABS, [
  'actor',
  'module',
  'month',
  'q',
  'page',
])

const { access } = useConsoleAccess()
const canManage = computed(() => access.value?.settings === 'manage')

const team = useQuery(adminTeamQuery)
const tabOptions = computed<SegmentOption[]>(() =>
  TABS.map((value) => {
    const label = t(`console.settings.tabs.${value}`)
    return {
      value,
      label: value === 'team' ? countedLabel(label, team.data.value?.length ?? 0) : label,
    }
  }),
)
</script>
