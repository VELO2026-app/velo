<!--
  VELO Frontend -- MasterProfileView (redesigned as a menu hub, 2026-06-13)

  Master profile rebuilt to the "1 Profile" design: a clean settings hub
  (avatar + name + email header, then grouped VMenuRow sections) replacing the
  old detail screen. Route: /master/profile (profile tab, i18n:tabs.profile).
  No masterStatusGuard -- accessible even while pending.

  Relocations from the old screen (operator-approved 2026-06-12):
    - Payout requisites form -> MasterFinanceView (reached via the withdraw
      entry, i18n:masterScreens.masterProfile.menu.withdraw).
    - Bio -> the about section (i18n:user.screens.editProfile.about.label)
      in the edit screen.
    - Methods / experience / verified badge -> the public master profile (kept
      off the private hub).
    - Switch-to-user kept as a row; RoleSwitchSection (test-only) below it.

  Backend gaps (built per design, stubbed, recorded for Zod):
    - user.email -> shown when the backend returns it; hidden until then.
    - Messages unread count (badge;
      i18n:masterScreens.masterProfile.menu.messages) -> 0 until the messages
      module lands.
    - Messages / promocodes (i18n:masterScreens.masterProfile.menu.promocodes)
      / support (i18n:masterScreens.masterProfile.menu.support) open dedicated
      screens.
-->

<template>
  <div class="master-profile">
    <!-- At a computer (FE-429) the screen has a page title like every other one; the
         name below it is then no longer the page's h1. The route is headerless
         (no VHeader teleports here), so the title is written in the page, as the
         dashboard writes its own. -->
    <div v-if="web" class="master-profile__top-row">
      <h1 class="master-profile__title velo-type-heading">
        {{ t('masterScreens.masterWeb.profile') }}
      </h1>
    </div>

    <!-- Header: avatar + name + email -->
    <VCard class="master-profile__header" padding="none">
      <div class="master-profile__avatar">
        <VAvatar :name="displayName" :url="avatarUrl" size="xl" />
      </div>
      <component :is="web ? 'h2' : 'h1'" class="master-profile__name">{{ displayName }}</component>
      <p v-if="userEmail" class="master-profile__email">{{ userEmail }}</p>
    </VCard>

    <!-- Menu sections -->
    <div class="master-profile__menus">
      <!-- Account (i18n:masterScreens.masterProfile.account) -->
      <div class="master-profile__menu-section">
        <div class="master-profile__menu-title">{{ t('masterScreens.masterProfile.account') }}</div>
        <div class="master-profile__menu-list">
          <VMenuRow
            :label="t('masterScreens.masterProfile.menu.editProfile')"
            @click="onEditProfile"
          >
            <template #icon><IconPen :size="20" /></template>
          </VMenuRow>
          <!-- FE-281: email and password beside Telegram -- the backend's
               doors open with the «login_email» instance option. -->
          <VMenuRow
            v-if="loginEmailEnabled"
            :label="t('user.screens.security.title')"
            @click="onSecurity"
          >
            <template #icon><IconLock :size="20" /></template>
          </VMenuRow>
          <VMenuRow
            :label="t('masterScreens.masterProfile.menu.messages')"
            :badge="messagesCount || undefined"
            @click="onMessages"
          >
            <template #icon><IconMessages :size="20" /></template>
          </VMenuRow>
          <!-- FE-151: promo codes are a payments surface (the backend closes
               them with the option). -->
          <VMenuRow
            v-if="paymentsEnabled"
            :label="t('masterScreens.masterProfile.menu.promocodes')"
            @click="onPromocodes"
          >
            <template #icon><IconPromo :size="20" /></template>
          </VMenuRow>
          <!-- FE-112 (tz-whitelabel §4): the finance screen is the payments
               option's master surface -- with the option off (FE-151) there
               is no menu entry leading to a closed route. -->
          <VMenuRow
            v-if="paymentsEnabled"
            :label="t('masterScreens.masterProfile.menu.withdraw')"
            @click="onWithdraw"
          >
            <template #icon><IconFinance :size="20" /></template>
          </VMenuRow>
        </div>
      </div>

      <!-- Settings (i18n:masterScreens.masterProfile.settings) -->
      <div class="master-profile__menu-section">
        <div class="master-profile__menu-title">
          {{ t('masterScreens.masterProfile.settings') }}
        </div>
        <div class="master-profile__menu-list">
          <VMenuRow
            :label="t('masterScreens.masterProfile.menu.notifications')"
            @click="onNotifications"
          >
            <template #icon><IconBell :size="20" /></template>
          </VMenuRow>
          <VMenuRow
            :label="t('masterScreens.masterProfile.menu.timezone')"
            @click="onTimezoneSettings"
          >
            <template #icon><IconGlobe :size="20" /></template>
          </VMenuRow>
          <!-- FE-405: where the instance asks masters for the documents. With
               the setting off the profile is as it was. -->
          <VMenuRow
            v-if="settings.education_document_required"
            :label="t('education.title')"
            @click="onEducation"
          >
            <template #icon><IconFile :size="20" /></template>
          </VMenuRow>
        </div>
      </div>

      <!-- Help (i18n:masterScreens.masterProfile.help). The single user-mode
           entry point is the user-mode switch (i18n:roleSwitch.user) in
           RoleSwitchSection below (a real role switch); the redundant
           uiMode-preview "open as user" row was removed (batch L, L8). -->
      <div class="master-profile__menu-section">
        <div class="master-profile__menu-title">
          {{ t('masterScreens.masterProfile.help') }}
        </div>
        <div class="master-profile__menu-list">
          <VMenuRow :label="t('masterScreens.masterProfile.menu.support')" @click="onSupport">
            <template #icon><IconSupport :size="20" /></template>
          </VMenuRow>
        </div>
      </div>

      <!-- Role switch (TEST-ONLY tester tool; renders nothing for normal masters) -->
      <RoleSwitchSection />

      <!-- Logout. At a computer the menu beside the screen has it (FE-429). -->
      <div v-if="!web" class="master-profile__menu-section">
        <div class="master-profile__menu-list">
          <VMenuRow
            :label="t('masterScreens.masterProfile.logoutCta')"
            variant="danger"
            :show-arrow="false"
            @click="showLogoutModal = true"
          >
            <template #icon><IconLogout :size="20" /></template>
          </VMenuRow>
        </div>
      </div>
    </div>

    <!-- Log out confirmation (design «Log out») -->
    <VModal :open="showLogoutModal" @close="showLogoutModal = false">
      <div class="master-profile__logout-modal">
        <h2 class="master-profile__logout-title">
          {{ t('masterScreens.masterProfile.logoutConfirm') }}
        </h2>
        <div class="master-profile__logout-actions">
          <button type="button" class="master-profile__logout-btn" @click="onLogout">
            {{ t('masterScreens.masterProfile.yes') }}
          </button>
          <button type="button" class="master-profile__logout-btn" @click="showLogoutModal = false">
            {{ t('masterScreens.masterProfile.logoutNo') }}
          </button>
        </div>
      </div>
    </VModal>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { VAvatar, VCard, VMenuRow, VModal } from '@/components/ui'
import { masterWebFrame } from '@/utils/masterWeb'
import RoleSwitchSection from '@/components/shared/RoleSwitchSection.vue'
import {
  IconPen,
  IconMessages,
  IconPromo,
  IconFinance,
  IconBell,
  IconGlobe,
  IconFile,
  IconSupport,
  IconLogout,
  IconLock,
} from '@/components/icons'
import { useAppSettings } from '@/composables/queries/appSettings'
import { useMasterProfile } from '@/composables/queries/master'
import { useAuthStore } from '@/stores/auth'
import { getChatUnreadSummary } from '@/api/chats'
import { isOptionEnabled } from '@/platform/instance'

const router = useRouter()
// The computer workplace (its menu does the bell, the log out and the back; FE-429); set by
// MasterWorkplace, so it follows the window. The ref itself: a lazy screen adds no new symbol
// to the startup chunk's exports (the startup JS is at its ceiling).
const web = masterWebFrame
const authStore = useAuthStore()
// His name as a master (BE-127). GET /masters/me answers only a role=master account.
const { profile: masterProfile } = useMasterProfile(() => authStore.role === 'master')

// FE-112 (tz-whitelabel §4): hides the withdraw entry
// (i18n:masterScreens.masterProfile.menu.withdraw) on instances with
// the payments option off (FE-151) (see the template comment at the menu row).
const paymentsEnabled = isOptionEnabled('payments')
// FE-281: the «login_email» instance option owns the sign-in and security row.
const loginEmailEnabled = isOptionEnabled('login_email')
const settings = useAppSettings()

const displayName = computed(
  () =>
    // No profile: not read yet, or an admin in the master mode with no application.
    masterProfile.value?.display_name ?? t('masterScreens.masterProfile.masterWord'),
)
const avatarUrl = computed(() => authStore.user?.avatar_url ?? undefined)

// The account address (UserResponse.email). The edit-profile screen no longer
// writes it (FE-281); the backend owns it as confirmed data (BE-265, BE-270).
// Shown when the backend returns one, hidden while it is null.
const userEmail = computed(
  () => (authStore.user as { email?: string | null } | null | undefined)?.email ?? '',
)

// Messages unread badge (i18n:masterScreens.masterProfile.menu.messages)
// -- ONE call since T-51 (was: list every thread,
// then one unread-count request per thread, on every hub open). Loaded lazily
// on mount and silent on failure (the badge is a courtesy, the hub must
// render regardless of the chat proxy's health).
//
// THE NUMBER MEANS SOMETHING SLIGHTLY DIFFERENT NOW, and the owner signed off
// on the shift. It is "my unread, in whatever role I hold":
//   - GONE: unread sitting in the UNCLAIMED support queue. Those threads are
//     visible to every operator, so their counts used to land in this sum --
//     a master's own badge lighting up over a queue that is nobody's yet.
//   - ADDED: threads where this master is himself the client (a master may
//     open a chat with another master).
// For a row on one's OWN profile, "mine" is the correct reading of both.
//
// T-53 removed the support pool from the chat LIST as well (it was a privacy
// leak), so it is now absent from both this number and that screen. Do not
// read that as "the two agree": a thread where the master is himself the
// client counts HERE and never shows up in that list, because comms scopes an
// operator's list by assignee. That gap is the approved meaning above, not a
// bug to reconcile.
const messagesCount = ref(0)

async function loadMessagesCount(): Promise<void> {
  try {
    messagesCount.value = (await getChatUnreadSummary()).unread_messages
  } catch {
    messagesCount.value = 0
  }
}

// -- Menu actions --
function onEditProfile(): void {
  void router.push({ name: 'master-edit-profile' })
}
function onSecurity(): void {
  void router.push({ name: 'master-security' })
}
function onMessages(): void {
  void router.push({ name: 'master-messages' })
}
function onPromocodes(): void {
  void router.push({ name: 'master-promocodes' })
}
function onWithdraw(): void {
  void router.push({ name: 'master-finance' })
}
function onNotifications(): void {
  void router.push({ name: 'master-notifications' })
}
function onTimezoneSettings(): void {
  void router.push({ name: 'master-timezone' })
}
function onEducation(): void {
  void router.push({ name: 'master-education' })
}
function onSupport(): void {
  void router.push({ name: 'master-support' })
}
const showLogoutModal = ref(false)

async function onLogout(): Promise<void> {
  await authStore.logout()
  void router.replace({ path: '/' })
}

// -- Lifecycle: the messages count, for masters (the profile loads itself, above). --
onMounted(() => {
  if (authStore.role === 'master') void loadMessagesCount()
})
</script>

<style scoped>
.master-profile {
  /* F-5 rail sync: MobileLayout supplies the 24px screen rail; vertical only.
     Top padding dropped (operator PR-1, 2026-06-30): the header card now sits
     directly under the shell's top clearance instead of an extra space-4 gap. */
  padding: 0 0 var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* Header: white profile card, centred (Figma 1 Profile.svg). */
.master-profile__header {
  text-align: center;
  padding: var(--space-5) var(--space-4);
}

.master-profile__avatar {
  display: flex;
  justify-content: center;
  margin-bottom: var(--space-3);
}

.master-profile__title {
  margin: 0;
}

.master-profile__name {
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
}

.master-profile__email {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  margin: var(--space-1) 0 0;
}

/* Menu sections. */
.master-profile__menus {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.master-profile__menu-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.master-profile__menu-title {
  font-family: var(--font-body);
  /* Figma: section labels are Marmelad 18, primary colour (not uppercase muted). */
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
}

.master-profile__menu-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* -- Log out confirmation modal (design «Log out») -- */
.master-profile__logout-modal {
  text-align: center;
}

.master-profile__logout-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  font-weight: 400;
  color: var(--velo-text-primary);
  margin: 0 0 var(--space-4);
}

.master-profile__logout-actions {
  display: flex;
  border-top: 1px solid var(--velo-glass-blue-30);
}

.master-profile__logout-btn {
  flex: 1;
  padding: var(--space-3);
  background: transparent;
  border: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  cursor: pointer;
}

.master-profile__logout-btn:first-child {
  border-right: 1px solid var(--velo-glass-blue-30);
}
</style>
