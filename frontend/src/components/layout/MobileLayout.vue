<!--
  VELO Frontend -- MobileLayout Component (Phase F2.1)

  Telegram safe area is NO LONGER handled here -- it is applied once, app-wide,
  by AppFrame (see components/layout/AppFrame.vue) which wraps everything in
  App.vue. MobileLayout just lays out header / scrollable main / tab bar inside
  the area AppFrame already padded. Heights are 100% (not 100dvh) so the layout
  fills the space BELOW AppFrame's safe-area padding instead of overflowing it.
-->

<template>
  <div class="mobile-layout" :class="{ 'mobile-layout--fill': fill }">
    <slot name="header" />
    <!-- Floating header island (G-1): VHeader (and tab-screen headings) teleport
         themselves here so they sit ABOVE the masked feed instead of being eaten
         by the fog. MUST be rendered BEFORE <main> so the teleport target exists
         in the DOM before the slotted view (which teleports into it) mounts.
         The views also use <Teleport defer> as a second safeguard, but keeping
         the target first in source order makes the dependency explicit and
         avoids the first-mount "Invalid Teleport target" crash. The layer is
         absolutely positioned, so its DOM order does not change where it paints.
         Empty until a screen's header mounts; click-through, the header's own
         interactive bits re-enable taps. Its measured height drives the feed's
         top clearance (see mainStyle). -->
    <div ref="islandEl" class="mobile-layout__island" />
    <main
      ref="mainEl"
      class="mobile-layout__main"
      :class="{
        'mobile-layout__main--fill': fill,
        'mobile-layout__main--fog': fogged,
        // Keyboard-cap marker (root-static): fill-mode screens own their
        // keyboard handling directly and must NOT be capped by the shared rule.
        'velo-kbd-scroll': !fill,
      }"
      :style="fill ? undefined : mainStyle"
      @scroll.passive="rememberScroll"
      @touchstart.passive="cancelRestore"
      @wheel.passive="cancelRestore"
    >
      <slot />
    </main>
    <VTabBar
      v-if="!hideTabBar"
      :items="tabs"
      :active="activeTab"
      @navigate="onTabNavigate"
      @intent="$emit('intent', $event)"
    />
  </div>
</template>

<script setup lang="ts">
import { nextFrame, prefersReducedMotion, rootComputedStyle } from '@/platform/dom'
import { historyPosition } from '@/platform/history'
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { lastNavigationWasPop } from '@/router/viewTransition'
import { useRoute } from 'vue-router'
import VTabBar from '@/components/layout/VTabBar.vue'
import type { TabItem } from '@/router/tabs'
import { provideFloatingHeader } from '@/components/layout/useFloatingHeader'

// Host the floating-header island; headers teleport into it (see useFloatingHeader).
provideFloatingHeader()

// Measure the island so the feed clears EXACTLY its height -- any header content
// (a short greeting or a tall title+weekstrip) gets the right top clearance with
// no hardcoded per-screen numbers.
//
// We watch the island with BOTH a ResizeObserver (size changes) AND a
// MutationObserver (children added/removed). Screen headers arrive via <Teleport>
// AFTER mount, so the island grows from 0 -> content height as a child insertion;
// a ResizeObserver alone can miss/throttle that (e.g. a backgrounded tab), which
// left the feed underlapping the header. The MutationObserver catches the teleport
// insertion reliably, and we also measure once on nextTick after mount.
const islandEl = ref<HTMLElement | null>(null)
const islandH = ref(0)

// FE-327: whether the feed dissolves under the floating header. The header is
// click-through and has no plate of its own (the design has none, and the page
// behind it is a photo or a gradient no fill could match), so on a screen that
// scrolls under it the only protection is the top fog mask: it cuts the text
// away where the header sits and lets the page's own background show. The mask
// used to be opt-in per route (the shells' FOG_ROUTES), and every screen
// missing from those lists showed its text through the header (user-notifications,
// user-security, ...). The cause is common, so the rule is too: a header in the
// island means the mask. The shells' lists still decide the tuning and the
// bottom clearance of the screens they name; fill mode owns its own fog.
const fogged = computed(() => !props.fill && (props.fog === true || islandH.value > 0))

// The scrollable feed. __main persists across child-route changes (the shell
// stays mounted), so without an explicit reset a new screen opens at the previous
// screen's scroll position (e.g. returning to the dashboard after check-in landed
// mid-feed). A NEW entry (push/replace) starts at the top; going BACK/forward
// through history returns to where that entry was left -- keyed by the history
// position, remembered while scrolling. The scroll is set while the stage is
// invisible (tab fade-out / before the new snapshot), so it never visibly jumps.
const mainEl = ref<HTMLElement | null>(null)
const route = useRoute()
const scrollMemory = new Map<number, number>()
let entryKey = historyPosition()
let lastPath: string | null = route.path
/** A restore target the content was not tall enough for yet (data still
 * arriving); retried for a short while, dropped as soon as the user scrolls. */
let pendingRestore: { top: number; until: number } | null = null
const RESTORE_WINDOW_MS = 1200

function rememberScroll(): void {
  if (entryKey !== null && mainEl.value) scrollMemory.set(entryKey, mainEl.value.scrollTop)
}

function cancelRestore(): void {
  pendingRestore = null
}

async function retryRestore(): Promise<void> {
  while (pendingRestore && Date.now() < pendingRestore.until) {
    await nextFrame()
    const el = mainEl.value
    if (!el || !pendingRestore) return
    if (el.scrollHeight - el.clientHeight >= pendingRestore.top) {
      el.scrollTo({ top: pendingRestore.top })
      pendingRestore = null
      return
    }
  }
  pendingRestore = null
}

/** Tab roots keep their own scroll, like a native tab bar: leaving the
 * calendar mid-list and coming back via the dock lands on the same spot.
 * Keyed by the tab's path; only a dock hop (`tab root -> tab root`) reads it. */
const tabScroll = new Map<string, number>()
const isTabRoot = (path: string): boolean => props.tabs.some((tab) => tab.to === path)

watch(
  () => route.fullPath,
  () => {
    pendingRestore = null
    entryKey = historyPosition()
    const fromTab = lastPath !== null && isTabRoot(lastPath)
    // pre-flush: the DOM still shows the screen being left.
    if (fromTab && lastPath !== null && mainEl.value) {
      tabScroll.set(lastPath, mainEl.value.scrollTop)
    }
    const tabHop = fromTab && isTabRoot(route.path)
    lastPath = route.path
    const saved =
      entryKey !== null && lastNavigationWasPop()
        ? scrollMemory.get(entryKey)
        : tabHop
          ? tabScroll.get(route.path)
          : undefined
    void nextTick(() => {
      const el = mainEl.value
      if (!el) return
      el.scrollTo({ top: saved ?? 0 })
      if (saved !== undefined && el.scrollTop < saved - 1) {
        pendingRestore = { top: saved, until: Date.now() + RESTORE_WINDOW_MS }
        void retryRestore()
      }
    })
  },
)
let ro: ResizeObserver | null = null
let mo: MutationObserver | null = null
function measureIsland(): void {
  islandH.value = islandEl.value?.offsetHeight ?? 0
}
onMounted(() => {
  if (!islandEl.value) return
  ro = new ResizeObserver(measureIsland)
  ro.observe(islandEl.value)
  mo = new MutationObserver(measureIsland)
  mo.observe(islandEl.value, { childList: true, subtree: true, characterData: true })
  void nextTick(measureIsland)
})
onBeforeUnmount(() => {
  ro?.disconnect()
  mo?.disconnect()
  ro = null
  mo = null
})

const props = defineProps<{
  tabs: TabItem[]
  activeTab?: string
  fill?: boolean
  /** Hide the bottom tab bar (e.g. the diary is an immersive full-screen mode
   *  that has its own exit in the "..." menu instead of tab navigation). */
  hideTabBar?: boolean
  /** Edge-to-edge fog mask: content dissolves at the top edge. A screen with a
   *  floating header gets the TOP mask whether it asks or not (see `fogged`,
   *  FE-327), so a header never lies on raw text; this flag adds the screen to
   *  the shell's tuned fog list (the hideTabBar bottom clearance and the
   *  per-screen zones follow it). Headerless screens (the profile hub) and fill
   *  mode stay unmasked. Clearance (top island + bottom tab bar) is applied
   *  regardless of fog; this flag and the island only toggle the fade mask. */
  fog?: boolean
  /** Per-screen fog tuning. All optional — omitting any falls back to the token
   *  defaults (--velo-fog-z1..z4, read below), so every existing fog screen is
   *  byte-identical. Only the practice-detail screen overrides these
   *  (operator-tuned 2026-06-09) so its hero lands softer under the header and
   *  the CTA stays crisp over the tabbar.
   *    topGap     — px added below the measured header island (clearance). --velo-fog-z1.
   *    fogTopHard — fully-transparent top zone (px). --velo-fog-z2.
   *    fogBotFade — bottom fade zone (px). --velo-fog-z3.
   *    fogBotHard — fully-transparent bottom zone under the tab bar (px). --velo-fog-z4. */
  topGap?: number
  fogTopHard?: number
  fogBotFade?: number
  fogBotHard?: number
}>()

// Default fog tuning lives in --velo-fog-z1..z4 (variables.css) — the single
// tuning source, mirroring the per-screen --velo-fog-pd-* override that UserShell
// reads. Read once + memoized. Fallbacks equal the token values so the fog is
// byte-identical if the custom props are unavailable (e.g. the unit-test DOM).
let fogDefaultsCache: {
  topGap: number
  topHard: number
  botFade: number
  botHard: number
  // Compact bottom zone for fog screens that also hide the tab bar — the default
  // botFade/botHard (160px) is sized for the tab-bar clearance and would float
  // the fade ~136px above a hideTabBar list's true bottom. See --velo-fog-list-*.
  listBotFade: number
  listBotHard: number
  // Top clearance for HEADERLESS screens (route meta.headerless) — the semantic
  // token, read here so every headerless route shares one source. See
  // --velo-fog-headerless-top and the [FE-3] block at mainStyle.
  headerlessTop: number
} | null = null
function fogDefaults() {
  if (fogDefaultsCache) return fogDefaultsCache
  const cs = rootComputedStyle()
  const tok = (name: string, fallback: number): number => {
    const v = parseInt(cs.getPropertyValue(name), 10)
    return Number.isFinite(v) ? v : fallback
  }
  fogDefaultsCache = {
    topGap: tok('--velo-fog-z1', 8),
    topHard: tok('--velo-fog-z2', 40),
    botFade: tok('--velo-fog-z3', 70),
    botHard: tok('--velo-fog-z4', 90),
    listBotFade: tok('--velo-fog-list-z3', 48),
    listBotHard: tok('--velo-fog-list-z4', 0),
    headerlessTop: tok('--velo-fog-headerless-top', 34),
  }
  return fogDefaultsCache
}

// Vertical padding + fog zones for __main. CLEARANCE is always applied so the
// content never hides under the floating header island (top) or the floating
// tab bar (bottom); the FADE MASK is layered on top only when `fog` is set
// (see .mobile-layout__main--fog). Horizontal rail padding lives in the CSS.
//
//   top    -> measured island height + gap (floating header), else a small base
//   bottom -> clear the floating tab bar when present, else a small base
//   fog-*  -> mask fade zones, aligned to the clearances (used only with --fog)
//
// Pre-measurement fallback (islandH===0 race): clear the floating VHeader's REAL
// rendered height instead of a too-small base, so a back-button screen
// (PracticeReviewsView, or the withdrawal screen
// i18n:masterScreens.masterFinance.title) doesn't underlap its header before
// the island is measured. Derived from VHeader.vue (floating):
// --velo-fog-headerless-top=20 +
// the 40px back row + padding-bottom --space-2=8 ≈ 68px. The measured
// islandH>0 path stays unchanged. (operator PROMPT №164; retuned 2026-09-30
// when the header's bottom pad moved to --space-2.)
const HEADER_FALLBACK = 68
const mainStyle = computed(() => {
  const d = fogDefaults()
  const topGap = props.topGap ?? d.topGap
  const topHard = props.fogTopHard ?? d.topHard
  // When the tab bar is hidden there is no 160px bar to clear, so the bottom fog
  // zone shrinks to the compact list tuning (unless a screen overrides it). An
  // explicit fogBot* prop always wins (e.g. practice-detail's operator tuning).
  const botFade = props.fogBotFade ?? (props.hideTabBar ? d.listBotFade : d.botFade)
  const botHard = props.fogBotHard ?? (props.hideTabBar ? d.listBotHard : d.botHard)
  // [FE-3] Requirement: headerless top clearance (capability: layout-fog)
  // A screen whose route declares meta.headerless SHALL NOT reserve header
  // clearance: its top clearance SHALL be exactly --velo-fog-headerless-top,
  // NOT the HEADER_FALLBACK + z1 gap (≈104px phantom band).
  //
  // Scenario: a headerless route (user-booking-confirmed, master-dashboard,
  // master-profile — no VHeader ever teleports there)
  // - WHEN route.meta.headerless === true
  // - THEN main pads by the token only — no island measurement, no fallback,
  //   no gap arithmetic.
  //
  // Rationale: the route declaration is the ONLY holder of "this screen will
  // never have a header" that is known SYNCHRONOUSLY at first paint (any
  // teleport-based signal cannot tell "not yet" from "never"; that race is
  // exactly what HEADER_FALLBACK exists to cover on headered screens). Replaces
  // the retired negative-topGap compensation (88 + (−40)), which coupled two
  // magic numbers. If a screen ever gains a header, drop the meta on its route.
  const top =
    route.meta.headerless === true
      ? d.headerlessTop
      : islandH.value > 0
        ? islandH.value + topGap
        : HEADER_FALLBACK + topGap
  // Bottom clearance: clear the floating tab bar (160) when present; without it,
  // a fog list pads exactly to its bottom fade zone so the last item rests crisp
  // and only dissolves on scroll; a plain (no-fog) detail keeps a small 24 base.
  // Plus the home indicator's inset (--velo-safe-bottom, global.css), which
  // the tab bar adds to its own offset too (FE-240: the last CTA rested on
  // the indicator).
  const bottom = props.hideTabBar ? (props.fog ? botFade + botHard : 24) : 160
  // [FE-3] The fog's hard zone must never reach PAST the clearance: on the
  // headerless dashboard (top = 34) the default topHard (40) overlapped the
  // first 6px of content — the top of the first heading's glyphs was masked
  // away (a Cyrillic capital letter Be was clipped). Clamp the mask to the
  // padding: content at rest is
  // always fully opaque; scrolled content still dissolves across [0, top].
  const topHardEff = Math.min(topHard, top)
  return {
    paddingTop: `${top}px`,
    paddingBottom: `calc(${bottom}px + var(--velo-safe-bottom))`,
    '--fog-top-hard': `${topHardEff}px`,
    '--fog-top-fade': `${Math.max(0, top - topHardEff)}px`,
    '--fog-bot-fade': `${botFade}px`,
    '--fog-bot-hard': `${botHard}px`,
  }
})

const emit = defineEmits<{
  navigate: [to: string]
  /** Finger down on a tab (VTabBar): the shell warms that screen. */
  intent: [to: string]
}>()

/** A tap on the tab that is already open scrolls it back to the top (the
 * native tab-bar convention) instead of a no-op navigation. */
function onTabNavigate(to: string): void {
  if (to === route.path) {
    mainEl.value?.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    return
  }
  emit('navigate', to)
}
</script>

<style scoped>
.mobile-layout {
  display: flex;
  flex-direction: column;
  /* Fill the height AppFrame gives us (below its safe-area padding). */
  min-height: 100%;
  /* Anchor for the floating tab bar (absolute) so the feed scrolls under it. */
  position: relative;
  background: transparent;
  box-sizing: border-box;
}

.mobile-layout--fill {
  height: 100%;
  min-height: 0;
}

.mobile-layout__main {
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  /* Hide the scrollbar (same as the diary feed — "scrollbar hidden app-wide").
     Otherwise the scrollbar gutter (global.css thin 4px) insets the SCROLLING
     content on the right, while the floating header island and the tab bar live
     in non-scrolling absolute layers at the true rail — so cards/selectors drift
     ~scrollbar-width to the right of the chrome. Hiding it keeps every element on
     the single --velo-rail-pad-x rail. */
  scrollbar-width: none; /* Firefox / standard */
  -ms-overflow-style: none; /* legacy Edge */
  /* 24px content rail on both sides (Figma). Vertical padding (top island
     clearance + bottom tab-bar clearance) comes from mainStyle inline so it can
     react to the measured island height. */
  padding-left: var(--velo-rail-pad-x);
  padding-right: var(--velo-rail-pad-x);
  /* View Transitions layers (router/viewTransition.ts, global.css): the page
     and the header island crossfade separately; the dock is named in VTabBar. */
  view-transition-name: velo-page;
}

.mobile-layout__main::-webkit-scrollbar {
  display: none; /* WebKit / Blink (Telegram webview) */
}

/* An open sheet/modal (useBodyScrollLock) freezes the real scroller too --
   body overflow alone let the feed scroll through on iOS. */
html.velo-scroll-locked .mobile-layout__main {
  overflow: hidden;
}

/* Edge-to-edge fog: TOP-ONLY fade mask for long scrolling lists. Opt-in via
   the `fog` prop. The top fade zone (--fog-top-*) is set by mainStyle and
   aligned to the clearance padding, so content dissolves exactly at the
   padded edge under the floating header island.
   [LOOK-TEST, owner pass 2026-09-06] The BOTTOM fade is REMOVED for the
   liquid-glass dock pill experiment: content runs crisp to the bottom edge
   and scrolls under the hanging pill, which frosts it. The --fog-bot-* vars
   mainStyle still publishes are temporarily unused. Which screens get this
   class is each shell's FOG_ROUTES list (UserShell, MasterShell): the feeds,
   practice detail and the forms (check-in, feedback, reflection, support,
   edit-profile, timezone) do; the user profile hub does not. A form stays
   usable because the mask is top-only -- its in-flow footer and actions sit
   below the fade and stay fully opaque. */
.mobile-layout__main--fog {
  -webkit-mask-image: linear-gradient(
    to bottom,
    transparent 0,
    transparent var(--fog-top-hard),
    var(--velo-fog-color) calc(var(--fog-top-hard) + var(--fog-top-fade))
  );
  mask-image: linear-gradient(
    to bottom,
    transparent 0,
    transparent var(--fog-top-hard),
    var(--velo-fog-color) calc(var(--fog-top-hard) + var(--fog-top-fade))
  );
}

/* A full-screen result takeover (ResultScreen: the check-in / feedback /
   reflection success screens, the practice sold-out screen) is position:fixed,
   but it is still a DOM descendant of this scroller, and a mask clips every
   descendant -- fixed ones too. Under the fog mask its top ~76px painted as the
   page background instead of white (FE-261). The mask is dropped while such a
   screen is inside. Specificity (0,3,0) beats the keyboard-open fog rule in
   global.css (0,2,1), so an open keyboard cannot bring the mask back. Engines
   without :has() (before iOS 15.4 / Chrome 105) discard the whole rule and keep
   the strip, as before. Keyed on ResultScreen's root class -- keep it in sync. */
.mobile-layout__main--fog:has(.result-screen) {
  -webkit-mask-image: none;
  mask-image: none;
}

/* Floating header island layer: pinned to the top of the (padded) frame,
   OUTSIDE the masked __main so the fog never eats the header. Click-through;
   VHeader's interactive bits (back button, action slot) re-enable taps. */
.mobile-layout__island {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: var(--z-sticky);
  pointer-events: none;
  view-transition-name: velo-header;
}

.mobile-layout__main--fill {
  overflow: hidden;
  min-height: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  /* Fill screens (diary) own their layout + fog -- opt out of the shared one. */
  -webkit-mask-image: none;
  mask-image: none;
}
</style>
