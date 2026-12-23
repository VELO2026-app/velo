/**
 * The master application's methods block (FE-490) on a stand-in backend: the
 * psychologist types two letters, the catalog suggests, a pick marks the
 * method; a text the catalog lacks is added as an own variant, several of
 * them. The same block sits in the profile and the console, so this scenario
 * stands for the three.
 */
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn, seedSession, serveLegalDocuments } from './support/fixtures'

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

test('the application sends the consent, a catalog suggestion and two own variants', async ({
  page,
}) => {
  const api = await mockApi(page)
  mockSignedIn(api, makeUser({ language: 'ru' }))
  api.on('GET', '/api/v1/taxonomy', catalogBody())
  // Step 3 asks what the applicant has uploaded (BE-137).
  api.on('GET', '/api/v1/masters/me/documents', { documents: [] })
  api.on('POST', '/api/v1/masters/apply', { status: 201, body: { status: 'pending' } })
  // The master's legal documents (FE-196): the server's record opens step 2.
  const agreement = { document: 'master-agreement', version: '1.0' }
  api.on('GET', '/api/v1/users/me/legal-consents', { consents: [] })
  api.on('POST', '/api/v1/users/me/legal-consents', { consents: [agreement] })
  await serveLegalDocuments(page)
  await seedSession(page)

  await page.goto('/master/apply')
  await page.locator('input').first().fill('Test Person')
  await page.locator('.v-checkbox, input[type="checkbox"]').first().click()
  await page.locator('.apply-view__next').click()

  await expect
    .poll(() => api.bodies('POST', '/api/v1/users/me/legal-consents'))
    .toEqual([{ language: 'ru', documents: [agreement] }])

  const search = page.getByRole('combobox', { name: 'Поиск подхода' })
  // Two letters suggest from the catalog; the keyboard picks.
  await search.fill('ГЕШТ')
  await search.press('ArrowDown')
  await search.press('Enter')
  // Text the catalog lacks: one added with Enter, one left in the field when
  // the master moves on (it must not be lost).
  await search.fill('Свечи')
  await search.press('Enter')
  await search.fill('Гвозди')

  await page.locator('select').selectOption({ index: 2 })
  await page.locator('textarea').fill('About me')
  await page.getByText('Русский').click()
  await page.getByRole('button', { name: 'Далее' }).click()
  await page.locator('.v-checkbox, input[type="checkbox"]').last().click({ force: true })
  await page.getByRole('button', { name: /Отправить/ }).click()

  await expect.poll(() => api.bodies('POST', '/api/v1/masters/apply').length).toBe(1)
  const sent = api.bodies('POST', '/api/v1/masters/apply')[0] as {
    experience: { methods: string[] }
  }
  expect(sent.experience.methods).toEqual(['Гештальт-терапія', 'Свечи', 'Гвозди'])
})
