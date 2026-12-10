<!--
  VELO Frontend -- MasterWebSidebar (FE-411)

  The left menu of the master's computer workplace (SideMenu): every section
  of the master zone, the money sections only on an instance with payments,
  «Schools» under the tab bar's own condition. At the bottom: the student
  mode (the way back is the row of the student profile), the instance admin
  for an admin, and the account card, which opens the master profile.
-->

<template>
  <SideMenu
    test-id="master-web"
    :brand-sub="t('masterScreens.masterWeb.brandSub')"
    :nav-label="t('masterScreens.masterWeb.navLabel')"
    :groups="menu"
    :actions="actions"
    :me="me"
    @action="onAction"
  />
</template>

<script setup lang="ts">
import { computed, type Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { t } from '@/locales'
import SideMenu from '@/components/layout/SideMenu.vue'
import type {
  SideMenuAction,
  SideMenuGroup,
  SideMenuItem,
  SideMenuMe,
} from '@/components/layout/sideMenu'
import {
  IconAnalytics,
  IconBell,
  IconCalendar,
  IconFinance,
  IconGroup,
  IconHome,
  IconLock,
  IconMessages,
  IconPromo,
  IconSchool,
  IconSupport,
  IconUserMode,
  IconUsers,
} from '@/components/icons'
import { useMasterProfile } from '@/composables/queries/master'
import { useMasterSchoolsEntry } from '@/composables/useMasterSchoolsEntry'
import { isOptionEnabled } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'
import { useUiStore } from '@/stores/ui'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const uiStore = useUiStore()
// GET /masters/me answers only a role=master account.
const { profile } = useMasterProfile(() => auth.role === 'master')
const hasSchools = useMasterSchoolsEntry()
// Fixed for the life of the page (the instance config precedes the app).
const payments = isOptionEnabled('payments')

/** Whether the current screen belongs to the section at `path`. */
function within(path: string): boolean {
  return route.path === path || route.path.startsWith(`${path}/`)
}

/** A section: its screens are the ones under `/master/<segment>`. */
function section(key: string, segment: string, label: string, icon: Component): SideMenuItem {
  const path = `/master/${segment}`
  return { key, label, icon, to: path, active: within(path) }
}

const menu = computed<SideMenuGroup[]>(() => {
  const main = [
    section('dashboard', 'dashboard', t('tabs.dashboard'), IconHome),
    section('practices', 'practices', t('tabs.practices'), IconCalendar),
    section('groups', 'groups', t('masterScreens.masterGroups.title'), IconGroup),
    section('students', 'students', t('masterScreens.masterStudents.title'), IconUsers),
    section('messages', 'messages', t('masterScreens.masterMessages.title'), IconMessages),
    section('analytics', 'analytics', t('tabs.analytics'), IconAnalytics),
    ...(hasSchools.value ? [section('schools', 'schools', t('tabs.schools'), IconSchool)] : []),
    section('inbox', 'notifications', t('masterScreens.masterInbox.title'), IconBell),
  ]
  const money = [
    section('finance', 'finance', t('masterScreens.masterFinance.title'), IconFinance),
    section('promocodes', 'promocodes', t('masterScreens.masterPromocodes.title'), IconPromo),
  ]
  return [
    { key: 'main', caption: null, items: main },
    ...(payments
      ? [{ key: 'money', caption: t('masterScreens.masterWeb.money'), items: money }]
      : []),
    {
      key: 'help',
      caption: null,
      items: [section('support', 'support', t('masterScreens.masterSupport.title'), IconSupport)],
    },
  ]
})

const actions = computed<SideMenuAction[]>(() => [
  { key: 'student-mode', label: t('masterScreens.masterWeb.studentMode'), icon: IconUserMode },
  ...(auth.role === 'admin'
    ? [{ key: 'console', label: t('masterScreens.masterWeb.console'), icon: IconLock }]
    : []),
])

const me = computed<SideMenuMe>(() => {
  const name =
    profile.value?.display_name ??
    auth.user?.first_name ??
    t('masterScreens.masterProfile.masterWord')
  return {
    name,
    caption: t('masterScreens.masterWeb.profile'),
    avatar: auth.user?.avatar_url ?? undefined,
    to: '/master/profile',
    active: within('/master/profile'),
  }
})

function onAction(key: string): void {
  if (key === 'console') {
    void router.push({ name: 'console-dashboard' })
    return
  }
  // The router sends a master on the student dashboard back to the master zone
  // unless the UI mode is «user» (zoneHomeGuard).
  uiStore.setUiMode('user')
  void router.push({ name: 'user-dashboard' })
}
</script>
