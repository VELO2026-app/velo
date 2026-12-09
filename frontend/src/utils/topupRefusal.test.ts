import { describe, it, expect } from 'vitest'
import { topupRefusalText } from '@/utils/topupRefusal'

describe('topupRefusalText', () => {
  it('gives the phrase of a known velpay code', () => {
    expect(topupRefusalText('declined')).toBe(
      'Платёжная система отклонила оплату. Попробуйте другой способ или другую карту.',
    )
  })

  it('has a phrase for every code of the contract (section 6) the backend can pass on', () => {
    const codes = [
      'key_conflict',
      'bad_currency',
      'no_method',
      'declined',
      'cancelled',
      'attempt_expired',
      'agent_unavailable',
      'expired',
      'already_paid',
      'bad_signature',
      'bad_invoice',
    ]
    const unknown = topupRefusalText('a_code_nobody_knows')
    for (const code of codes) expect(topupRefusalText(code)).not.toBe(unknown)
  })

  it('falls back to the plain phrase for a code it does not know', () => {
    expect(topupRefusalText('a_code_nobody_knows')).toBe('Оплата не прошла. Попробуйте ещё раз.')
  })

  it('falls back to the plain phrase for no code', () => {
    expect(topupRefusalText(null)).toBe('Оплата не прошла. Попробуйте ещё раз.')
  })

  it('never shows the raw code', () => {
    expect(topupRefusalText('a_code_nobody_knows')).not.toContain('a_code_nobody_knows')
  })
})
