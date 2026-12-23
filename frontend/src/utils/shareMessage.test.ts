// =============================================================================
// VELO Frontend -- shareMessage.ts Unit Tests (FE-454)
// =============================================================================

import { describe, it, expect } from 'vitest'
import { practiceLinkHint, practiceShareMessage } from '@/utils/shareMessage'

const LINK = 'https://velo.example/z/EREREStERERM0RETURVVVQ'

describe('practiceShareMessage', () => {
  it("writes the day, the time and the offset of the practice's zone, not of UTC", () => {
    // 22:30 UTC on 28 December is already the 29th in Kyiv, which is UTC+2 in winter.
    const message = practiceShareMessage(
      { title: 'Дыхание', scheduled_at: '2026-12-28T22:30:00Z', timezone: 'Europe/Kyiv' },
      LINK,
    )

    expect(message).toBe(`Дыхание\n29 декабря, 00:30 (UTC+2)\n${LINK}`)
  })

  it('takes the offset in force on the day of the practice, not today', () => {
    const summer = practiceShareMessage(
      { title: 'Дыхание', scheduled_at: '2027-07-10T16:00:00Z', timezone: 'Europe/Kyiv' },
      LINK,
    )

    expect(summer).toContain('10 июля, 19:00 (UTC+3)')
  })

  it('keeps a title with message syntax characters as it is', () => {
    // Braces, '@' and '|' are vue-i18n syntax in a catalog; in a value they are text.
    const title = 'Йога | {утро} @зал'

    const message = practiceShareMessage(
      { title, scheduled_at: '2026-12-28T10:00:00Z', timezone: 'UTC' },
      LINK,
    )

    expect(message.split('\n')[0]).toBe(title)
  })

  // The brand's words are not in the core catalogs: with no texts package the key shows.
  it('names no topic of a practice for the own people, and keeps its time and link (FE-503)', () => {
    const message = practiceShareMessage(
      {
        title: 'Дыхание',
        scheduled_at: '2026-12-28T10:00:00Z',
        timezone: 'UTC',
        link_access: 'own',
      },
      LINK,
    )

    expect(message).toBe(`masterScreens.shareMessage.ownTitle\n28 декабря, 10:00 (UTC±0)\n${LINK}`)
  })

  it.each(['guests', 'booked', null] as const)('names a practice whose link is %s', (access) => {
    const message = practiceShareMessage(
      {
        title: 'Дыхание',
        scheduled_at: '2026-12-28T10:00:00Z',
        timezone: 'UTC',
        link_access: access,
      },
      LINK,
    )

    expect(message.split('\n')[0]).toBe('Дыхание')
  })
})

describe('practiceLinkHint (FE-504)', () => {
  it.each([
    ['guests', 'Ссылка на практику — для канала и гостей'],
    ['booked', 'masterScreens.masterPracticeDetail.shareLinkHintBooked'],
    ['own', 'masterScreens.masterPracticeDetail.shareLinkHintOwn'],
  ] as const)('says whom a link of the kind %s lets in', (link_access, hint) => {
    expect(practiceLinkHint({ link_access })).toBe(hint)
  })
})
