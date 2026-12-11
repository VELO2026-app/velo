<!--
  VELO Frontend -- UserShell (Phase F2.2)

  Layout wrapper for all /user/* routes.
  MobileLayout provides header slot + scrollable content + tab bar.
  Child views render inside <RouterView />.
-->

<template>
  <MobileLayout
    :tabs="visibleTabs"
    :active-tab="activeTab"
    :fill="isFillRoute"
    :hide-tab-bar="
      isDiaryRoute ||
      isFormRoute ||
      isChatRoute ||
      isInboxRoute ||
      isDetailRoute ||
      isMasterCuratorRoute ||
      keyboardOpen
    "
    :fog="isFogRoute"
    v-bind="fogTuning"
    @navigate="router.push($event)"
    @intent="warmRoute(router, $event)"
  >
    <!-- Tab roots stay alive between dock taps (TabRouterView). The diary is
         left out: it is an immersive full-screen mode with document-level
         listeners of its own, and its feed is cached in the store anyway. -->
    <TabRouterView :keep="keptTabs" :max="4" />
  </MobileLayout>
</template>

<script setup lang="ts">
import { rootComputedStyle } from '@/platform/dom'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { warmRoute } from '@/router/prefetch'
import { MobileLayout } from '@/components/layout'
import TabRouterView from '@/components/layout/TabRouterView.vue'
import { USER_TABS, type TabItem } from '@/router/tabs'
import { useKeyboardOpen } from '@/composables/useKeyboardOpen'
import { useSchoolsHub } from '@/composables/queries/schools'
import { isOptionEnabled } from '@/platform/instance'

const route = useRoute()
const router = useRouter()

// tz-curator.md §1.2 (owner 2026-09-22): the Schools tab (i18n:tabs.schools)
// follows SCHOOL
// MEMBERSHIP -- the shell (not VTabBar) drops `requires: 'schools'` tabs
// unless the schools hub (useSchoolsHub) sees the account in at least one school (any
// relation). The probe starts on mount; until it settles the tab is simply
// absent (fail-closed), then appears without a reload.
// Owner 2026-10-12 (restores 2026-10-02's 77a98d04, supersedes 2026-10-04):
// the user zone's surface set follows the ACTIVE INTERFACE ROLE only -- every
// account in user mode keeps the full plain-user set (the Diary tab,
// i18n:tabs.diary, the
// dashboard's quick access), curator capability or not.
// The hub's queries load on mount and retry a failed probe on the next one
// (composables/queries/schools.ts, useSchoolsHub).
const schoolsHub = useSchoolsHub()

const visibleTabs = computed<TabItem[]>(() =>
  USER_TABS.filter((tab) => {
    // FE-151: the instance option first, then membership (server data).
    if (tab.requires === 'schools') return isOptionEnabled('schools') && schoolsHub.hasSchools.value
    return true
  }),
)

/** Tab roots kept alive between dock taps (all but the immersive diary). */
const keptTabs = computed(() =>
  visibleTabs.value.map((tab) => tab.to).filter((to) => to !== '/user/diary'),
)

// Hide the floating tab bar while the soft keyboard is open, so it does not ride
// up over a focused input (e.g. the request-to-master field
// (i18n:user.screens.bookingConfirmed.request.placeholder) on booking-confirmed).
const { keyboardOpen } = useKeyboardOpen()

// Active tab: a route may pin one via meta.activeTab (e.g. the post-booking
// screen lights up Calendar). Otherwise match the path to the closest tab
// (e.g. /user/practices/123 -> /user).
const activeTab = computed(() => {
  const metaTab = route.meta.activeTab as string | undefined
  if (metaTab) return metaTab
  const path = route.path
  const match = USER_TABS.find((tab) => path.startsWith(tab.to))
  return match?.to ?? USER_TABS[0]?.to ?? ''
})

// The diary is an immersive full-screen mode: no bottom tab bar (the feed,
// the entry view and the check-in/feedback detail all hide it). Exit is via
// the "..." menu inside the diary, not tab navigation. These same routes
// are also the fill-mode routes (see isFillRoute below) — keep the two in sync.
// FE-70: the external-activity form joins the same contract (own header +
// scroll body + footer), so it hides the tab bar and renders in fill too.
const DIARY_ROUTES = [
  'user-diary',
  'user-diary-entry',
  'user-diary-detail',
  'user-diary-activity-new',
]
const isDiaryRoute = computed(() => DIARY_ROUTES.includes(route.name as string))

// All three diary screens render in the layout's fill mode: each owns its
// internal scroll (a body with overflow-y:auto) plus an inline header, which is
// exactly the fill contract (padding:0 + flex column, no reserved floating-header
// clearance). The feed was already fill; the entry + check-in/feedback detail
// join it. Non-fill previously reserved a phantom ~104px header fallback (no
// VHeader teleports on these screens) that collapsed their content into a
// cramped, pushed-down box (G2: the entry-detail screen,
// i18n:user.screens.detail.title, read scrunched).
// user-chat (T2 messaging): same fill contract as master-chat in MasterShell
// (MC-2 precedent) -- the thread owns its internal scroll + composer, and a
// reserved floating-header clearance would push the feed down. The tab bar
// hides with it (detail screen; the composer must sit on the bottom edge).
const CHAT_ROUTES = ['user-chat']
const isChatRoute = computed(() => CHAT_ROUTES.includes(route.name as string))

const isFillRoute = computed(() => DIARY_ROUTES.includes(route.name as string) || isChatRoute.value)

// Focused full-screen form flows (check-in / feedback / no-show reflection)
// hide the tab bar too: they have their own "Close" + submit/skip actions, and
// an in-flow tab bar rides up over the textarea when the keyboard opens.
// user-reflection (T22-1): same FormShell full-screen contract as the other
// two, just reached from the no-show banner instead of the feedback one --
// omitting it here was the only thing that left its tab bar showing.
const FORM_ROUTES = ['user-checkin', 'user-feedback', 'user-reflection']
const isFormRoute = computed(() => FORM_ROUTES.includes(route.name as string))

// FE-11: the bell feed is a detail list screen -- no tab bar. The master
// inbox gets the same via meta.hideTabBar (MasterShell reads meta); UserShell
// lists route names explicitly, so 'user-inbox' joins the lists here and the
// route meta stays as documentation parity.
const INBOX_ROUTES = ['user-inbox']
const isInboxRoute = computed(() => INBOX_ROUTES.includes(route.name as string))

// Owner 2026-09-30: the master's public page in the CURATOR context (the
// roster's ?schoolId= marker) hides the dock -- its place is taken by the
// hanging create-practice CTA (i18n:user.screens.masterPublic.createPractice;
// MasterPublicView renders it on the same
// condition, so the shell and the view can never disagree).
const isMasterCuratorRoute = computed(
  () => route.name === 'user-master-public' && String(route.query.schoolId ?? '') !== '',
)

// Owner 2026-10-05: the stacked school calendar and the practice detail are
// DETAIL screens — a back control / own footer replaces the dock, exactly the
// contract master-practice-detail already has via meta.hideTabBar in
// MasterShell. The shell lists route names explicitly (see FE-11 above), so
// these join a list here instead of route meta.
// FE-425: so is any screen a link opened alone at a computer (router/alone.ts).
const DETAIL_ROUTES = ['user-calendar-school', 'practice-detail']
const isDetailRoute = computed(
  () => route.meta.alone || DETAIL_ROUTES.includes(route.name as string),
)

// FE-327: a screen with a floating header gets the default TOP mask from
// MobileLayout whether it is listed here or not (a header in the island means the
// mask), so a missing entry no longer shows text through the header. The list
// still carries what the default does not: the bottom clearance of hideTabBar
// feeds and the per-screen tuning.
// Edge-to-edge fog mask: the long scrolling lists/feeds + the practice-detail
// screen (operator 2026-06-09: dissolve its hero under the header and its CTA
// over the tabbar instead of a hard collision). The profile hub still opts out;
// the forms that opt in are listed below with the reason (the fog is top-only, so
// their in-flow footers/actions stay crisp). The diary owns its own fog via fill
// mode, so it is not listed here.
// EXCEPTION (operator PE-2a, 2026-07-01): user-edit-profile opts IN for parity
// with the master edit-profile variant (master-edit-profile is fogged via FOG-1) —
// see the entry below.
const FOG_ROUTES = [
  'user-dashboard',
  'user-calendar',
  // Owner 2026-10-05: the stacked school calendar
  // (i18n:user.screens.calendar.titleSchool) is the
  // same scrolling week feed as the tab one — content dissolves under the
  // floating island instead of scrolling sharply through it.
  'user-calendar-school',
  'user-bookings',
  // tz-curator.md §1.4: the schools hub is a scrolling list feed like
  // bookings -- dissolves under the floating header, CTA stays above the fade.
  'user-schools',
  // tz-curator.md §1.6 (owner 2026-09-19): the school PAGE is a fog screen
  // like every other detail feed -- content dissolves under the header.
  'user-school',
  // FE-11: the bell feed -- a scrolling list like bookings, dissolves under
  // the floating header; read-all (i18n:user.screens.userInbox.readAll)
  // sits in the header, not in-flow.
  'user-inbox',
  'user-master-public',
  'practice-detail',
  // Edit-profile (operator PE-2a, 2026-07-01): parity with the fogged master
  // variant — top+bottom dissolve under the floating header. Save
  // (i18n:ui.save) + the
  // delete link are in-flow at the list bottom and rest above the bottom fade
  // (like the profile hub), so they stay crisp. At rest the fog dissolves content
  // under the floating title; on keyboard-open the mask drops (global.css) and the
  // focused field scrolls above the keyboard (PE-2c). No solid header — the design
  // has no white plates (operator, no-plate call).
  'user-edit-profile',
  // Support (batch O, O3 / operator Q3=A): the support screen
  // (i18n:user.screens.userProfile.menu.support) is a form like
  // edit-profile — fog dissolves content under the floating header so it no longer
  // overlaps on scroll. Default form-safe tuning: the submit button + inputs sit
  // above the bottom fade (the tab-bar clearance), so they stay crisp.
  'user-support',
  // AI connections (BE-139 item 12, owner's check on the stand): the token
  // list scrolls, and without the fog its intro and the create-token CTA
  // (i18n:user.screens.aiConnections.create.cta) showed
  // through the transparent floating header. Same fix and same default
  // tuning as user-support above.
  'user-ai-connections',
  // Language + timezone (FE-261, PM report): the screen scrolls as a page, and
  // without the fog its first section title
  // (i18n:user.screens.timezoneSettings.language.title) showed through the
  // transparent floating header. Parity with master-timezone (MasterShell
  // FOG-1) and the same default tuning: the screen has no save button (it
  // auto-saves) and the fog mask is top-only (MobileLayout), so the last row
  // is never faded; the tab-bar clearance pads it above the dock. Default
  // tuning is enough.
  'user-timezone',
  // Check-in, feedback and the no-show reflection (FE-261, PM report): the three
  // FormShell screens scroll (the keyboard opens over their comment field) and
  // without the fog the practice card and the question card
  // (i18n:user.screens.checkin.question.title) showed through the transparent
  // floating header. The submit button (i18n:common.submitSend) and the skip
  // link (i18n:common.skip) are in-flow at the bottom of the form and the fog
  // mask is top-only (MobileLayout), so they stay crisp. With the tab bar hidden
  // MobileLayout pads the bottom by the compact fade zone (48px, same as the
  // master forms). Default tuning, like user-support above.
  'user-checkin',
  'user-feedback',
  'user-reflection',
]
const isFogRoute = computed(() => FOG_ROUTES.includes(route.name as string))

// Per-screen fog tuning. The list feeds keep MobileLayout's defaults
// (16/40/70/90 — omitted = unchanged). practice-detail uses a softer top
// dissolve + tighter bottom so the book-free CTA
// (i18n:user.screens.practiceDetail.cta.bookFree) stays crisp above
// the tab bar. The four numbers live as --velo-fog-pd-* tokens (variables.css,
// single reusable source); read once here since the values flow through JS into
// MobileLayout. Confirmed on the .tmp preview 2026-06-09.
let pdFogCache: {
  topGap: number
  fogTopHard: number
  fogBotFade: number
  fogBotHard: number
} | null = null
function practiceDetailFog() {
  if (pdFogCache) return pdFogCache
  const cs = rootComputedStyle()
  const tok = (name: string, fallback: number): number => {
    const n = parseInt(cs.getPropertyValue(`--velo-fog-pd-${name}`), 10)
    return Number.isFinite(n) ? n : fallback
  }
  pdFogCache = {
    topGap: tok('top-gap', 25),
    fogTopHard: tok('top-hard', 60),
    fogBotFade: tok('bot-fade', 50),
    fogBotHard: tok('bot-hard', 90),
  }
  return pdFogCache
}
const fogTuning = computed(() => (route.name === 'practice-detail' ? practiceDetailFog() : {}))
// [FE-3] headerless top clearance for user-booking-confirmed lives on the ROUTE
// (meta.headerless, router/index.ts) — the shell carries no headerless code.
// Requirement statement + scenarios: MobileLayout.vue, [FE-3] block at mainStyle.
</script>
