<!--
  VELO Frontend -- MasterShell (Phase F2.2)

  Layout wrapper for all /master/* routes.
  MobileLayout provides header slot + scrollable content + tab bar. In the
  computer workplace (`web`, MasterWorkplace) the menu beside it replaces the
  tab bar. An account in the admin role gets no cabinet, only the way on
  (AdminCabinetNotice, FE-549).
-->

<template>
  <AdminCabinetNotice v-if="adminHere" />
  <MobileLayout
    v-else
    :tabs="visibleTabs"
    :active-tab="activeTab"
    :fill="isFillRoute"
    :fog="isFogRoute"
    :hide-tab-bar="hideTabBar"
    :data-menu-section="menuSection ? '' : undefined"
    v-bind="fogTuning"
    @navigate="router.push($event)"
    @intent="warmRoute(router, $event)"
  >
    <RouterView />
  </MobileLayout>
</template>

<script setup lang="ts">
import { rootComputedStyle } from '@/platform/dom'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { warmRoute } from '@/router/prefetch'
import { MobileLayout } from '@/components/layout'
import AdminCabinetNotice from '@/components/shared/AdminCabinetNotice.vue'
import { MASTER_TABS, type TabItem } from '@/router/tabs'
import { useKeyboardOpen } from '@/composables/useKeyboardOpen'
import { useMasterSchoolsEntry } from '@/composables/useMasterSchoolsEntry'
import { useAdminInCabinet } from '@/composables/useAdminInCabinet'
import { isMasterWebMenuPath } from '@/views/shells/masterWebMenu'

const props = defineProps<{
  /** The computer workplace (MasterWorkplace): no tab bar. */
  web?: boolean
}>()

const route = useRoute()
const router = useRouter()
const adminHere = useAdminInCabinet()

// At the computer the menu is the way in and out of its sections: their headers have no "back"
// (masterWorkplace.css hides it under this mark; a phone's header is as it was).
const menuSection = computed(() => props.web === true && isMasterWebMenuPath(route.path))

// The one conditional tab is «Schools» (composables/useMasterSchoolsEntry.ts).
const hasSchools = useMasterSchoolsEntry()

const visibleTabs = computed<TabItem[]>(() =>
  MASTER_TABS.filter((tab) => !tab.requires || hasSchools.value),
)

// Hide the floating tab bar while the soft keyboard is open, so it does not ride
// up over a focused input (parity with UserShell — e.g. the my-students
// screen's search, i18n:masterScreens.masterStudents.title).
const { keyboardOpen } = useKeyboardOpen()

const activeTab = computed(() => {
  const path = route.path
  const match = MASTER_TABS.find((tab) => path.startsWith(tab.to))
  return match?.to ?? MASTER_TABS[0]?.to ?? ''
})

// Chat thread runs in MobileLayout `fill` mode (internal-scroll thread + a truly
// pinned composer + its own top fog), the same per-route opt-in the diary uses in
// UserShell (MC-2, №242). Opt-in ONLY — every other master route keeps fill=false
// and renders byte-identically (MobileLayout's `--fill` branch never applies).
const isFillRoute = computed(() => route.name === 'master-chat')

// Edge-to-edge fog on the long scrolling master LIST/feed screens, matching the
// User zone (operator tester-fix 2026-06-17, scope A). Forms / profile / create-
// edit / single-detail / message-thread composer stay CRISP (DS rule: their
// CTAs/footers must not fade) — so notifications (settings toggles) and finance
// (payout form + the request-withdrawal CTA,
// i18n:masterScreens.masterFinance.fields.requestWithdrawal) are deliberately NOT fogged.
// Every hideTabBar list below gets the compact bottom fade automatically:
// MobileLayout substitutes --velo-fog-list-z3/z4 when fog && hideTabBar, so the
// dissolve lands at the real content bottom (this also fixes the latent
// practice-reviews bottom clip the previous comment flagged).
const FOG_ROUTES = [
  'master-practices',
  'master-dashboard',
  'master-analytics',
  'master-practice-reviews',
  'master-students',
  'master-messages',
  'master-promocodes',
  'master-summary',
  'master-attendance-roster',
  // Check-ins list (the same per-practice attendance feed as the roster) — fog
  // for parity with master-attendance-roster (WS-1, 2026-06-19).
  'master-attendance',
  // Scrolling profile (check-ins + feedbacks lists) — fog so the floating header
  // doesn't collide with content on scroll (operator tester-fix 2026-06-17).
  'master-student-profile',
  // Master GROUPS (P2, PROMPT №591): list + per-group member list are both
  // long scrolling lists, same treatment as master-students. The create form
  // is fogged too, but through the FORMS block below with the taller top-hard
  // ([FE-45]: its floating new-group VHeader
  // (i18n:masterScreens.masterGroupCreate.title) overlapped the legend row
  // while typing -- same rationale as the practice/promocode forms).
  'master-groups',
  'master-group-detail',
  // Notifications: long settings list — fog so the notifications header
  // (i18n:masterScreens.masterNotifications.title) doesn't
  // overlap the rows on scroll (operator 2026-06-19).
  'master-notifications',
  // Detail / form screens with a transparent floating header — fog so content
  // doesn't collide with the header on scroll (the white «solid» plate was
  // dropped 2026-06-29). practice-detail + finance + the 3 Stage-2 forms
  // (create / edit practice, new promocode) carry an IN-FLOW bottom CTA, so they
  // take the CTA-safe pd-tuning below (softer top / tighter bottom) — the button
  // sits above the fade and stays solid. The profile hub has no in-flow CTA
  // (logout in a modal) + keeps its tab bar, so default fog clears its last row.
  // KEYBOARD-SAFE (operator-mandate 2026-06-29): fog over a form input no longer
  // clips it — the keyboard-aware mask (global.css `html.is-keyboard-open` +
  // `--velo-vvh`, commit e95e05a) shrinks the masked area to the visible viewport
  // on keyboard-open, so create/edit/promocode forms join finance under the same
  // (de-solid → fog, keyboard-safe) rationale. Support is now re-fogged too (SP-2,
  // 2026-07-01) — see its CTA-safe entry below.
  'master-practice-detail',
  'master-finance',
  'master-practice-new',
  'master-practice-edit',
  'master-promocode-new',
  // [FE-45] The group-create form joins the other create forms here: with the
  // keyboard open its floating new-group header
  // (i18n:masterScreens.masterGroupCreate.title) rode over the form's
  // legend/first fields. Fog brings the keyboard-safe mask; the pixel tuning
  // comes from FORM_FOG_ROUTES below (the taller form top-hard).
  'master-group-create',
  // tz-curator.md §1.2-1.6 (owner 2026-09-19): the schools surfaces are fog
  // screens like their user-zone twins -- the sectioned list and the school
  // PAGE are scrolling feeds under the floating header, and the create form
  // is a keyboard form (FORM_FOG_ROUTES tuning below, same as
  // master-group-create's FE-45 rationale).
  'master-schools',
  'master-school',
  // tz-curator.md §1.11 (owner 2026-09-22): the participants screen is the
  // school's roster feed, same treatment as the school PAGE above.
  'master-school-members',
  // tz-curator.md §6 (owner 2026-10-02): the school's analytics screen --
  // the same scrolling feed under the floating header as the school PAGE
  // above (without this entry the header floats over raw content).
  'master-school-analytics',
  'master-school-create',
  'master-profile',
  // Edit-profile + language/timezone: fog so content doesn't smudge under the
  // floating header on scroll (operator FOG-1, 2026-06-30). Both are keyboard
  // screens — keyboard-safe via the e95e05a viewport mask (ships in this batch),
  // so this follows the same de-solid → fog, keyboard-safe rationale as the forms.
  'master-edit-profile',
  'master-timezone',
  'master-education',
  // Support (SP-2, 2026-07-01): RE-FOGGED after being un-fogged in #8/#9 (5d74c8c,
  // where the pre-keyboard-aware fog clipped the form into a band). Safe now: the
  // drop-the-fog-while-typing rule (global.css) drops the mask while typing, and the
  // CTA-safe bottom (below) keeps the send button (i18n:common.submitSend)
  // crisp at rest. Fixes the
  // header-overlap-on-scroll the operator flagged.
  'master-support',
  // NB: master-chat is NOT here — it runs in MobileLayout `fill` mode (isFillRoute),
  // which drops the shared mask; the chat owns its top fog view-side (MC-2, №242).
]
const isFogRoute = computed(() => FOG_ROUTES.includes(route.name as string))

// Read a numeric px CSS custom property off :root (callers pass a cached `cs`).
function fogPx(cs: CSSStyleDeclaration, name: string, fallback: number): number {
  const n = parseInt(cs.getPropertyValue(name), 10)
  return Number.isFinite(n) ? n : fallback
}

// CTA-safe fog tuning: a softer top dissolve + the full pd bottom via the shared
// --velo-fog-pd-* tokens, so an in-flow bottom action button clears the bottom
// fade and stays crisp. Read once + memoized. The create/edit/promocode forms
// (and now finance, PC2b) moved to the COMPACT bottom (PROMPT №233 / 2026-07-12 —
// the full 140px read as a too-wide fog band; see COMPACT_BOTTOM_FOG_ROUTES /
// FORM_FOG_ROUTES). Support is the only screen left on the full pd bottom.
const CTA_SAFE_FOG_ROUTES = ['master-support']
let pdFogCache: {
  topGap: number
  fogTopHard: number
  fogBotFade: number
  fogBotHard: number
} | null = null
function ctaSafeFog() {
  if (pdFogCache) return pdFogCache
  const cs = rootComputedStyle()
  pdFogCache = {
    topGap: fogPx(cs, '--velo-fog-pd-top-gap', 25),
    fogTopHard: fogPx(cs, '--velo-fog-pd-top-hard', 60),
    fogBotFade: fogPx(cs, '--velo-fog-pd-bot-fade', 50),
    fogBotHard: fogPx(cs, '--velo-fog-pd-bot-hard', 90),
  }
  return pdFogCache
}

// Compact-bottom fog: soft pd TOP + the COMPACT list bottom (--velo-fog-list-z3/z4)
// for hideTabBar screens whose in-flow CTA sits just above a short bottom fade.
//   • master-practice-detail (FOG-2, 2026-06-30): the pd bottom (fade 50 + hard 90
//     = 140px, sized for a tab bar the screen hides) wasted screen; the past-state
//     attendance CTA (i18n:masterScreens.masterPracticeDetail.sections.attendance)
//     still clears the 48px fade.
//   • create / edit practice + new promocode (PROMPT №233): same 140px read as a
//     "too-wide" bottom fog band; the in-flow create CTA
//     (e.g. i18n:masterScreens.createPractice.submit) clears the shorter
//     48px fade the same way. Master-scoped; finance keeps the full pd bottom.
// Reuses existing tokens, no new token. Device-tunable via --velo-fog-list-z3/z4.
let compactBottomFogCache: {
  topGap: number
  fogTopHard: number
  fogBotFade: number
  fogBotHard: number
} | null = null
function compactBottomFog() {
  if (compactBottomFogCache) return compactBottomFogCache
  const cs = rootComputedStyle()
  compactBottomFogCache = {
    topGap: fogPx(cs, '--velo-fog-pd-top-gap', 25),
    fogTopHard: fogPx(cs, '--velo-fog-pd-top-hard', 60),
    fogBotFade: fogPx(cs, '--velo-fog-list-z3', 48),
    fogBotHard: fogPx(cs, '--velo-fog-list-z4', 0),
  }
  return compactBottomFogCache
}

// Screens on the compact-bottom fog above (soft top, short bottom fade). Now just
// practice-detail — the forms moved to formFog() (M7, taller top-hard). Detail
// keeps the softer 60 top-hard (FOG-2): its transparent header over the soft hero
// is intentional, unlike the forms' crisp fields.
const COMPACT_BOTTOM_FOG_ROUTES = ['master-practice-detail']

// Form-only fog (M7, PROMPT №275; joined by finance, PC2b 2026-07-12): the create /
// edit practice + new promocode FORMS carry a TRANSPARENT floating VHeader
// (~88px). The shared pd-top-hard (60) is shorter than the header, so form
// content ghosted UNDER the header's lower half on scroll (the operator's
// "header rides over it on scroll" complaint). Same tuning as compactBottomFog but with the taller
// --velo-fog-pd-top-hard-form so content fully dissolves before the header.
// Finance uses the identical VHeader pattern (the withdraw-funds header,
// i18n:masterScreens.masterFinance.title, with show-back)
// and had the same "too much fog" complaint on its bottom pd —
// moved here rather than to COMPACT_BOTTOM_FOG_ROUTES (that one's tuned for
// practice-detail's non-VHeader hero header). practice-detail stays on
// compactBottomFog. Reuses the fogPx reader; the header stays transparent (no
// solid plate).
// Owner 2026-10-01: master-practice-new LEFT the form grade -- its header
// must read like the master page's (default fog: z1 top gap, z2 hard, the
// visible ~31px fade under the plate). The keyboard-era form grade remains
// for the other form screens.
const FORM_FOG_ROUTES = [
  'master-practice-edit',
  'master-promocode-new',
  'master-finance',
  // [FE-45] Group-create carries the same ~88px transparent floating VHeader
  // (the new-group header, i18n:masterScreens.masterGroupCreate.title,
  // with show-back) -- without the form-grade
  // top-hard its legend/fields ghosted under the header's lower half on
  // scroll. Same treatment, no view-side margin hacks.
  // tz-curator.md §1.5: the school-create form is the same shape (floating
  // new-school header (i18n:masterScreens.masterSchoolCreate.title)
  // over a required-fields legend), so it joins here too.
  'master-group-create',
  'master-school-create',
]
let formFogCache: {
  topGap: number
  fogTopHard: number
  fogBotFade: number
  fogBotHard: number
} | null = null
function formFog() {
  if (formFogCache) return formFogCache
  const cs = rootComputedStyle()
  formFogCache = {
    // Owner 2026-10-01: the form screens' header band read ~17px taller than
    // every other screen (pd-top-gap 25 vs the shared z1 8). The keyboard
    // protection stays in the fog grade (top-hard-form 88, clamped to the
    // clearance); only the dead air above the header normalizes to z1.
    topGap: fogPx(cs, '--velo-fog-z1', 8),
    fogTopHard: fogPx(cs, '--velo-fog-pd-top-hard-form', 88),
    fogBotFade: fogPx(cs, '--velo-fog-list-z3', 48),
    fogBotHard: fogPx(cs, '--velo-fog-list-z4', 0),
  }
  return formFogCache
}

// master-dashboard (DB-1b) + master-profile (PE-1) are HEADERLESS hubs: the
// ROUTES declare meta.headerless (router/index.ts) and MobileLayout pads by
// --velo-fog-headerless-top (34px — the unified result the old negative-topGap
// fixes 88 + (−40) shipped with). The shell carries no headerless code;
// requirement statement: MobileLayout.vue, [FE-3] block at mainStyle.

const fogTuning = computed(() => {
  const name = route.name as string
  if (FORM_FOG_ROUTES.includes(name)) return formFog()
  if (COMPACT_BOTTOM_FOG_ROUTES.includes(name)) return compactBottomFog()
  return CTA_SAFE_FOG_ROUTES.includes(name) ? ctaSafeFog() : {}
})

// Hide the bottom tab bar on detail routes that opt in via `meta.hideTabBar`
// (the design omits the tab bar on master detail screens), OR while the soft
// keyboard is open so it never rides up over a focused input, OR in the
// computer workplace, whose menu stands in for it.
const hideTabBar = computed(() => props.web || route.meta.hideTabBar === true || keyboardOpen.value)
</script>
