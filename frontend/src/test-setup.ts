// =============================================================================
// VELO Frontend -- Vitest global setup (T1 stage 2)
// =============================================================================
//
// Runs before every test file. Resets the API client's module-level state
// (token, 401 callback, in-flight GET dedupe map) so tests don't leak state
// across files -- api/client.ts:91 already ships resetClientState() for
// exactly this (WARNING-13); this is the first place it's wired in. The
// persisted screen data (composables/persistedCache) and sessionStorage are
// cleared alongside it.
// =============================================================================

import { beforeEach } from 'vitest'
import { config } from '@vue/test-utils'
import { resetClientState } from '@/api/client'
import { clearPersisted, setPersistOwner } from '@/composables/persistedCache'
import { createTestI18n } from '@/locales/testing'
import { ensureCatalogs, ZONE_CATALOGS } from '@/locales'
import { APP_SETTINGS_START, applyAppSettings } from '@/utils/appSettings'

// FE-157: the zone catalogs (master, admin) load with their routes in the
// app; screen tests mount zone screens without the router, so the suite
// holds every catalog up front. Whether a route asks for its zone is pinned
// by router/catalogs.test.ts, and which code may read zone keys at all by
// key-audit's zone check.
await ensureCatalogs(ZONE_CATALOGS)

// tz-i18n 0.4: every @vue/test-utils mount gets i18n injected -- components
// read translations via `import { t } from '@/locales'` (the project-wide
// composer export) and the template-exposed t(). Raw `createApp(...)` test
// mounts (120 files) take app.use(createTestI18n()) via a codemod, run at
// the start of phase 2.
config.global.plugins = [...config.global.plugins, createTestI18n()]

beforeEach(() => {
  resetClientState()
  // The copy that survives reloads is module state: no test may see another's
  // data (no owner = nothing hydrates). The Colada caches live in each test's
  // own Pinia.
  clearPersisted()
  setPersistOwner(null)
  sessionStorage.clear()
  // The instance's settings as the app keeps them are module state too.
  applyAppSettings(APP_SETTINGS_START)
})
