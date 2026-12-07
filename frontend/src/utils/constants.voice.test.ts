// =============================================================================
// VELO Frontend -- constants (voice flags): ONE condition for every mic (FE-163, FE-326)
// =============================================================================
// A mic is drawn when the transcription service is connected AND the instance turns the
// `llm` option on. The service is connected (VOICE_TRANSCRIPTION_CONNECTED ships true,
// FE-342), so the shipped constants follow the instance's `llm`; the pure
// voiceInputAvailable() carries the table of both flags, `connected` included.
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest'
import { voiceInputAvailable, VOICE_TRANSCRIPTION_CONNECTED } from '@/utils/constants'

afterEach(async () => {
  const { applyInstanceConfig } = await import('@/platform/instance')
  applyInstanceConfig(null)
  vi.resetModules()
})

async function constantsWith(llm: string | null) {
  vi.resetModules()
  const { applyInstanceConfig } = await import('@/platform/instance')
  applyInstanceConfig(llm === null ? null : { options: { llm } })
  return import('@/utils/constants')
}

describe('voice input flags of the build (FE-342: the transcription service is connected)', () => {
  it('the build says the service is connected', () => {
    expect(VOICE_TRANSCRIPTION_CONNECTED).toBe(true)
  })

  it.each([
    ['golden build (no options block: every option on)', null, true],
    ['llm on', 'true', true],
    ['llm off', 'false', false],
  ])('%s: composers and fields follow llm', async (_name, llm, mic) => {
    const c = await constantsWith(llm)
    expect(c.COMPOSER_VOICE_INPUT).toBe(mic)
    expect(c.TEXTAREA_VOICE_INPUT).toBe(mic)
  })

  it.each([
    ['llm on', 'true'],
    ['llm off', 'false'],
  ])('composers and fields share the one condition (%s)', async (_name, llm) => {
    const c = await constantsWith(llm)
    expect(c.COMPOSER_VOICE_INPUT).toBe(c.TEXTAREA_VOICE_INPUT)
  })
})

describe('voiceInputAvailable', () => {
  it('connected and llm on: the mic is on', () => {
    expect(voiceInputAvailable(true, true)).toBe(true)
  })

  it('connected, llm off: no mic (the instance decides, FE-163)', () => {
    expect(voiceInputAvailable(false, true)).toBe(false)
  })

  it('not connected: no mic, whatever llm says (FE-326)', () => {
    expect(voiceInputAvailable(true, false)).toBe(false)
    expect(voiceInputAvailable(false, false)).toBe(false)
  })

  it("without a second argument it is the build's own flag", () => {
    expect(voiceInputAvailable(true)).toBe(VOICE_TRANSCRIPTION_CONNECTED)
    expect(voiceInputAvailable(false)).toBe(false)
  })
})
