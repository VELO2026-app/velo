// =============================================================================
// VELO Frontend -- announcements data layer tests (FE-367)
// =============================================================================
//
// What api/adminAnnouncements owns: a normal build answers nothing, and the
// demo behind it counts recipients by the audience and the channels, takes an
// announcement now or for later and refuses a time that has passed. The form
// is tested over a mock of this module (views/console/consoleMailDemo.test.ts).
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAnnouncementReach,
  getSentAnnouncements,
  sendConsoleAnnouncement,
  sendTestAnnouncement,
  type ConsoleAnnouncement,
} from '@/api/adminAnnouncements'
import { getConsoleSchool, getConsoleSchools } from '@/api/adminCompanies'
import * as taxonomy from '@/api/taxonomy'
import { notifySessionEnd } from '@/platform/session'

const ANNOUNCEMENT: ConsoleAnnouncement = {
  audience: 'all',
  channels: ['in_app'],
  title: 'Title',
  body: 'Body',
  button: null,
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('a normal build', () => {
  it('has no source: every call rejects', async () => {
    const calls = [
      getAnnouncementReach(ANNOUNCEMENT),
      sendConsoleAnnouncement(ANNOUNCEMENT, null),
      sendTestAnnouncement(ANNOUNCEMENT),
      getSentAnnouncements(10, 0),
    ]

    for (const call of calls) await expect(call).rejects.toThrow('no data source')
  })
})

describe('the demo', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it('counts a company by its employees', async () => {
    const [company] = (await getConsoleSchools({ kind: 'company', limit: 1, offset: 0 })).items
    const id = company?.id ?? ''
    const { employees_count } = await getConsoleSchool(id)
    expect(employees_count).toBeGreaterThan(0)

    const reach = await getAnnouncementReach({
      audience: 'company',
      company_id: id,
      channels: ['telegram', 'in_app'],
    })

    expect(reach).toEqual({ recipients: employees_count })
  })

  it('reaches fewer people by Telegram alone than in the app, and nobody without a channel', async () => {
    const count = async (channels: ConsoleAnnouncement['channels']) =>
      (await getAnnouncementReach({ audience: 'all', channels })).recipients

    const inApp = await count(['telegram', 'in_app'])
    const telegram = await count(['telegram'])

    expect(telegram).toBeGreaterThan(0)
    expect(telegram).toBeLessThan(inApp)
    expect(await count([])).toBe(0)
  })

  it('takes an announcement now or for a later time, and refuses a time that has passed', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T12:00:00Z'))

    expect(await sendConsoleAnnouncement(ANNOUNCEMENT, null)).toMatchObject({ scheduled_at: null })
    expect(await sendConsoleAnnouncement(ANNOUNCEMENT, '2026-12-09T12:00:00Z')).toMatchObject({
      scheduled_at: '2026-12-09T12:00:00Z',
    })
    await expect(
      sendConsoleAnnouncement(ANNOUNCEMENT, '2026-12-08T11:59:00Z'),
    ).rejects.toMatchObject({ status: 409, code: 'schedule_in_past' })
  })

  it('lists what was sent, the latest first, and not what was only scheduled', async () => {
    const before = await getSentAnnouncements(50, 0)

    await sendConsoleAnnouncement({ ...ANNOUNCEMENT, title: 'Sent now' }, null)
    await sendConsoleAnnouncement({ ...ANNOUNCEMENT, title: 'For later' }, '2099-01-01T12:00:00Z')

    const after = await getSentAnnouncements(50, 0)
    expect(after.total).toBe(before.total + 1)
    expect(after.items[0]).toMatchObject({
      title: 'Sent now',
      audience: 'all',
      audience_name: null,
      channels: ['in_app'],
    })
    expect(after.items[0]?.recipients).toBe((await getAnnouncementReach(ANNOUNCEMENT)).recipients)
    expect(after.items.map((item) => item.title)).not.toContain('For later')
  })

  it("forgets what was sent when the session ends: it is not the next admin's", async () => {
    await sendConsoleAnnouncement({ ...ANNOUNCEMENT, title: 'By the one who left' }, null)

    notifySessionEnd('logout')

    const titles = (await getSentAnnouncements(50, 0)).items.map((item) => item.title)
    expect(titles).not.toContain('By the one who left')
    // The earlier announcements are the demo's own and stay.
    expect(titles).not.toHaveLength(0)
  })

  it('pages the history', async () => {
    const all = await getSentAnnouncements(50, 0)
    const second = await getSentAnnouncements(2, 2)
    expect(second.total).toBe(all.total)
    expect(second.items.map((item) => item.id)).toEqual(all.items.slice(2, 4).map((i) => i.id))
  })

  it('names the direction from the catalog, and none while the catalog cannot be read', async () => {
    const catalog = vi.spyOn(taxonomy, 'getFullTaxonomy').mockResolvedValue({
      directions: [
        { id: 'd_1', value: 'custom_1', label: 'Breathing', display_order: 1, is_active: true },
      ],
    } as Awaited<ReturnType<typeof taxonomy.getFullTaxonomy>>)
    await sendConsoleAnnouncement(
      { ...ANNOUNCEMENT, audience: 'direction', direction_id: 'd_1' },
      null,
    )
    expect((await getSentAnnouncements(1, 0)).items[0]?.audience_name).toBe('Breathing')

    catalog.mockRejectedValue(new Error('down'))
    expect((await getSentAnnouncements(1, 0)).items[0]?.audience_name).toBeNull()
    catalog.mockRestore()
  })
})
