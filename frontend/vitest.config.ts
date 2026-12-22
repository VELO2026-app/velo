// =============================================================================
// VELO Frontend -- Vitest Configuration
// =============================================================================
//
// Separate config file so vite.config.ts stays clean.
// Uses happy-dom for lightweight DOM emulation (needed by Vue composables).
// Path alias @/ -> src/ inherited from resolve.alias.
// =============================================================================

import { configDefaults, defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { globSync } from 'node:fs'
import DurationSequencer from './vitest.sequencer'
import { fileURLToPath, URL } from 'node:url'
import { featureDefines } from './src/platform/features'
import { skinVirtualModules } from './src/platform/skin-virtual'

// FE-157 5C: utils/ and platform/ run under plain node, except the tests that
// need a DOM / window / Web Storage / Telegram-or-Zoom globals. Those stay in
// the dom project; a new test there lands in node by default and fails fast
// on the first `window` access -- add it to DOM_TESTS then.
const NODE_DIRS = ['src/utils/**/*.test.ts', 'src/platform/**/*.test.ts']
const DOM_TESTS = [
  'src/platform/boot-screen.test.ts',
  'src/platform/browser-login.test.ts',
  'src/platform/chunk-reload.test.ts',
  'src/platform/error-reporter.test.ts',
  'src/platform/launch.test.ts',
  'src/platform/meet-lib.test.ts',
  'src/platform/meet-media.test.ts',
  'src/platform/pdf.test.ts',
  'src/platform/session-token.test.ts',
  'src/platform/sw-caches.test.ts',
  'src/platform/telegram-sdk.test.ts',
  'src/platform/telegram.test.ts',
  'src/platform/zoom-lock.test.ts',
  'src/platform/zoom-sdk.test.ts',
  'src/utils/audio.test.ts',
  'src/utils/constants.test.ts',
  'src/utils/keyboardViewportState.test.ts',
  'src/utils/markdown.test.ts',
  'src/utils/methodTaxonomy.cold.test.ts',
  'src/utils/methodTaxonomy.display.test.ts',
  'src/utils/methodTaxonomy.overlay.test.ts',
  'src/utils/practiceOptions.test.ts',
  'src/utils/ratingIcons.test.ts',
  'src/utils/skinMoodIcon.test.ts',
]

// Every utils/platform test file that is NOT in DOM_TESTS runs in node only.
const NODE_ONLY = globSync(NODE_DIRS, { cwd: fileURLToPath(new URL('.', import.meta.url)) }).filter(
  (f) => !DOM_TESTS.includes(f),
)

export default defineConfig({
  // tz-whitelabel §3: the unit suite ALWAYS runs against the core build --
  // the virtual skin modules are served with no skin, whatever sits in
  // public/skin/ of the working tree (a skin demo must not leak into tests).
  plugins: [skinVirtualModules(fileURLToPath(new URL('./public', import.meta.url)), null), vue()],

  // tz-whitelabel §4 (F3): the unit suite ALWAYS runs the GOLDEN feature set
  // (every module on) -- the same philosophy as the golden skin modules above.
  // Route gates in router/index.ts read the __VELO_FEATURE_*__ literals;
  // without this define they would be bare undeclared identifiers under
  // vitest (vitest.config does NOT inherit vite.config).
  // FE-353: the finance demo is off, as in a normal build; a test of the demo build stubs the
  // global (Vitest sets defines as globals).
  // FE-425: the master's computer workplace is on, as in a normal build; a test of the build
  // without it stubs the global.
  define: { ...featureDefines(undefined), __FINANCE_DEMO__: 'false', __MASTER_WEB__: 'true' },

  resolve: {
    // array form: the exact keys must win before the '@' prefix
    alias: [
      // FE-117 batch A: the suite compiles @velo/ui from the kit's SOURCES
      // (exact-match regex, before '@' -- mirrors vite.config.ts).
      {
        find: /^@velo\/ui$/,
        replacement: fileURLToPath(new URL('../packages/velo-ui/src/index.ts', import.meta.url)),
      },
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
    ],
  },

  test: {
    // Coverage (optional, run with --coverage). Must stay at this top level:
    // Vitest reads coverage from the root config, not from a project.
    coverage: {
      provider: 'v8',
      // FE-157 5A.1: .vue is in -- screens and components are most of the app.
      // FE-204: a shard (VITEST_SHARD set) reports only the files it loaded.
      // With an include, every shard also reports each file it did NOT load,
      // mapped from raw source, and those maps inflate the totals when merged
      // with the shard that did load the file. The merge cannot add unloaded
      // files back, so scripts/coverage-budget.mjs fails on any app file
      // missing from the report.
      ...(process.env.VITEST_SHARD ? {} : { include: ['src/**/*.{ts,vue}'] }),
      exclude: [
        'src/**/*.test.ts',
        'src/**/*.d.ts',
        'src/main.ts',
        // A shard has no include (above): keep it to the app's own code.
        ...(process.env.VITEST_SHARD
          ? [
              '**/*.{json,svg,css,png,webp,jpg,woff2,html}',
              'scripts/**',
              'eslint-rules/**',
              'e2e/**',
              '*.config.*',
            ]
          : []),
      ],
      // json-summary feeds scripts/coverage-budget.mjs (the ratchet gate).
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: 'coverage',
    },
    // FE-204: `--shard=i/n` cuts by recorded duration, not by path hash
    // (vitest.sequencer.ts). A plain run is unaffected.
    sequence: { sequencer: DurationSequencer },
    // BE-295: the instance's currency has no golden default (INSTANCE.currency
    // throws without one); the suite runs as an instance in euros. A test of
    // another currency stubs VITE_CURRENCY.
    env: { VITE_CURRENCY: 'eur' },
    // Parallel agent threads share one machine: an uncapped local run times tests out.
    // VITEST_MAX_WORKERS overrides the cap; CI keeps the default.
    ...(process.env.CI ? {} : { maxWorkers: 4 }),
    // Two projects (FE-157 5C): the happy-dom environment cost 77 of 99 s.
    // Pure utils/platform tests need no DOM and run under plain node.
    projects: [
      // FE-204: the build tooling's own tests (scripts/lib), formerly
      // node:test -- one runner for every test without a browser. FE-203:
      // the local ESLint plugin's rule tests (eslint-rules/) ride here too.
      {
        extends: true,
        test: {
          name: 'scripts',
          environment: 'node',
          include: ['scripts/**/*.test.mjs', 'eslint-rules/**/*.test.mjs'],
          testTimeout: 5000,
        },
      },
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: NODE_ONLY,
          // The DOM setup imports platform/host.ts (reads `window` at load).
          setupFiles: ['./src/test-setup.node.ts'],
          testTimeout: 5000,
        },
      },
      {
        extends: true,
        test: {
          name: 'dom',
          // happy-dom is faster than jsdom and sufficient for unit tests
          environment: 'happy-dom',
          include: ['src/**/*.test.ts'],
          exclude: [...configDefaults.exclude, ...NODE_ONLY],
          // Runs before every test file -- resets api/client.ts module state (T1 stage 2)
          setupFiles: ['./src/test-setup.ts'],
          testTimeout: 5000,
        },
      },
    ],
  },
})
