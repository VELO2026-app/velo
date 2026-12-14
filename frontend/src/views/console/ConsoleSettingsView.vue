<!--
  VELO Frontend -- ConsoleSettingsView (FE-270, FE-368)

  The Settings module of the web console in a demo build: the role matrix, the
  admin team, the instance and the action journal. The roles, the team and the
  journal exist in a demo build only (api/adminAccess.ts), so a normal build
  opens the instance alone (ConsoleInstanceSettingsView.vue, chosen in
  views/console/consoleScreens.ts). The title here is marked "demo data" --
  except on the instance tab, whose values are this instance's own. A viewer
  whose role may only view the module sees the same screens without the
  controls.

  The tab rides the URL (`?tab=roles|team|instance|journal`, roles by default).
-->

<template>
  <ConsolePage
    :title="t('console.modules.settings')"
    :crumbs="t('console.groups.system')"
    testid="console-settings"
  >
    <template v-if="tab !== 'instance'" #title-extra>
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
    <InstancePanel v-else-if="tab === 'instance'" :can-manage="canManage" />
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
import InstancePanel from '@/components/console/settings/InstancePanel.vue'
import JournalPanel from '@/components/console/settings/JournalPanel.vue'
import RolesPanel from '@/components/console/settings/RolesPanel.vue'
import TeamPanel from '@/components/console/settings/TeamPanel.vue'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { adminTeamQuery } from '@/composables/queries/admin'

type SettingsTab = 'roles' | 'team' | 'instance' | 'journal'

const TABS: readonly [SettingsTab, ...SettingsTab[]] = ['roles', 'team', 'instance', 'journal']

// A new tab drops what belonged to the journal.
const { value: tab, set: setTab } = useUrlChoice('tab', TABS, [
  'actor',
  'module',
  'month',
  'q',
  'page',
])

const { access, manages } = useConsoleAccess()
// Rights and the team are changed here: no controls until the levels are known.
const canManage = computed(() => access.value !== null && manages('settings'))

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
