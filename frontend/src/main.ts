// =============================================================================
// VELO Frontend -- Entry Point (BE-149: host preparation, then the app)
// =============================================================================
//
// Kept deliberately tiny and free of static imports of the app: anything
// imported statically here is evaluated BEFORE this module's body runs, and
// platform/index.ts picks Telegram vs standalone at evaluation time. So:
//
//   1. installHostChunkReload() -- first, so a failed load of a chunk from
//      here on is known as one (platform/chunk-reload.ts);
//   2. installHostPinchLock()    -- FE-343: cancel the pinch on a touch device
//      from the first paint on, the loading screen included
//      (platform/pinch-lock.ts);
//   3. prepareHost()            -- /config.json, and for a Telegram launch
//      telegram-web-app.js; otherwise no telegram.org, viewport-fit=cover.
//      Resolves only with both in: until then the person sees the start's own
//      screen, with a retry (platform/launch.ts, FE-474);
//   4. startApp()               -- the application itself (app.ts), then that
//      screen goes;
//   5. dropLegacyCaches()       -- after the app is up, delete runtime caches
//      earlier service workers left behind (platform/sw-caches.ts).
// =============================================================================

import { createBootScreen } from './platform/boot-screen'
import { installHostChunkReload } from './platform/chunk-reload'
import { prepareHost, startApp } from './platform/launch'
import { dropLegacyCaches } from './platform/sw-caches'
import { installHostPinchLock } from './platform/pinch-lock'

installHostChunkReload()
installHostPinchLock()
const screen = createBootScreen()
await prepareHost(screen)
await startApp(() => import('./app'), screen)
void dropLegacyCaches()
