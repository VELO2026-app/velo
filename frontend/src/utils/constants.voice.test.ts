// =============================================================================
// VELO Frontend -- constants (voice flags): ONE condition for every mic (FE-163, FE-326)
// =============================================================================
// A mic is drawn when the transcription service is connected AND the instance turns the
// `llm` option on. The service is not connected yet (VOICE_TRANSCRIPTION_CONNECTED ships
// false), so the shipped constants are off whatever `llm` says; the pure
// voiceInputAvailable() carries the rest of the table.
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

describe('voice input flags of the build (FE-326: the transcription service is not connected)', () => {
  it('the build says the service is not connected', () => {
    expect(VOICE_TRANSCRIPTION_CONNECTED).toBe(false)
  })

  it.each([
    ['golden build (no options block)', null],
    ['llm on', 'true'],
    ['llm off', 'false'],
  ])('%s: no mic in composers or fields', async (_name, llm) => {
    const c = await constantsWith(llm)
    expect(c.COMPOSER_VOICE_INPUT).toBe(false)
    expect(c.TEXTAREA_VOICE_INPUT).toBe(false)
  })

  it('composers and fields share the one condition', async () => {
    const c = await constantsWith('true')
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
  })
})
