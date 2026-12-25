/**
 * The payment window, opened the way a person opens it: the top-up screen and its button, with
 * the API mocked and a stand-in for velpay's page on its own origin.
 */
import type { Page } from '@playwright/test'
import { expect } from './test'
import { mockApi } from './api'
import { mockSignedIn, seedSession } from './fixtures'

const PAY_PAGE = 'https://pay.velo.test/'

/**
 * Open the payment window over `/user/topup` with `payHtml` as velpay's page in its frame.
 * Returns when the window is at rest: its enter transition moves and scales it.
 */
export async function openPaymentWindow(page: Page, payHtml: string): Promise<void> {
  const api = await mockApi(page)
  mockSignedIn(api)
  api.on('GET', '/api/v1/payments/topup/options', {
    currency: 'eur',
    min_cents: 100,
    max_cents: 100_000,
    channels: [],
    external_hosts: [],
  })
  const invoice = { invoice_id: 'inv-1', status: 'issued', amount_cents: 1000, currency: 'eur' }
  api.on('POST', '/api/v1/payments/topup', {
    ...invoice,
    url: `${PAY_PAGE}#signed.token`,
    expires_at: '2099-01-01T00:00:00Z',
  })
  api.on('GET', '/api/v1/payments/topup/inv-1', { ...invoice, last_code: null })
  await page.route(`${PAY_PAGE}**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: payHtml }),
  )
  await seedSession(page)
  await page.goto('/user/topup')
  await page.locator('.topup__action button').click()

  const overlay = page.locator('.v-modal__overlay')
  await expect(overlay).not.toHaveClass(/v-modal-enter/)
  await overlay.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((animation) => animation.finished))
  })
}
