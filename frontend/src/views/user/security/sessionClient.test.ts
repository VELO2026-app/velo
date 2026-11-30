// =============================================================================
// VELO Frontend -- how a session is named (FE-286)
// =============================================================================
//
// The User-Agents are real ones (as the browsers and Telegram send them); the
// reading must tell apart the pairs that look alike -- Edge and Opera carry
// "Chrome", every iOS browser carries "Safari" and "Mac OS X", Android carries
// "Linux" -- and must never guess for a header it cannot read.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { deviceLabel, methodLabel } from './sessionClient'

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const SAFARI_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const SAFARI_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const CHROME_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1'
const FIREFOX_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0'
const EDGE_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0'
const OPERA_LINUX =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0'
const CHROME_ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
const TELEGRAM_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Telegram-iOS'

describe('deviceLabel', () => {
  it.each([
    ['Chrome on a Mac', CHROME_MAC, 'Chrome · macOS'],
    ['Safari on a Mac', SAFARI_MAC, 'Safari · macOS'],
    ['Safari on an iPhone (not macOS: it says "Mac OS X" too)', SAFARI_IOS, 'Safari · iOS'],
    ['Chrome on an iPhone', CHROME_IOS, 'Chrome · iOS'],
    ['Firefox on Windows', FIREFOX_WIN, 'Firefox · Windows'],
    ['Edge (it says "Chrome" too)', EDGE_WIN, 'Edge · Windows'],
    ['Opera (it says "Chrome" too)', OPERA_LINUX, 'Opera · Linux'],
    ['Chrome on Android (not Linux: it says "Linux" too)', CHROME_ANDROID, 'Chrome · Android'],
    ['Telegram on an iPhone', TELEGRAM_IOS, 'Telegram · iOS'],
  ])('%s', (_name, userAgent, label) => {
    expect(deviceLabel(userAgent)).toBe(label)
  })

  it('shows the part it recognized when only one is', () => {
    expect(deviceLabel('Mozilla/5.0 Gecko/20100101 Firefox/132.0')).toBe('Firefox')
    expect(deviceLabel('SomeClient/1.0 (Android 14)')).toBe('Android')
  })

  it('says the device is not recognized for a header it cannot read and for none', () => {
    expect(deviceLabel('curl/8.4.0')).toBe('Устройство не определено')
    expect(deviceLabel(null)).toBe('Устройство не определено')
  })
})

describe('methodLabel', () => {
  it.each([
    ['telegram_mini_app', 'Вход через Telegram в приложении'],
    ['telegram_browser', 'Вход через Telegram в браузере'],
    ['password', 'Вход по почте и паролю'],
    ['registration', 'Регистрация по почте'],
  ])('%s is worded', (method, label) => {
    expect(methodLabel(method)).toBe(label)
  })

  it('has no words for a session that does not say, or a method this build does not know', () => {
    expect(methodLabel(null)).toBeNull()
    expect(methodLabel('passkey')).toBeNull()
  })
})
