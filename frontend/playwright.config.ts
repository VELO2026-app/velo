// =============================================================================
// VELO Frontend -- Playwright e2e (FE-157 5A.2 smoke, FE-161 sweep)
// =============================================================================
//
// Two contours, one config (docs/agents/e2e.md):
//
//   smoke   e2e/*.spec.ts -- scenarios and the crash-detector self-checks on
//           the build under `vite preview`, the API mocked at the network
//           layer (e2e/support/api.ts). No backend. CI builds it with the
//           synthetic skin package; e2e/skin.spec.ts needs one (FE-230):
//             node scripts/make-test-skin.mjs public/skin && pnpm build
//             pnpm e2e:smoke    (then: node scripts/apply-skin.mjs --remove)
//
//   smoke-alt -- the diary and long-word specs on a build in the `alt` layout
//           mode (FE-341), CI runs it after `smoke`:
//             node scripts/make-test-skin.mjs public/skin --alt-layouts && pnpm build
//             pnpm e2e:smoke-alt
//
//   sweep   e2e/sweep/ -- every route of the router under every role that may
//           open it, against a REAL backend with the `e2e` seed profile. The
//           `sweep-setup` project logs in once per role and collects the ids
//           the parameterized routes need (e2e/stack/stack.setup.ts).
//             pnpm e2e:sweep        (the stack must be up)
//           E2E_BASE_URL picks the frontend: default the `vite preview` below
//           (its /api proxy goes to :8000), http://localhost:5173 for the
//           velo-dev stand. E2E_API_URL is the backend for the setup's own
//           calls (default http://127.0.0.1:8000).
//   sweep-layout-390 / -320 / -430 -- the same screens launched as Telegram
//           fullscreen on an iPhone (safe-area insets) at one screen size
//           each, judged by the layout detector as well (FE-240,
//           docs/agents/e2e.md).
//   sweep-console -- every /console screen in a desktop browser window of
//           three sizes (e2e/support/console-sizes.ts), judged by the layout
//           detector with the web window's rules (FE-275, docs/agents/e2e.md).
//   sweep-master -- the master's computer workplace the same way, and the way
//           in from a computer through the Telegram sign-in (FE-425).
//   sweep-webkit -- the same on WebKit (Telegram on iOS); nightly, or on demand.
//   smoke-webkit -- the pinch lock (FE-343), the lost-chunk recovery (FE-362)
//           and the diary's keyboard specs on WebKit with an iPhone profile;
//           on demand, no backend (the smoke build, API mocked).
//
// Every test of every project runs under the crash detector (e2e/support/test.ts).
// No retries anywhere: a retry would turn a flaky scenario green, and a crash
// that reproduces every other run is a race, not a flake.
// =============================================================================

import { defineConfig, devices } from '@playwright/test'
import { LAYOUT_SIZES } from './e2e/support/layout-sizes'

// VISUAL_DIST: serve another build (e2e/visual/run.sh shoots the base and the
// head build one after the other, on the same port: the HAR matches by URL).
const PORT = 4173
const DIST = process.env.VISUAL_DIST ?? 'dist'
const PREVIEW_URL = `http://127.0.0.1:${PORT}`
const BASE_URL = process.env.E2E_BASE_URL ?? PREVIEW_URL
const CI = !!process.env.CI
// The sweeps of the computer screens, the web console and the master's
// workplace: their own projects, not the phone projects' business.
const CONSOLE_SPEC = 'sweep/console*.spec.ts'
const MASTER_WEB_SPEC = 'sweep/master-web.spec.ts'
const COMPUTER_SPECS = [CONSOLE_SPEC, MASTER_WEB_SPEC]

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: CI,
  retries: 0,
  reporter: [
    CI ? ['github'] : ['list'],
    ['./e2e/support/crash-reporter.ts'],
    ['./e2e/support/layout-reporter.ts'],
    ...(CI ? [] : [['html', { open: 'never' }] as const]),
  ],
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: BASE_URL,
    // The PWA service worker would answer from its precache and bypass the
    // route mocks.
    serviceWorkers: 'block',
    // Fixed locale/zone: scenarios assert on English copy and local dates.
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
    ...devices['Pixel 7'],
  },
  projects: [
    {
      name: 'smoke',
      testMatch: '*.spec.ts',
      testIgnore: ['sweep/**', 'stack/**', 'visual/**', 'a11y/**'],
      use: { baseURL: PREVIEW_URL },
    },
    {
      // FE-341: the specs whose screen the skin's `layouts` may draw another
      // way, on a build where every family is `alt` (make-test-skin.mjs
      // --alt-layouts). `smoke` never renders the *Alt components.
      name: 'smoke-alt',
      testMatch: ['diary-*.spec.ts', 'long-word-overflow.spec.ts', 'skin.spec.ts'],
      use: { baseURL: PREVIEW_URL },
      metadata: { layout: 'alt' },
    },
    {
      // FE-343: the pinch lock on WebKit with an iPhone profile -- the engine
      // that ignores `user-scalable=no` -- plus (FE-362) the recovery from a
      // lost chunk, which WebKit remembers where Chromium asks again, and the
      // diary's keyboard specs. On demand
      // (CI installs Chromium only; its `smoke` run covers the same specs on a
      // Pixel):
      //   pnpm exec playwright test --project=smoke-webkit
      name: 'smoke-webkit',
      testMatch: ['pinch-lock.spec.ts', 'chunk-recovery.spec.ts', 'diary-*keyboard*.spec.ts'],
      use: { ...devices['iPhone 15'], baseURL: PREVIEW_URL },
    },
    {
      name: 'sweep-setup',
      testMatch: 'stack/stack.setup.ts',
    },
    {
      name: 'sweep',
      testMatch: 'sweep/*.spec.ts',
      testIgnore: COMPUTER_SPECS,
      dependencies: ['sweep-setup'],
    },
    {
      // FE-275: the web console in a desktop window; the phone projects only
      // show the admin on a phone there.
      name: 'sweep-console',
      testMatch: CONSOLE_SPEC,
      dependencies: ['sweep-setup'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // FE-425: the master's computer workplace and the way into it.
      name: 'sweep-master',
      testMatch: MASTER_WEB_SPEC,
      dependencies: ['sweep-setup'],
      use: { ...devices['Desktop Chrome'] },
    },
    // FE-240: the sweep as Telegram on an iPhone in fullscreen opens it
    // (safe-area insets), plus the layout detector -- one project per screen
    // size, the screen LOADED at it (e2e/sweep/layout-host.ts). Chromium: its
    // safe-area override is CDP.
    ...LAYOUT_SIZES.map((size) => ({
      name: `sweep-layout-${size.width}`,
      testMatch: 'sweep/sweep.spec.ts',
      dependencies: ['sweep-setup'],
      use: { viewport: size },
    })),
    {
      // FE-241: axe-core on every sweep route, on ONE skin per run
      // (A11Y_SKIN=gold|goodo, the build of that brand package; CI runs both).
      name: 'a11y',
      testMatch: 'a11y/a11y.spec.ts',
      dependencies: ['sweep-setup'],
    },
    {
      // FE-162: the key screens from recorded API answers, no backend. Run
      // twice by e2e/visual/run.sh (base build, head build).
      name: 'visual',
      // visual.spec.ts shoots the screens; work-area.spec.ts measures the Goodo content area.
      testMatch: ['visual/visual.spec.ts', 'visual/work-area.spec.ts'],
    },
    {
      // FE-162: re-record the HARs against a running seeded stack.
      name: 'visual-record',
      testMatch: 'visual/record.spec.ts',
      dependencies: ['sweep-setup'],
    },
    {
      name: 'sweep-webkit',
      testMatch: 'sweep/*.spec.ts',
      testIgnore: COMPUTER_SPECS,
      dependencies: ['sweep-setup'],
      use: { ...devices['iPhone 15'] },
    },
  ],
  // The built dist for smoke, and for the sweep unless E2E_BASE_URL points
  // elsewhere (a dev server already running).
  webServer: {
    command: `pnpm exec vite preview --outDir ${DIST} --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: PREVIEW_URL,
    reuseExistingServer: !CI,
    timeout: 60_000,
  },
})
