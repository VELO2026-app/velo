/**
 * The instance configs the e2e opens the app under (FE-275). The deploy
 * machine renders `/config.json` from the instance's options at container
 * start (src/platform/launch.ts reads it before the app); a run answers that
 * request itself, so one build is judged as another instance.
 */
import type { Page } from '@playwright/test'

/**
 * The options of the Goodo instance (the owner's call): no payments, no llm;
 * schools, zoom and telegram on; sign-in by email on (login_email, checked
 * live 13.12); oauth on, as on every instance since BE-325 (the AI clients'
 * door, a required option -- the option mcp is gone).
 */
export const GOODO_INSTANCE_CONFIG = {
  options: {
    payments: 'false',
    schools: 'true',
    zoom: 'true',
    telegram: 'true',
    llm: 'false',
    login_email: 'true',
    oauth: 'true',
  },
} as const

/** Answer the app's `/config.json` with `config` (call before goto). */
export async function serveInstanceConfig(
  page: Page,
  config: { options: Readonly<Record<string, string>>; telegramBotUrl?: string },
): Promise<void> {
  await page.route('**/config.json', (route) => route.fulfill({ json: config }))
}
