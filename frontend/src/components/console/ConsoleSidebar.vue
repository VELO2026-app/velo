<!--
  VELO Frontend -- ConsoleSidebar (FE-262)

  The web console's left menu (SideMenu): the module groups
  (utils/console/nav.ts -- only the modules this instance has and the admin's
  role may open), and at the
  bottom the way back to the user mode and who is signed in. Masters and Moderation carry the live
  counters of the admin stats query (queries/admin.ts); a
  failed load says so once per run of failures. A demo build (FE-371) also
  counts on Finance the payout requests awaiting a verdict, for a role that
  may open Finance on an instance with payments, once the role's levels are
  known (maySeeMoney); its failure is told by the screens that show the
  queue, not by the menu.
-->

<template>
  <SideMenu
    test-id="console"
    :brand-sub="t('console.brand')"
    :nav-label="t('console.navLabel')"
    :groups="menu"
    :actions="actions"
    :me="{ name: meName, caption: roleName ?? t('console.role'), avatar: meAvatar }"
    @action="toUserMode"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import SideMenu from '@/components/layout/SideMenu.vue'
import type { SideMenuGroup } from '@/components/layout/sideMenu'
import { IconUserMode } from '@/components/icons'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import {
  adminPendingWithdrawalsQuery,
  onFailedRequest,
  useAdminStats,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { isOptionEnabled } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'
import { useUiStore } from '@/stores/ui'
import {
  consoleModuleOf,
  consoleRouteName,
  groupHasCaption,
  type ConsoleBadgeSource,
} from '@/utils/console/modules'
import { consoleNavGroups } from '@/utils/console/nav'
import { consoleFinanceReports, consoleHasPayments } from '@/utils/console/options'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const uiStore = useUiStore()
const toast = useToast()

const { access, roleName, maySeeMoney } = useConsoleAccess()
const groups = computed(() => consoleNavGroups(isOptionEnabled, access.value))
const active = computed(() => consoleModuleOf(route.name))

const adminStats = useAdminStats()
const { pendingVerifications, pendingModeration } = adminStats
// The count of the dashboard's payout queue (one entry for both).
const payouts = consoleFinanceReports()
  ? useQuery(() => adminPendingWithdrawalsQuery(consoleHasPayments() && maySeeMoney()))
  : null
const badges = computed<Record<ConsoleBadgeSource, number>>(() => ({
  pendingVerifications: pendingVerifications.value,
  pendingModeration: pendingModeration.value,
  // The dashboard's queue fills the same entry: reading it is gated too.
  pendingPayouts: maySeeMoney() ? (payouts?.data.value ?? 0) : 0,
}))
onFailedRequest(adminStats.query, (error) =>
  toast.error(extractApiError(error, t('storeErrors.admin.dashboard'))),
)

const menu = computed<SideMenuGroup[]>(() =>
  groups.value.map((group) => ({
    key: group.key,
    caption: groupHasCaption(group.key) ? t(`console.groups.${group.key}`) : null,
    items: group.modules.map((module) => ({
      key: module.key,
      label: t(`console.modules.${module.key}`),
      icon: module.icon,
      to: { name: consoleRouteName(module.key) },
      active: module.key === active.value,
      count: module.badge ? badges.value[module.badge] : undefined,
    })),
  })),
)

const actions = computed(() => [
  { key: 'user-mode', label: t('console.userMode'), icon: IconUserMode },
])

const meName = computed(() => {
  const user = auth.user
  const name = [user?.first_name, user?.last_name].filter(Boolean).join(' ')
  return name || t('console.role')
})
const meAvatar = computed(() => auth.user?.avatar_url ?? undefined)

// The router sends an admin on a user screen back to the admin zone unless
// the UI mode is «user» (zoneHomeGuard).
function toUserMode(): void {
  uiStore.setUiMode('user')
  void router.push({ name: 'user-dashboard' })
}
</script>
