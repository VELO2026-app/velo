// =============================================================================
// VELO Frontend -- api/telegramPending.ts Unit Tests (FE-283)
// =============================================================================
//
// What the Telegram doors' 409 telegram_unknown refusal is read as: the held
// Telegram the choice screen is built from, and nothing else.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { ApiResponseError } from '@/api/client'
import { heldTelegramFrom } from '@/api/telegramPending'

/** The door's refusal as the client builds it from the 409 body. */
function door(extra: Record<string, unknown>, status = 409, code = 'telegram_unknown') {
  return Object.assign(
    new ApiResponseError(status, 'This Telegram has no account here yet.', code),
    {
      extra,
    },
  )
}

describe('heldTelegramFrom', () => {
  it('reads the token and who Telegram says it is', () => {
    const held = heldTelegramFrom(
      door({
        pending: 'tok_abc',
        expires_at: '2026-11-30T12:10:00+00:00',
        telegram: { first_name: 'Anna', username: 'anna' },
      }),
    )

    expect(held).toEqual({ token: 'tok_abc', firstName: 'Anna', username: 'anna' })
  })

  it('a Telegram that sent no name and no handle is still held, by token alone', () => {
    expect(
      heldTelegramFrom(
        door({ pending: 'tok_abc', telegram: { first_name: null, username: null } }),
      ),
    ).toEqual({ token: 'tok_abc', firstName: null, username: null })
    expect(heldTelegramFrom(door({ pending: 'tok_abc' }))).toEqual({
      token: 'tok_abc',
      firstName: null,
      username: null,
    })
  })

  it.each([
    ['no token', door({ telegram: { first_name: 'Anna', username: null } })],
    ['an empty token', door({ pending: '' })],
    ['a token that is not a string', door({ pending: 7 })],
  ])('%s: nothing to finish the choice with, so not held', (_name, error) => {
    expect(heldTelegramFrom(error)).toBeNull()
  })

  it.each([
    ['another 409', door({ pending: 'tok_abc' }, 409, 'telegram_taken')],
    ['another status with the code', door({ pending: 'tok_abc' }, 400)],
    ['a plain Error', new Error('boom')],
    ['nothing', null],
  ])('%s is not the door asking who the person is', (_name, error) => {
    expect(heldTelegramFrom(error)).toBeNull()
  })
})
