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
  sendConsoleAnnouncement,
  sendTestAnnouncement,
  type ConsoleAnnouncement,
} from '@/api/adminAnnouncements'
import { getConsoleSchool, getConsoleSchools } from '@/api/adminCompanies'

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
})
