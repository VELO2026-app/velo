<!--
  VELO Frontend -- MasterWebSidebar (FE-411)

  The left menu of the master's computer workplace (SideMenu): every section
  of the master zone, the money sections only on an instance with payments,
  «Schools» under the tab bar's own condition. At the bottom, as in the admin
  console's menu (composables/useStaffMenu.ts): the switch to the console for an
  account that has the role, sign-out, and the account card, which opens the
  master profile. No student mode on a computer (owner 11.12).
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
  <VConfirmDialog
    :open="signOutAsked"
    :message="t('auth.web.signOutConfirm')"
    :confirm-label="t('auth.web.signOut')"
    :loading="signingOut"
    @confirm="signOut"
    @cancel="signOutAsked = false"
  />
</template>

<script setup lang="ts">
import { computed, type Component } from 'vue'
import { useRoute } from 'vue-router'
import { t } from '@/locales'
import SideMenu from '@/components/layout/SideMenu.vue'
import { VConfirmDialog } from '@/components/ui'
import type { SideMenuGroup, SideMenuItem, SideMenuMe } from '@/components/layout/sideMenu'
import {
  IconAnalytics,
  IconBell,
  IconCalendar,
  IconFinance,
  IconGroup,
  IconHome,
  IconMessages,
  IconPromo,
  IconSchool,
  IconSupport,
  IconUsers,
} from '@/components/icons'
import { useMasterProfile } from '@/composables/queries/master'
import { useMasterSchoolsEntry } from '@/composables/useMasterSchoolsEntry'
import { useMasterUnreadDot } from '@/components/masterWeb/useMasterUnreadDot'
import { useStaffMenu } from '@/composables/useStaffMenu'
import { isOptionEnabled } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const auth = useAuthStore()
// GET /masters/me answers only a role=master account.
const { profile } = useMasterProfile(() => auth.role === 'master')
const hasSchools = useMasterSchoolsEntry()
// Fixed for the life of the page (the instance config precedes the app).
const payments = isOptionEnabled('payments')

// Something unread, as a dot on «Notifications» (the dashboard's bell is gone at a computer).
const INBOX = '/master/notifications'
const unread = useMasterUnreadDot(INBOX)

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
    {
      ...section('inbox', 'notifications', t('masterScreens.masterInbox.title'), IconBell),
      dot: unread.value ? t('masterScreens.masterWeb.unread') : undefined,
    },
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

// The same bottom as the admin console's menu (composables/useStaffMenu.ts).
const {
  actions,
  onAction,
  asked: signOutAsked,
  leaving: signingOut,
  signOut,
} = useStaffMenu('admin', () => t('masterScreens.masterWeb.console'))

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
</script>
