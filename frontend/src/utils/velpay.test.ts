// =============================================================================
// VELO Frontend -- velpay window signal helpers (FE-379, velpay contract 3.5)
// =============================================================================

import { describe, it, expect } from 'vitest'
import { isTrustedExternalUrl, pageOrigin, parseVelpaySignal } from '@/utils/velpay'

describe('parseVelpaySignal', () => {
  it('reads velpay.close', () => {
    expect(parseVelpaySignal({ type: 'velpay.close', key: 't1' })).toEqual({
      type: 'velpay.close',
      key: 't1',
    })
  })

  it('reads velpay.open_external with its address', () => {
    expect(
      parseVelpaySignal({ type: 'velpay.open_external', key: 't1', url: 'https://a.example/x' }),
    ).toEqual({ type: 'velpay.open_external', key: 't1', url: 'https://a.example/x' })
  })

  it.each([
    ['null', null],
    ['a string', 'velpay.close'],
    ['a number', 7],
    ['no type', { key: 't1' }],
    ['a type the app does not know', { type: 'velpay.resize', key: 't1' }],
    ['a close without a key', { type: 'velpay.close' }],
    ['a close with a numeric key', { type: 'velpay.close', key: 1 }],
    ['an open_external without a url', { type: 'velpay.open_external', key: 't1' }],
    ['an open_external with a non-string url', { type: 'velpay.open_external', key: 't1', url: 5 }],
  ])('ignores %s', (_name, data) => {
    expect(parseVelpaySignal(data)).toBeNull()
  })

  it('ignores extra fields a newer page version adds', () => {
    expect(parseVelpaySignal({ type: 'velpay.close', key: 't1', reason: 'done' })).toEqual({
      type: 'velpay.close',
      key: 't1',
    })
  })
})

describe('pageOrigin', () => {
  it('is the origin of an https address with the token in the fragment', () => {
    expect(pageOrigin('https://pay.example.com/#abc.def')).toBe('https://pay.example.com')
  })

  it('keeps a non-default port', () => {
    expect(pageOrigin('https://pay.example.com:8443/#t')).toBe('https://pay.example.com:8443')
  })

  it.each([
    ['plain http', 'http://pay.example.com/#t'],
    ['a javascript address', 'javascript:alert(1)'],
    ['a relative address', '/pay#t'],
    ['junk', 'not a url'],
    ['an empty string', ''],
  ])('is null for %s', (_name, url) => {
    expect(pageOrigin(url)).toBeNull()
  })
})

describe('isTrustedExternalUrl', () => {
  const hosts = ['pay.agent.example', 'secure.bank.example:8443']

  it('trusts an https address on a listed host', () => {
    expect(isTrustedExternalUrl('https://pay.agent.example/checkout?id=1', hosts)).toBe(true)
  })

  it('compares hosts case-insensitively', () => {
    expect(isTrustedExternalUrl('https://PAY.Agent.Example/x', ['Pay.AGENT.example'])).toBe(true)
  })

  it('matches a host with its port exactly', () => {
    expect(isTrustedExternalUrl('https://secure.bank.example:8443/x', hosts)).toBe(true)
    expect(isTrustedExternalUrl('https://secure.bank.example/x', hosts)).toBe(false)
  })

  it('refuses a host that is not listed', () => {
    expect(isTrustedExternalUrl('https://evil.example/x', hosts)).toBe(false)
  })

  it('refuses a look-alike that only contains a listed host', () => {
    expect(isTrustedExternalUrl('https://pay.agent.example.evil.example/x', hosts)).toBe(false)
    expect(isTrustedExternalUrl('https://evil.example/pay.agent.example', hosts)).toBe(false)
    expect(isTrustedExternalUrl('https://pay.agent.example@evil.example/x', hosts)).toBe(false)
  })

  it('refuses credentials in the address', () => {
    expect(isTrustedExternalUrl('https://user:pw@pay.agent.example/x', hosts)).toBe(false)
  })

  it.each([
    ['plain http', 'http://pay.agent.example/x'],
    ['a javascript address', 'javascript:alert(1)'],
    ['a relative address', '/checkout'],
    ['junk', 'pay.agent.example'],
  ])('refuses %s', (_name, url) => {
    expect(isTrustedExternalUrl(url, hosts)).toBe(false)
  })

  it('trusts nothing when the list is empty', () => {
    expect(isTrustedExternalUrl('https://pay.agent.example/x', [])).toBe(false)
  })
})
