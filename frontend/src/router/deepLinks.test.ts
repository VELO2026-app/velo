// =============================================================================
// VELO Frontend -- router/deepLinks.ts: the startapp parameter as a route
// =============================================================================
//
// parseStartParam is pure (no platform/network dependency), so every format
// is covered as a direct call here; router/guards.test.ts covers roleRedirect
// CONSUMING the pending parameter, not the parsing itself. The last block
// resolves every target against the REAL route table, so a renamed route or
// param fails here instead of as a silent no-op deep link.
//
// The T-44 codec vector for decodePracticeCode lives in
// composables/useAuth.test.ts -- the CI job codec vector
// (.github/workflows/codec-vector.yml) reads it from that path.
// =============================================================================

import { describe, it, expect } from 'vitest'
import router from '@/router'
import { isSchoolInviteParam, isSchoolInvitePath, parseStartParam } from '@/router/deepLinks'
import { NOT_LINKS, START_PARAM_KINDS, START_PARAM_ROLES } from '@/router/startParams.test.fixture'
import { applyInstanceConfig } from '@/platform/instance'

describe('parseStartParam', () => {
  // Links: the BE-59 parameterised form used to stay unmapped -- right while
  // only bare verbs were parsed; it now lands on the same wizard.
  it('BE-104 verbs, and the BE-59 parameterised form, map', () => {
    expect(parseStartParam('open_master_application')).toEqual({ name: 'master-apply' })
    expect(parseStartParam('open_master_zone')).toEqual({ name: 'master-dashboard' })
    expect(parseStartParam('open_support')).toEqual({ name: 'user-support' })
    expect(
      parseStartParam('open_master_application__00000000-0000-4000-8000-000000000001'),
    ).toEqual({ name: 'master-apply' })
    expect(parseStartParam('open_master_zone__x')).toBeNull()
    expect(parseStartParam('xopen_support')).toBeNull()
  })

  // Links (3 October): every notification verb lands where the bell sends it;
  // the session role picks the zone where the two bells differ.
  describe('notification verbs (Links)', () => {
    const id = '00000000-0000-4000-8000-0000000000b2'
    it.each([
      [`open_feedback__${id}`, 'user', { name: 'user-feedback', params: { practiceId: id } }],
      ['open_wallet', 'user', { name: 'user-topup' }],
      ['open_wallet', 'master', { name: 'master-finance' }],
      [`open_wallet__${id}`, 'user', { name: 'user-topup' }],
      [`confirm_waitlist__${id}`, 'user', { name: 'waitlist-confirm', params: { id } }],
      [`open_school__${id}`, 'user', { name: 'user-school', params: { id } }],
      [`open_school__${id}`, 'master', { name: 'master-school', params: { id } }],
      ['open_support', 'master', { name: 'master-support' }],
      ['open_master_practices', 'master', { name: 'master-practices' }],
      [`open_practice__${id}`, 'master', { name: 'master-practice-detail', params: { id } }],
      // FE-103: the Telegram twin of the bell's msg.* buttons -- support
      // notification and the "translation unavailable" notice land on the
      // same chat routes the bell uses; the role picks the zone.
      [`open_thread__${id}`, 'user', { name: 'user-chat', params: { id } }],
      [`open_thread__${id}`, 'master', { name: 'master-chat', params: { id } }],
      // FE-103/BE-172: the admin signal carries the OPENER's user_id; only
      // an admin gets the destination.
      [`open_admin_support__${id}`, 'admin', { name: 'console-support', query: { ticket: id } }],
      // FE-450: the application notification carries the applicant's user id.
      [`open_admin_masters__${id}`, 'admin', { name: 'console-masters-detail', params: { id } }],
      // FE-107 / BE-162 delivery 3: the rating notification's title
      // (i18n:chat.rating.title) -- the same chat route open_thread uses,
      // plus ?rate=1 asking the rating sheet to open on the ticket the link
      // named; the role picks the zone.
      [
        `open_support_rating__${id}`,
        'user',
        { name: 'user-chat', params: { id }, query: { rate: '1' } },
      ],
      [
        `open_support_rating__${id}`,
        'master',
        { name: 'master-chat', params: { id }, query: { rate: '1' } },
      ],
      // FE-286 / BE-276: the "unsubscribe" link of a mailing letter lands on the
      // notification settings of the person's zone; an admin has the user zone's.
      ['notification_settings', 'user', { name: 'user-notifications' }],
      ['notification_settings', 'master', { name: 'master-notifications' }],
      ['notification_settings', 'admin', { name: 'user-notifications' }],
    ] as const)('%s as %s', (param, role, route) => {
      expect(parseStartParam(param, role)).toEqual(route)
    })

    // FE-112, FE-151: with the payments option off there is no wallet
    // route in ANY zone -- the user's top-up and the master's finance
    // screen are the same option; both taps degrade to no navigation.
    it('school verbs and the school invite with the schools option off -> no route', () => {
      const invite = `school__${'a'.repeat(43)}`
      // Golden: every one of them is a route.
      expect(parseStartParam(`open_school__${id}`, 'user')).not.toBeNull()
      expect(parseStartParam(`open_master_offer__${id}`, 'user')).not.toBeNull()
      expect(parseStartParam(invite, 'user')).not.toBeNull()
      applyInstanceConfig({ options: { schools: 'false' } })
      try {
        expect(parseStartParam(`open_school__${id}`, 'user')).toBeNull()
        expect(parseStartParam(`open_school__${id}`, 'master')).toBeNull()
        expect(parseStartParam(`open_master_offer__${id}`, 'user')).toBeNull()
        expect(parseStartParam(invite, 'user')).toBeNull()
      } finally {
        applyInstanceConfig(null)
      }
    })

    it('open_wallet with the payments option off -> no route in either zone', () => {
      applyInstanceConfig({ options: { payments: 'false' } })
      try {
        expect(parseStartParam('open_wallet', 'user')).toBeNull()
        expect(parseStartParam('open_wallet', 'master')).toBeNull()
      } finally {
        applyInstanceConfig(null)
      }
    })

    it.each(['open_support_rating', 'open_support_rating__x'])(
      '%s -> no route (no ticket named; malformed id)',
      (param) => {
        expect(parseStartParam(param, 'user')).toBeNull()
      },
    )

    it.each(['open_notifications', 'open_admin_masters', 'open_thread__x'])(
      '%s -> no route (no admin bell; malformed thread id)',
      (param) => {
        expect(parseStartParam(param, 'user')).toBeNull()
      },
    )

    it(`notification_settings__${id} -> no route (the settings take no parameter)`, () => {
      expect(parseStartParam(`notification_settings__${id}`, 'user')).toBeNull()
      expect(parseStartParam(`notification_settings__${id}`, 'master')).toBeNull()
    })

    it.each(['open_admin_support', `open_admin_support__${id}`, `open_admin_masters__${id}`])(
      '%s without the admin role -> no route',
      (param) => {
        expect(parseStartParam(param, 'user')).toBeNull()
        expect(parseStartParam(param, 'master')).toBeNull()
      },
    )

    it('open_thread / open_admin_support without an id are no route', () => {
      expect(parseStartParam('open_thread', 'user')).toBeNull()
      expect(parseStartParam('open_admin_support', 'admin')).toBeNull()
    })

    it('a verb that needs its id without one is no route', () => {
      expect(parseStartParam('confirm_waitlist', 'user')).toBeNull()
      expect(parseStartParam('open_school', 'user')).toBeNull()
      expect(parseStartParam('open_feedback', 'user')).toBeNull()
    })
  })

  it('returns null for an absent param', () => {
    expect(parseStartParam(null)).toBeNull()
  })

  it('returns null for an unrecognized format', () => {
    expect(parseStartParam('garbage')).toBeNull()
    expect(parseStartParam('')).toBeNull()
  })

  it('parses open_practice__{uuid}', () => {
    const uuid = '123e4567-e89b-12d3-a456-426614174000'
    expect(parseStartParam(`open_practice__${uuid}`)).toEqual({
      name: 'practice-detail',
      params: { id: uuid },
    })
  })

  it('parses master_onboarding__{token}', () => {
    const token = 'a'.repeat(32)
    expect(parseStartParam(`master_onboarding__${token}`)).toEqual({
      name: 'master-invite',
      params: { token },
    })
  })

  it('parses group_invite__{token} (P4, PROMPT №593)', () => {
    const token = 'b'.repeat(43) // typical secrets.token_urlsafe(32) length
    expect(parseStartParam(`group_invite__${token}`)).toEqual({
      name: 'group-join',
      params: { token },
    })
  })

  it('rejects a group_invite token outside the 16..128 charset/length bound', () => {
    expect(parseStartParam('group_invite__tooshort')).toBeNull()
    expect(parseStartParam(`group_invite__${'c'.repeat(129)}`)).toBeNull()
    expect(parseStartParam('group_invite__has spaces not url-safe')).toBeNull()
  })

  it('parses personal__{token} -- the one-time link of a one-on-one session (FE-446)', () => {
    const token = 'p'.repeat(43) // secrets.token_urlsafe(32)
    expect(`personal__${token}`.length).toBeLessThanOrEqual(64) // Telegram's startapp bound
    expect(parseStartParam(`personal__${token}`)).toEqual({
      name: 'personal-link',
      params: { token },
    })
  })

  it('rejects a personal token outside the 16..64 charset/length bound', () => {
    expect(parseStartParam(`personal__${'p'.repeat(15)}`)).toBeNull()
    expect(parseStartParam(`personal__${'p'.repeat(65)}`)).toBeNull()
    expect(parseStartParam('personal__has spaces not url-safe')).toBeNull()
  })

  // Links (3 October): the school kind is `school__` (owner). These pinned
  // curator_group_invite__, right until it proved 65 characters against
  // Telegram's 64 -- the old kind is now no route at all (no legacy).
  it('parses school__{token} -- ONE kind for both link flavours, 51 characters', () => {
    const token = 'z'.repeat(43)
    expect(`school__${token}`).toHaveLength(51)
    expect(parseStartParam(`school__${token}`)).toEqual({
      name: 'school-join',
      params: { token },
    })
  })

  it('rejects a school token outside the 16..128 charset/length bound', () => {
    expect(parseStartParam('school__tooshort')).toBeNull()
    expect(parseStartParam(`school__${'c'.repeat(129)}`)).toBeNull()
    expect(parseStartParam('school__has spaces not url-safe')).toBeNull()
  })

  it('does not disturb group_invite__{token} -- the two invite prefixes stay separate routes', () => {
    const token = 'a'.repeat(43)
    expect(parseStartParam(`group_invite__${token}`)).toEqual({
      name: 'group-join',
      params: { token },
    })
    expect(parseStartParam('school__')).toBeNull()
    expect(parseStartParam('school')).toBeNull()
  })

  // Links (3 October): the master-offer consent screen has its own verb,
  // open_master_offer__<group_id> (55 characters), sent by the backend for
  // school.master_offered. The former curator_group_master_offer__
  // was built by nothing and is no route any more (no legacy).
  it('parses open_master_offer__{uuid}; the former kind is gone', () => {
    const schoolId = '123e4567-e89b-12d3-a456-426614174000'
    expect(parseStartParam(`open_master_offer__${schoolId}`)).toEqual({
      name: 'school-master-offer',
      params: { id: schoolId },
    })
    expect(parseStartParam('open_master_offer__not-a-uuid')).toBeNull()
    expect(parseStartParam('open_master_offer')).toBeNull()
  })

  // FE-127 (owner: no alias): a Telegram button sent before the rename carries
  // the former school verb -- it is no route any more, and the guard opens the
  // role's dashboard instead. The new verb needs its uuid.
  it('open_school needs a uuid', () => {
    expect(parseStartParam('open_school__not-a-uuid', 'master')).toBeNull()
  })
  // ===========================================================================
  // T-35: meeting__<22> -- the public practice code as a deep link.
  //
  // THREE AXES OF GARBAGE, matched against the backend's decode_practice_code
  // (stream/links.py). The two copies exist because this route takes a UUID
  // path parameter, so the decode must happen here before a route exists --
  // a language boundary, not a duplication anyone forgot to remove. They must
  // therefore agree on REJECTION, not just on valid input: what the server
  // answers 404 to, this must answer "not a route" to.
  //
  // The fourth axis -- a well-formed code naming a practice that does not
  // exist -- is deliberately NOT here and cannot be: there is no database on
  // this side. That link routes normally and the resolve call on the target
  // screen 404s (see PracticeLiveView.test.ts).
  // ===========================================================================
  describe('T-35: meeting__{code}', () => {
    it('decodes a real code back into the practice uuid and routes to practice-live', () => {
      // Built the same way the backend builds it, so the fixture cannot drift
      // from the algorithm: bytes -> base64url -> strip padding.
      const uuid = '11111111-2222-3333-4444-555555555555'
      const bytes = Uint8Array.from(
        (uuid.replace(/-/g, '').match(/../g) ?? []).map((h) => parseInt(h, 16)),
      )
      const code = btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')

      expect(code).toHaveLength(22)
      expect(parseStartParam(`meeting__${code}`)).toEqual({
        name: 'practice-live',
        params: { practiceId: uuid },
      })
    })

    it('AXIS 1 -- wrong length: neither 21 nor 23 characters is a route', () => {
      expect(parseStartParam(`meeting__${'A'.repeat(21)}`)).toBeNull()
      expect(parseStartParam(`meeting__${'A'.repeat(23)}`)).toBeNull()
    })

    it('AXIS 2 -- wrong charset: 22 characters outside [A-Za-z0-9_-] is not a route', () => {
      expect(parseStartParam(`meeting__${'A'.repeat(20)}!!`)).toBeNull()
      expect(parseStartParam(`meeting__${'A'.repeat(20)}==`)).toBeNull()
      expect(parseStartParam(`meeting__${'тест'.repeat(5)}аб`)).toBeNull()
    })

    it('AXIS 3 -- empty: the prefix alone is not a route', () => {
      expect(parseStartParam('meeting__')).toBeNull()
      expect(parseStartParam('meeting')).toBeNull()
    })
  })
})

describe('isSchoolInviteParam (FE-81 entry gate)', () => {
  const token = 'S'.repeat(43)

  it('agrees with parseStartParam on what a school invite is', () => {
    for (const param of [
      `school__${token}`,
      'school__tooshort',
      `school__${'c'.repeat(129)}`,
      `curator_group_invite__${token}`,
      `group_invite__${token}`,
      'school__',
      '',
    ]) {
      const routed = parseStartParam(param)?.name === 'school-join'
      expect(isSchoolInviteParam(param), param).toBe(routed)
    }
  })

  it('no parameter is no invite', () => {
    expect(isSchoolInviteParam(null)).toBe(false)
  })
})

describe('isSchoolInvitePath (FE-289 entry gate)', () => {
  const token = 'S'.repeat(43)

  it('is the address of the route school-join, for the tokens the startapp accepts', () => {
    for (const candidate of [token, 'tooshort', 'c'.repeat(16), 'c'.repeat(128), 'c'.repeat(129)]) {
      const path = router.resolve({ name: 'school-join', params: { token: candidate } }).path
      expect(isSchoolInvitePath(path), candidate).toBe(isSchoolInviteParam(`school__${candidate}`))
    }
  })

  it('takes a trailing slash and nothing else', () => {
    expect(isSchoolInvitePath(`/schools/join/${token}/`)).toBe(true)
    expect(isSchoolInvitePath(`/schools/join/${token}/x`)).toBe(false)
    expect(isSchoolInvitePath(`/x/schools/join/${token}`)).toBe(false)
    expect(isSchoolInvitePath('')).toBe(false)
  })
})

// FE-287: the list of value kinds is ONE (router/startParams.test.fixture.ts);
// router/openLink.test.ts walks the same list through the Mini App's door and
// the browser's. Here the parser reads it, and every screen it names is a real
// route.
describe('every deep link target resolves in the real route table', () => {
  it.each(START_PARAM_ROLES)('as %s: the parser lands each value where the list says', (role) => {
    for (const { value, lands } of START_PARAM_KINDS) {
      const landing = lands[role]
      const parsed = parseStartParam(value, role)
      if (landing === 'home') {
        expect(parsed, value).toBeNull()
        continue
      }
      expect(parsed, value).toEqual(landing)
      const resolved = router.resolve(landing)
      expect(resolved.name, JSON.stringify(landing)).toBe(landing.name)
      expect(resolved.matched.at(-1)?.path).not.toBe('/:pathMatch(.*)*')
    }
  })

  it.each(NOT_LINKS)('%s is no route', (value) => {
    for (const role of START_PARAM_ROLES) expect(parseStartParam(value, role), role).toBeNull()
  })
})
