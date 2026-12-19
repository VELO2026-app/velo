/**
 * The master application's methods block (FE-490) on a stand-in backend: the
 * psychologist types two letters, the catalog suggests, a pick marks the
 * method; a text the catalog lacks is added as an own variant, several of
 * them. The same block sits in the profile and the console, so this scenario
 * stands for the three.
 */
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn, seedSession } from './support/fixtures'

const DIRECTIONS = [
  { value: 'gestalt', label: 'Гештальт-терапія', styles: [] },
  { value: 'yoga', label: 'Йога', styles: [{ value: 'hatha', label: 'Хатха-йога' }] },
]

function catalogBody(): unknown {
  return {
    directions: DIRECTIONS.map((d, order) => ({
      id: `direction-${d.value}`,
      value: d.value,
      label: d.label,
      display_order: order,
      is_active: true,
      source: 'seed',
      styles: d.styles.map((s, styleOrder) => ({
        id: `style-${s.value}`,
        direction_id: `direction-${d.value}`,
        value: s.value,
        label: s.label,
        display_order: styleOrder,
        is_active: true,
        source: 'seed',
      })),
    })),
  }
}

test('the application takes a catalog suggestion and several own variants', async ({ page }) => {
  const api = await mockApi(page)
  mockSignedIn(api, makeUser({ language: 'ru' }))
  api.on('GET', '/api/v1/taxonomy', catalogBody())
  api.on('POST', '/api/v1/masters/apply', { status: 201, body: {} })
  await seedSession(page)

  await page.goto('/master/apply')
  await page.locator('input').first().fill('Test Person')
  await page.locator('.v-checkbox, input[type="checkbox"]').first().click({ force: true })
  await page.locator('.apply-view__next').click()

  const search = page.getByRole('combobox', { name: 'Поиск подхода' })
  await expect(search).toBeVisible()

  // One letter: no suggestions.
  await search.fill('г')
  await expect(page.locator('.mtp__row')).toHaveCount(0)

  // Two letters, any case, no hyphen needed: the catalog suggests.
  await search.fill('ГЕШТ')
  const suggestion = page.locator('.mtp__row').filter({ hasText: 'Гештальт-терапія' })
  await expect(suggestion).toBeVisible()
  await search.press('ArrowDown')
  await search.press('Enter')
  await expect(search).toHaveValue('')
  await expect(page.locator('.mtp .v-chip--active', { hasText: 'Гештальт-терапія' })).toBeVisible()

  // Nothing in the catalog: offered as an own variant; two of them.
  await search.fill('Свечи')
  await page.locator('.mtp__row').filter({ hasText: 'Свечи' }).click()
  await search.fill('Гвозди')
  await search.press('Enter')
  await expect(page.locator('.mtp .v-chip--active', { hasText: 'Свечи' })).toBeVisible()
  await expect(page.locator('.mtp .v-chip--active', { hasText: 'Гвозди' })).toBeVisible()

  // A tap on an own chip removes it.
  await page.locator('.mtp .v-chip--active', { hasText: 'Свечи' }).click()
  await expect(page.locator('.mtp .v-chip--active', { hasText: 'Свечи' })).toHaveCount(0)
})
