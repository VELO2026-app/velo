/// <reference types="vite/client" />

// Vue Single File Components.
declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}

// Node-side build scripts imported by the unit suite (validate-skin.mjs):
// typed loosely -- the script itself is plain ESM JavaScript.
declare module '*.mjs' {
  const value: Record<string, unknown>
  export = value
}

// Vite environment variables (VITE_ prefix required).
// FE-132, by construction: a SECRET never lives in a VITE_* variable -- the
// value is compiled into the client bundle and is public the moment the
// build ships. Provider keys belong to the stack that checks them (the
// backend, comms), never here.
interface ImportMetaEnv {
  readonly VITE_API_BASE_URL: string
  readonly VITE_TELEGRAM_BOT_URL?: string
  // Instance passport seams (tz-whitelabel §1). All optional: defaults =
  // ru and the full feature set. The brand name is not an env value: it
  // comes from the skin package (virtual:skin-brand, FE-231).
  readonly VITE_DEFAULT_LOCALE?: string
  readonly VITE_LOCALES?: string
  // The instance's currency, lowercase ISO 4217 (BE-295). Under the machine it
  // comes from /config.json; this is the channel of local dev, the tests and
  // the CI builds that run the app without one. No default: none of the two
  // set is an error of configuration (INSTANCE.currency).
  readonly VITE_CURRENCY?: string
  readonly VITE_FEATURES?: string
  // 'true' makes a demo build of the console: finance reports (FE-353), booking outcomes (FE-358),
  // admin roles and journal (FE-270). Invented data, for a test stand only. The Dockerfile declares
  // no such ARG, so the deploy machine cannot set it.
  readonly VITE_FINANCE_DEMO?: string
  // The master's computer workplace (FE-411, docs/tz-master-web.md) is in every build (FE-425);
  // 'false' leaves it out. The Dockerfile declares no such ARG: the production image has it.
  readonly VITE_MASTER_WEB?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

// Feature-gate literals materialized by vite.config.ts `define` from the
// resolved module flags (tz-whitelabel §4, F3 variant "a" + FE-130 edition
// bridge): literal flags let Rollup's DCE drop a disabled module's routes
// together with its chunks. Present only in Vite-processed builds; the
// runtime accessor lives in platform/features.
declare const __VELO_FEATURE_AI__: boolean

// The resolved flags set as JSON (FE-130): featureEnabled() reads it so the
// runtime accessor follows the same edition the literals came from. Pinned
// away in vitest.config -- the accessor then falls back to VITE_FEATURES.
declare const __VELO_FEATURE_FLAGS__: string

// FE-353: true only in a demo build (VITE_FINANCE_DEMO=true). A literal, so a normal build drops
// the demo data together with its lazy chunks. Read directly, not through a helper, wherever
// the dead branch must be cut.
declare const __FINANCE_DEMO__: boolean

// FE-411: false only with VITE_MASTER_WEB=false. A literal, as __FINANCE_DEMO__, so that build drops
// the workplace with its chunks.
declare const __MASTER_WEB__: boolean

// =============================================================================
// Telegram WebApp SDK (Phase F1.1, updated TD-F01)
// =============================================================================
// Minimal type declarations for the SDK that platform/launch.ts loads from
// the CDN when Telegram launched the app (absent everywhere else).
// Only methods actually used by src/platform/telegram.ts are typed.
// Full SDK docs: https://core.telegram.org/bots/webapps
// =============================================================================

interface TelegramWebApp {
  /** Signed query string with user data. Empty string if not in Telegram. */
  initData: string
  /** Parsed user data from initData. */
  initDataUnsafe: {
    user?: {
      id: number
      first_name: string
      last_name?: string
      username?: string
      language_code?: string
    }
    /**
     * TD-F01: startapp parameter from the bot deep link.
     * Set when the bot URL contains ?startapp=... query.
     * Example: https://t.me/bot?startapp=open_practice__<uuid>
     */
    start_param?: string
  }
  /** Current color scheme: 'light' or 'dark'. */
  colorScheme: 'light' | 'dark'
  /** The Telegram client this Mini App runs in: 'ios', 'android',
   * 'tdesktop', 'macos', 'web', ... ('unknown' when Telegram cannot tell). */
  platform: string
  /** Tell Telegram the app is ready to be shown. */
  ready(): void
  /** Expand the WebApp to full viewport height. */
  expand(): void
  /** True when the client implements Bot API `version` or newer. */
  isVersionAtLeast?(version: string): boolean
  /** Bot API 7.7+: a vertical swipe no longer minimizes/closes the Mini App
   * (the Telegram header can still be dragged). Absent on older clients. */
  disableVerticalSwipes?(): void
  /** Close the WebApp and return to the chat. */
  close(): void
  /** Set the header bar color. */
  setHeaderColor(color: string): void
  /** Set the background color. */
  setBackgroundColor(color: string): void
  /** Open an external URL in the system browser. */
  openLink(url: string): void
  /** Open a t.me link inside Telegram (the share picker among them). */
  openTelegramLink(url: string): void

  /** Haptic feedback API. */
  HapticFeedback: {
    impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void
    notificationOccurred(type: 'error' | 'success' | 'warning'): void
    selectionChanged(): void
  }

  /** Native back button (top-left corner in Telegram). */
  BackButton: {
    show(): void
    hide(): void
    onClick(callback: () => void): void
    offClick(callback: () => void): void
    isVisible: boolean
  }
}

interface Window {
  Telegram?: {
    WebApp: TelegramWebApp
  }
}

// FE-157 s5/B: build-time virtual modules served by src/platform/skin-virtual.ts.
/** The skin token cascade (a stylesheet, imported by app.ts after global.css). */
declare module 'virtual:skin-tokens.css'
/** The skin brand facts: the text (the package's displayName, or the neutral
 *  core word without a package, FE-231) and whether the build has a logo
 *  set (false: the package left it out, FE-230) and what the support
 *  conversation's mark shows ('logo' = the logo set, 'icon' = the brand's
 *  app icon; the brand record's supportMark, FE-261). */
declare module 'virtual:skin-brand' {
  export const SKIN_BRAND: string
  export const SKIN_HAS_LOGO: boolean
  /** The brand's support address; null = no address line (FE-251). */
  export const SKIN_SUPPORT_EMAIL: string | null
  export const SKIN_SUPPORT_MARK: 'logo' | 'icon'
  /** The layout mode of each family of screens the brand record names (contract
   *  2.6, FE-303); `{}` = every family draws `classic`. Read through
   *  composables/useLayoutMode.ts, not directly. */
  export const SKIN_LAYOUTS: Readonly<
    Partial<
      Record<
        import('./scripts/lib/skin-package.mjs').LayoutFamily,
        import('./scripts/lib/skin-package.mjs').LayoutMode
      >
    >
  >
}
/** The skin's mood icon set (contract 2.3, FE-273): five SVG trees, or null =
 *  the package ships none, the mood places draw the core faces. */
declare module 'virtual:skin-mood' {
  export const SKIN_MOOD_ICONS: import('./scripts/lib/skin-package.mjs').MoodIconSet | null
}
/** The skin's default direction icon (contract 2.12, FE-381), or null = the
 *  package ships none, the core artwork draws. */
declare module 'virtual:skin-direction' {
  export const SKIN_DIRECTION_ICON:
    import('./scripts/lib/skin-package.mjs').SkinDirectionIcon | null
}
