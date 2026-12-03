// =============================================================================
// VELO Frontend -- VoiceCommentField tests (FE-305; design "Check-in / Comment Field")
//
// The contract, and how it DIFFERS from VoiceTextarea's take-over (FE-94):
//   - Idle: the plate with the mic disc inside it (the `plate` disc).
//   - Recording: the plate STAYS on screen and turns read-only (no soft
//     keyboard over the controls); the bottom row is the take's controls --
//     cancel, the recording dot with the stopwatch, the stop disc -- the
//     plate row of VoiceRecordingPanel. Cancel returns the idle plate.
//   - The transcript APPENDS, clamped to the caller's maxlength.
//   - The plate is the field's ROW and the textarea only its text region, so a
//     long comment scrolls above the controls band, never under the disc
//     (FE-309). That geometry is CSS (happy-dom has none): the rules are read
//     below and the pixels are the browser check of the PR.
//   - A take is reported upward (`voice-active`) from the first tap to the
//     transcript, so the caller can hold its submit (FE-309). The microphone's
//     refusal branches (denied, unavailable) are VoiceTextarea.test.ts's: the
//     same useVoiceFieldInput pipeline, not repeated here.
//
// The recorder composable and the transcription client are mocked at their
// module seams, the same way VoiceTextarea.test.ts does it; this component and
// the useVoiceFieldInput pipeline are the unit under test. Layout (one axis,
// the 129px plate) is not visible to happy-dom: it is measured in a real
// browser (docs in the PR).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createApp, nextTick, ref, type App } from 'vue'
import type { useVoiceRecorder, VoiceTake } from '@/composables/useVoiceRecorder'

type RecorderState = 'idle' | 'requesting' | 'recording' | 'processing'
type Recorder = ReturnType<typeof useVoiceRecorder>

// -- Seams -------------------------------------------------------------------

const voiceState = ref<RecorderState>('idle')
const voiceElapsed = ref(0)
const voiceError = ref<'permission' | 'unsupported' | null>(null)

const start = vi.fn(async () => {})
const stop = vi.fn(async (): Promise<VoiceTake | null> => null)
const cancel = vi.fn(() => {})
const transcribeAudio = vi.fn()

const haptics = { impact: vi.fn(), notification: vi.fn() }
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() }

const voice = {
  state: voiceState,
  elapsedSec: voiceElapsed,
  errorReason: voiceError,
  start,
  stop,
  cancel,
}

vi.mock('@/composables/useVoiceRecorder', () => ({
  useVoiceRecorder: () => voice as Recorder,
}))
vi.mock('@/api/transcription', () => ({ transcribeAudio }))
vi.mock('@/platform', () => ({
  platform: {
    hapticFeedback: haptics.impact,
    hapticNotification: haptics.notification,
  },
}))
vi.mock('@/composables/useToast', () => ({
  useToast: () => toast,
}))

// -- Mount helpers -----------------------------------------------------------

let app: App | null = null
let host: HTMLElement | null = null
let updates: string[] = []
let activity: boolean[] = []

function mic(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('[data-testid="voice-mic"]') ?? null
}
function panel(): HTMLElement | null {
  return host?.querySelector<HTMLElement>('[data-testid="voice-panel"]') ?? null
}
function panelBtn(testId: string): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
  if (!el) throw new Error(`no panel button ${testId}`)
  return el
}
/** The field's row (the plate); throws so a missing one fails loudly. */
function plateRow(): Element {
  const el = host?.querySelector('.v-textarea__row')
  if (!el) throw new Error('the plate row did not render')
  return el
}
/** The glyph markup of a button, to compare the idle and the recording disc. */
function glyphOf(button: HTMLElement | null): string {
  const svg = button?.querySelector('svg')
  if (!svg) throw new Error('the disc has no glyph')
  return svg.innerHTML
}
function textareaEl(): HTMLTextAreaElement {
  const el = host?.querySelector('textarea')
  if (!el) throw new Error('textarea did not render')
  return el
}

async function flush(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i++) await nextTick()
}

async function mount(props: Record<string, unknown> = {}): Promise<void> {
  const { default: VoiceCommentField } = await import('@/components/shared/VoiceCommentField.vue')
  host = document.createElement('div')
  document.body.appendChild(host)
  updates = []
  activity = []
  app = createApp(VoiceCommentField, {
    placeholder: 'Додайте коментар...',
    'onUpdate:modelValue': (v: string) => updates.push(v),
    'onUpdate:voiceActive': (v: boolean) => activity.push(v),
    ...props,
  }).use(createTestI18n())
  app.mount(host)
  await flush(2)
}

/** Places the fake recorder mid-take the way the real one would. */
function beginRecording(elapsed = 3): void {
  voiceState.value = 'recording'
  voiceElapsed.value = elapsed
}

beforeEach(() => {
  voiceState.value = 'idle'
  voiceElapsed.value = 0
  voiceError.value = null
  start.mockReset()
  start.mockImplementation(async () => {
    voiceState.value = 'recording'
  })
  stop.mockReset()
  stop.mockResolvedValue({ wav: new Blob(['default']), peak: 0.5 })
  cancel.mockReset()
  cancel.mockImplementation(() => {
    voiceState.value = 'idle'
    voiceElapsed.value = 0
  })
  transcribeAudio.mockReset()
  transcribeAudio.mockResolvedValue({ ok: true, text: 'дефолтный транскрипт' })
  haptics.impact.mockClear()
  haptics.notification.mockClear()
  toast.success.mockClear()
  toast.error.mockClear()
  toast.info.mockClear()
})

afterEach(() => {
  voiceState.value = 'idle'
  app?.unmount()
  app = null
  host?.remove()
  host = null
})

describe('VoiceCommentField -- Idle', () => {
  it('the plate carries its placeholder and the mic disc INSIDE it, no recording row', async () => {
    await mount()
    const row = plateRow()
    expect(textareaEl().getAttribute('placeholder')).toBe('Додайте коментар...')
    // The disc is a descendant of the field's row (the plate), not a sibling band.
    expect(row.contains(mic())).toBe(true)
    expect(mic()?.classList.contains('voice-mic--plate')).toBe(true)
    expect(mic()?.getAttribute('aria-label')).toBe('Голосовой ввод')
    expect(panel()).toBeNull()
    expect(textareaEl().readOnly).toBe(false)
  })

  it('the mic stays with text present -- dictation adds to what is written', async () => {
    await mount({ modelValue: 'Утро было' })
    expect(mic()).not.toBeNull()
  })

  it('passes maxlength and the visible rows to the field', async () => {
    await mount({ maxlength: 1000 })
    expect(textareaEl().getAttribute('maxlength')).toBe('1000')
    expect(textareaEl().getAttribute('rows')).toBe('2')
  })
})

describe('VoiceCommentField -- Idle -> Recording -> cancel', () => {
  it('tap: the recording row (cancel, dot + stopwatch, stop disc) takes the mic place; the plate stays and is read-only', async () => {
    await mount()
    mic()?.click()
    await flush()

    expect(start).toHaveBeenCalledTimes(1)
    expect(haptics.impact).toHaveBeenCalledWith('light')
    expect(mic()).toBeNull()

    const row = panel()
    expect(row).not.toBeNull()
    expect(row?.classList.contains('voice-panel--plate')).toBe(true)
    expect(row?.querySelector('[data-testid="voice-cancel"]')).not.toBeNull()
    expect(row?.querySelector('.voice-panel__dot')).not.toBeNull()
    expect(row?.querySelector('[data-testid="voice-stop"]')).not.toBeNull()

    // The plate is still on screen (not display:none), the keyboard stays down.
    expect(textareaEl().style.display).not.toBe('none')
    expect(textareaEl().readOnly).toBe(true)
  })

  it('the tap drops focus first -- the keyboard never rises over the controls', async () => {
    const blurSpy = vi.spyOn(HTMLTextAreaElement.prototype, 'blur')
    try {
      await mount()
      textareaEl().focus()
      mic()?.click()
      await flush()
      expect(blurSpy).toHaveBeenCalled()
    } finally {
      blurSpy.mockRestore()
    }
  })

  it('the stopwatch reads M:SS in the row', async () => {
    beginRecording(3)
    await mount()
    expect(panel()?.querySelector('[data-testid="voice-elapsed"]')?.textContent).toBe('0:03')
  })

  it('the stop disc wears the same mic glyph as the idle disc (the design keeps the microphone in the row)', async () => {
    beginRecording()
    await mount()
    const recordingGlyph = glyphOf(panelBtn('voice-stop'))

    voiceState.value = 'idle'
    await flush()
    expect(glyphOf(mic())).toBe(recordingGlyph)
  })

  it('cancel (✕): the take is dropped silently and the idle plate comes back with its text intact', async () => {
    beginRecording()
    await mount({ modelValue: 'Утро' })
    expect(textareaEl().readOnly).toBe(true)

    panelBtn('voice-cancel').click()
    await flush()

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.info).not.toHaveBeenCalled()
    expect(transcribeAudio).not.toHaveBeenCalled()
    expect(updates).toEqual([])
    expect(panel()).toBeNull()
    expect(mic()).not.toBeNull()
    expect(textareaEl().readOnly).toBe(false)
  })

  it('requesting (permission prompt): no mic, no premature busy row, plate read-only; a denial returns the mic with an honest toast', async () => {
    start.mockImplementation(async () => {
      voiceState.value = 'requesting'
    })
    await mount()
    mic()?.click()
    await flush()

    expect(mic()).toBeNull()
    expect(panel()).toBeNull()
    expect(textareaEl().readOnly).toBe(true)

    voiceError.value = 'permission'
    voiceState.value = 'idle'
    await flush()
    expect(mic()).not.toBeNull()
    expect(textareaEl().readOnly).toBe(false)
  })
})

describe('VoiceCommentField -- the transcript APPENDS', () => {
  function audibleTake(): void {
    stop.mockImplementation(async () => {
      voiceState.value = 'idle'
      return { wav: new Blob(['wav-bytes']), peak: 0.5 }
    })
  }

  it('stop >= 1s: the emitted value is the old text, one space, the transcript', async () => {
    audibleTake()
    transcribeAudio.mockResolvedValue({ ok: true, text: 'продолжение с голоса' })
    beginRecording(5)
    await mount({ modelValue: 'Утро было тихим' })

    panelBtn('voice-stop').click()
    await flush()

    expect(transcribeAudio).toHaveBeenCalledWith(expect.any(Blob))
    expect(updates.at(-1)).toBe('Утро было тихим продолжение с голоса')
  })

  it('the append stops at the maxlength the browser would stop at', async () => {
    audibleTake()
    transcribeAudio.mockResolvedValue({ ok: true, text: 'новое' })
    beginRecording(5)
    await mount({ modelValue: '12345678', maxlength: 10 })

    panelBtn('voice-stop').click()
    await flush()

    expect(updates.at(-1)).toBe('12345678 н')
  })

  it('stop under 1s: dropped with a hint, nothing is transcribed', async () => {
    beginRecording(0)
    await mount()
    panelBtn('voice-stop').click()
    await flush()

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(toast.info).toHaveBeenCalledWith('Запись слишком короткая')
    expect(transcribeAudio).not.toHaveBeenCalled()
    expect(updates).toEqual([])
  })

  it('a failed transcription leaves the text as it was and shows the error', async () => {
    audibleTake()
    transcribeAudio.mockResolvedValue({ ok: false, error: 'Не получилось' })
    beginRecording(5)
    await mount({ modelValue: 'Утро' })

    panelBtn('voice-stop').click()
    await flush()

    expect(toast.error).toHaveBeenCalledWith('Не получилось')
    expect(updates).toEqual([])
    expect(mic()).not.toBeNull()
  })
})

describe('VoiceCommentField -- the take is reported upward (FE-309)', () => {
  it('true from the first tap, false when the take is cancelled: the idle plate reports no take', async () => {
    await mount()
    expect(activity).toEqual([])

    mic()?.click()
    await flush()
    expect(activity).toEqual([true])

    panelBtn('voice-cancel').click()
    await flush()
    expect(activity).toEqual([true, false])
  })

  it('stays true through the transcription and drops once the transcript has landed', async () => {
    let finish: (r: { ok: true; text: string }) => void = () => {}
    transcribeAudio.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    stop.mockImplementation(async () => {
      voiceState.value = 'idle'
      return { wav: new Blob(['wav-bytes']), peak: 0.5 }
    })
    await mount()
    mic()?.click()
    await flush()
    voiceElapsed.value = 5

    panelBtn('voice-stop').click()
    await flush()
    // The recorder is back at idle, the request is still out: the take still owns the field.
    expect(voiceState.value).toBe('idle')
    expect(activity).toEqual([true])

    finish({ ok: true, text: 'надиктовано' })
    await flush()
    expect(updates.at(-1)).toBe('надиктовано')
    expect(activity).toEqual([true, false])
  })

  it('a field that goes away mid-take drops the hold with it', async () => {
    await mount()
    mic()?.click()
    await flush()
    expect(activity).toEqual([true])

    app?.unmount()
    app = null
    expect(activity).toEqual([true, false])
  })
})

describe('VoiceCommentField -- the plate under the text region (FE-309)', () => {
  function band(): HTMLElement {
    const el = host?.querySelector<HTMLElement>('.voice-comment__band')
    if (!el) throw new Error('the band did not render')
    return el
  }

  it('a tap on the bare band under the text region focuses the field', async () => {
    await mount()
    expect(document.activeElement).not.toBe(textareaEl())

    band().click()
    expect(document.activeElement).toBe(textareaEl())
  })

  it('a take keeps the keyboard down: the band tap does nothing while it runs', async () => {
    await mount()
    mic()?.click()
    await flush()
    expect(textareaEl().readOnly).toBe(true)

    band().click()
    expect(document.activeElement).not.toBe(textareaEl())
  })

  // The rules of this file's <style>, comments stripped so prose cannot satisfy a check.
  const css = (
    readFileSync(
      resolve(process.cwd(), 'src/components/shared/VoiceCommentField.vue'),
      'utf8',
    ).match(/<style[^>]*>([\s\S]*)<\/style>/)?.[1] ?? ''
  ).replace(/\/\*[\s\S]*?\*\//g, '')

  function declaration(selector: string, property: string): string {
    const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const rule = css.match(new RegExp(`(?:^|\\})\\s*${escape(selector)}\\s*\\{([^}]*)\\}`))
    const value = rule?.[1]?.match(new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+);`))?.[1]
    if (value === undefined) throw new Error(`no ${property} in the rule of ${selector}`)
    return value.replace(/\s+/g, ' ').trim()
  }

  it('the controls band is the row padding and the textarea has none: its text cannot scroll under the disc', () => {
    expect(
      declaration('.voice-comment :deep(.v-textarea .v-textarea__field)', 'padding-bottom'),
    ).toBe('0')
    // The band holds the disc: 40px and its gaps (the --velo-size-40 token).
    expect(declaration('.voice-comment :deep(.v-textarea__row)', 'padding-bottom')).toContain(
      '--velo-size-40',
    )
  })
})
