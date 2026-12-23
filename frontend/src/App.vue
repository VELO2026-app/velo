<!--
  VELO Frontend -- Root Component (updated: welcome + onboarding gate, FE-39 auto-entry)

  Auth + entry flow on mount:
    1. Show LoadingView while auth initializes, while the entry stage is still
       undecided (stage === null), or while a Telegram logout is in progress
       (isLoggingOut) -- the latter keeps the stub from flashing between
       session clear and the Mini App closing.
    2. The start could not complete (restoreUnreachable) -> LoadingErrorView
       ("try again"): the saved session or the Mini App's initData sign-in got
       no answer (a saved token stays saved for that attempt, FE-474), or the
       bootstrap itself threw -- platform.init() or the first-screen gate, in
       Telegram too (FE-157). The same screen for a signed-in user whose first
       screen's code did not load even after one silent reload (FE-362,
       router/chunkRecovery.ts), or has not come at all for too long (FE-474,
       router/firstScreen.ts; that one goes away if the code arrives).
    3. Not authenticated:
         a Telegram the instance does not know is held (FE-283: the door
         answered 409 telegram_unknown, login_email on; Mini App or browser)
                      -> TelegramPendingView, "I am new" / "I have an
                         account by email" -- before the two below, which
                         would otherwise take it for a failed sign-in;
         in Telegram  -> TelegramStubView (initData sign-in was refused or
                         the session ended). Also a Telegram launch that came
                         without initData (FE-474, platform/launch.ts): the
                         browser sign-in does not work inside a Mini App;
         outside      -> WebStubView (FE-293): no web version for people
                         yet, the way to the bot; or, for the web console's
                         sign-in, a notice of the last attempt and while
                         login_email is on (views/auth/webStub.ts),
                         TelegramLoginView, the ONLY
                         way in from a browser (i18n:auth.loginCta). The
                         sign-in ends on a fresh page load (useAuth.ts), so
                         the stage below is decided with the user already
                         known. On a computer (FE-427) it is WebStubView
                         again, in two columns: the sign-in and the clients'
                         way to the bot.
    4. Authenticated -> a small entry state machine (stage). FE-39: the INITIAL
       stage is decided once initAuth() resolves, not hardcoded:
         onboarding_completed === true  -> 'app'   (returning user: the splash
                                         goes straight to RouterView, where
                                         roleRedirect picks the role dashboard)
         onboarding_completed === false -> 'welcome' (new user: Welcome ->
                                         onboarding carousel -> app)
         FE-81 exception: a new user arriving via a school invite deep link
         (school__ startapp, or the browser address /schools/join/<token>)
         goes straight to 'app' too -- the RouterView then
         renders the invitation screen, and the join view runs the onboarding
         carousel itself after the join (FE-83), landing in the joined school
         when it finishes (FE-84).
         FE-195: the invitation alone is open to them. Any way out of it
         without the onboarding done (declined, a dead link, "open" of a
         school joined before, the browser's Back) meets the onboarding, and
         the screen they were going to opens after it.

  Flow transitions:
    - Initial: after initAuth() resolves (decideInitialStage).
    - WelcomeView @enter:
        onboarding_completed === true  -> stage 'app'      (defensive fallback)
        onboarding_completed === false -> stage 'onboarding' (new user)
    - OnboardingView @done (completed; flag already persisted)
        -> stage 'app'

  The stage lives in component state (not the router), matching how
  LoadingView and the sign-in screens already gate access outside the router.
  A page reload re-runs auth and re-decides the stage -- a returning user
  lands directly in the app again. FE-39 supersedes the old "Welcome on
  every open" decision: Welcome is now the new-user entry screen only.

  VToast is mounted once here -- renders all toast notifications
  triggered via useToast() composable from any component. BotAccessHint is
  mounted next to it: shown once after a browser sign-in that did not give
  the bot the right to write.
-->

<template>
  <!-- Single safe-area frame around every gated screen (see AppFrame). -->
  <AppFrame :wide="wideFrame">
    <!-- Stage changes crossfade (styles/motion.css «velo-stage»): the leaving
         stage is lifted out of flow and fades over the arriving one. The
         splash is the exception (FE-426): it draws nothing over the next
         screen, except its logo before Welcome, which draws the same one.
         Simultaneous, not out-in -- no added wait on the way in. -->
    <Transition name="velo-stage">
      <LoadingView v-if="screen === 'loading'" />
      <LoadingErrorView v-else-if="screen === 'error'" />
      <TelegramPendingView
        v-else-if="screen === 'pending' && authStore.heldTelegram"
        :held="authStore.heldTelegram"
      />
      <TelegramStubView v-else-if="screen === 'telegram-stub'" />
      <WebStubView
        v-else-if="screen === 'web-stub' || screen === 'login-columns'"
        :destination="loginDestination"
        :sign-in="screen === 'login-columns'"
      />
      <TelegramLoginView v-else-if="screen === 'login'" />
      <WelcomeView v-else-if="screen === 'welcome'" @enter="onWelcomeEnter" />
      <OnboardingView v-else-if="screen === 'onboarding'" @done="onOnboarded" />
      <RouterView v-else />
    </Transition>
  </AppFrame>
  <!-- VToast teleports to body (overlay); kept outside the frame. -->
  <VToast />
  <BotAccessHint v-if="isAuthenticated && botAccessHint" @close="botAccessHint = false" />
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { firstScreenReady, firstScreenStalled } from '@/router/firstScreen'
import { firstScreenFailed, unreachableNavigations } from '@/router/chunkRecovery'
import { launchedByTelegram } from '@/platform/launch'
import { startAnalytics } from '@/platform/analytics'
import { useAuth, opensOnSchoolInvite, loginDestination, loginNotice } from '@/composables/useAuth'
import { useAuthStore } from '@/stores/auth'
import { applyUserLanguage, clearLocaleHint, setSignedOutLocale, t } from '@/locales'
import { platform } from '@/platform'
import { useBackgroundStabilizer } from '@/composables/useBackgroundStabilizer'
import { useViewportGeometry } from '@/composables/useViewportGeometry'
import { useKeyboardDismiss } from '@/composables/useKeyboardDismiss'
import { useOverlayBackButton } from '@/composables/useOverlayBackButton'
import { provideKeyboardFieldScroll } from '@/composables/useKeyboardFieldScroll'
import { startRoleFreshnessPoll } from '@/composables/useRoleFreshness'
import { provideToast } from '@/composables/useToast'
import { VToast } from '@/components/ui'
import AppFrame from '@/components/layout/AppFrame.vue'
import LoadingView from '@/views/auth/LoadingView.vue'
import LoadingErrorView from '@/views/auth/LoadingErrorView.vue'
import TelegramStubView from '@/views/auth/TelegramStubView.vue'
import TelegramLoginView from '@/views/auth/TelegramLoginView.vue'
import { showsSignInColumns, showsWebStub } from '@/views/auth/webStub'
import { useMastersOnlyStub } from '@/composables/useMastersOnlyStub'
import { masterWebWide } from '@/utils/masterWeb'
import BotAccessHint from '@/views/auth/BotAccessHint.vue'
import WelcomeView from '@/views/auth/WelcomeView.vue'
import OnboardingView from '@/views/auth/OnboardingView.vue'

// FE-283: the choice after an unknown Telegram loads when there is one to ask
// about -- the login screen is in the startup bundle (and the PWA precache,
// src/pwa/precache-shell.ts); a screen most launches never show is not.
const TelegramPendingView = defineAsyncComponent(
  () => import('@/views/auth/TelegramPendingView.vue'),
)
// FE-293: the web stub loads when a browser visitor is shown it -- a person
// who opens the app (in Telegram, or signed in) never pays for it, and the
// startup bundle and the PWA precache stay as they were.
const WebStubView = defineAsyncComponent(() => import('@/views/auth/WebStubView.vue'))

const { isReady, isAuthenticated, isLoggingOut, restoreUnreachable, botAccessHint, initAuth } =
  useAuth()
const authStore = useAuthStore()
const router = useRouter()
const inTelegram = platform.name === 'telegram'

// tz-i18n 0.3: the server owns the language (User.language, normalized by
// the backend to en/ru/uk); the UI follows it the moment the user record
// arrives or changes (profile edit, phase-5 switcher).
watch(
  () => authStore.user?.language,
  (language) => {
    // Logout (user -> null): drop the boot hint and return to the signed-out
    // language (the browser's when the instance offers it, else the default)
    // -- a signed-out device must not keep the personal language.
    if (language == null) {
      clearLocaleHint()
      void setSignedOutLocale()
      return
    }
    applyUserLanguage(language)
  },
)

// No locale warm-up here (FE-157): warming every locale two seconds after
// mount cost each session about 85 KB gzip in some 40 requests for a switch
// few users make. The language switcher warms its own rows instead
// (TimezoneSettingsView: when the screen opens and on a row's finger-down).

// Pin the fixed photo-background against the iOS/Telegram keyboard viewport
// shift (the "dancing background"). Mounted once here, on the app root.
useBackgroundStabilizer()

// PROMPT №657: the ONE live viewport/keyboard reader -- --velo-vvh,
// --velo-vv-offset, html.is-keyboard-open, and the reactive refs every other
// consumer (composer position, tab bar, autogrow, the debug panel) now reads
// instead of touching window.visualViewport / the tma.js viewport SDK
// themselves. See the file's own header for what this replaces.
useViewportGeometry()

// GLOBAL tap-to-dismiss keyboard (batch L, B1): one app-level owner replacing
// the per-view dismissKeyboardOnBlank copies. Installed once here.
useKeyboardDismiss()

// FE-233: while a modal, sheet or confirm dialog is open, Telegram's native
// Back button is shown and closes the top one (a guarded form asks first).
useOverlayBackButton()

// FE-143: the kit field-scroll seam -- provides the real keyboard-aware
// focus-scroll factory once at the root. Every useKeyboardFieldScroll()
// below (views and shared pickers today, the kit's VInput/VTextarea after
// the P6 move) resolves to it through @velo/ui; without a provider the kit
// seam is a silent no-op, so this line is what keeps the feature alive.
provideKeyboardFieldScroll()

// FE-141: the ONE toast provider -- VToast and every useToast() caller in
// the tree below inject this instance instead of reaching for the module
// singleton (the seam VToast needs before it can move to @velo/ui, P6c).
const toast = provideToast()

// FE-362: a screen was asked for, its code did not load and the server does
// not answer -- the app stays where it is and says why nothing opened.
watch(unreachableNavigations, () => toast.error(t('common.connProblem')))

/**
 * Entry stage after a successful auth. Null until initAuth() resolves and
 * picks the initial stage; while null the gate keeps showing the splash
 * (LoadingView), so no frame renders an empty app or the wrong screen.
 */
type EntryStage = 'welcome' | 'onboarding' | 'app'
const stage = ref<EntryStage | null>(null)

const mastersOnly = useMastersOnlyStub()

// FE-195: this start is a new user's on a school invitation, let in ahead of
// the onboarding. Only such a start is watched: an account whose flag is reset
// in the middle of a session is not thrown out of its screen.
const route = useRoute()
const aheadOfOnboarding = ref(false)
/** What they may see before the onboarding: the invitation, and "try again" on the way to it. */
const BEFORE_ONBOARDING = new Set<unknown>(['school-join', 'auth-error'])
const leftInvitation = computed(
  () =>
    aheadOfOnboarding.value &&
    !authStore.user?.onboarding_completed &&
    // No match yet: the router is still on its way to the invitation.
    route.matched.length > 0 &&
    !BEFORE_ONBOARDING.has(route.name),
)

// FE-427: which sign-in screen a browser visitor gets, decided once.
const signInScreen = showsSignInColumns() ? 'login-columns' : 'login'

/** The screen the gate shows (the order of the header's list). */
type GateScreen =
  | 'loading'
  | 'error'
  | 'pending'
  | 'telegram-stub'
  | 'web-stub'
  | 'login'
  | 'login-columns'
  | EntryStage

/**
 * The one decision of the gate: the template and the frame both read it, so
 * the two cannot drift apart.
 *
 * @remarks Signed out, outside Telegram: the web stub, unless the sign-in
 * screen is due (FE-293, views/auth/webStub.ts) -- the web console's sign-in,
 * login_email on, or a notice of the last attempt to word (a return from
 * Telegram refused or expired).
 */
const screen = computed<GateScreen>(() => {
  if (!isReady.value || isLoggingOut.value) return 'loading'
  // FE-362, FE-474: ahead of the stage -- the first-screen gate may still be
  // waiting for a navigation that has already failed, or does not end.
  if (isAuthenticated.value && (firstScreenFailed.value || firstScreenStalled.value)) return 'error'
  if (stage.value === null) return 'loading'
  if (restoreUnreachable.value) return 'error'
  if (!isAuthenticated.value) {
    if (authStore.heldTelegram) return 'pending'
    if (inTelegram || launchedByTelegram()) return 'telegram-stub'
    return showsWebStub(loginDestination.value, loginNotice.value) ? 'web-stub' : signInScreen
  }
  // FE-411: the app at a computer is for the master and the admin roles.
  if (mastersOnly.value) return 'web-stub'
  if (stage.value === 'app' && leftInvitation.value) return 'onboarding'
  return stage.value
})

// FE-262: a web screen (route meta.web -- the /admin zone) spans the whole
// window instead of the phone column, once the app itself is on screen. So
// does the web stub (FE-293): two columns on a laptop, as does the sign-in with
// the way to the bot beside it (FE-427). And so does the master's computer
// workplace while it is open (FE-411).
const wideFrame = computed(
  () =>
    screen.value === 'web-stub' ||
    screen.value === 'login-columns' ||
    (screen.value === 'app' && (route.meta.web === true || masterWebWide())),
)

/**
 * FE-39: pick the entry stage once auth is ready. A returning user
 * (onboarding already completed) skips Welcome entirely -- the splash
 * transitions straight into the app, where the router's roleRedirect sends
 * them to their role dashboard (or consumes a pending deep link). New users
 * still land on Welcome first; a missing flag falls back to 'welcome',
 * never to the dashboard.
 *
 * FE-81: the one exception is a school invite deep link, from Telegram or
 * (FE-289) from a browser address. The router has already navigated, or is
 * about to, to the standalone invitation screen, so the gate opens
 * the app around it: the user sees the invite copy
 * (i18n:masterScreens.schoolJoin.invited.title) BEFORE any
 * onboarding, and the join view runs the carousel after the join (FE-83),
 * landing in the joined school when it finishes (FE-84).
 */
function decideInitialStage(): EntryStage {
  if (authStore.user?.onboarding_completed) return 'app'
  if (opensOnSchoolInvite()) {
    aheadOfOnboarding.value = true
    return 'app'
  }
  return 'welcome'
}

/**
 * The welcome screen sign-in button (i18n:auth.enter). New users go through
 * the onboarding carousel; returning users (onboarding already completed) go
 * straight to the app. Since FE-39 Welcome is the NEW-user entry only, so the
 * completed branch here is a defensive fallback, not a reachable path.
 */
function onWelcomeEnter(): void {
  const completed = authStore.user?.onboarding_completed ?? false
  stage.value = completed ? 'app' : 'onboarding'
}

/** The onboarding is done: the app opens on the route the person was going to. */
function onOnboarded(): void {
  aheadOfOnboarding.value = false
  stage.value = 'app'
}

onMounted(() => {
  // FE-39: once initAuth() resolves, decide whether the splash hands off to
  // the app directly (returning user) or to the Welcome screen (new user).
  // First-screen gate (router/firstScreen.ts): a returning user's splash
  // hands over only once the route is resolved and the first screen's data,
  // dock and insets are in (capped) -- the screen paints once, finished.
  void initAuth().then(async () => {
    const next = decideInitialStage()
    try {
      if (next === 'app' && isAuthenticated.value) await firstScreenReady(router)
    } catch {
      // A throwing first-screen gate must not strand the splash: show the
      // "try again" screen (LoadingErrorView) instead.
      restoreUnreachable.value = true
    }
    stage.value = next
    // FE-491: PostHog on an instance that has it, once the first screen is
    // in; it knows the account's id and role only (platform/analytics.ts).
    void startAnalytics(() =>
      authStore.user ? { id: authStore.user.id, role: authStore.user.role } : null,
    )
  })
  // T21-4/T21-5 (PROMPT №546): foreground-only poll so a role/master-
  // application change is picked up even if the session never navigates
  // again while parked on one screen. Safe to start before auth resolves --
  // each tick's fetchMe() already no-ops without a session token.
  startRoleFreshnessPoll()
})
</script>
