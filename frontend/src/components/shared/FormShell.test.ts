// =============================================================================
// VELO Frontend -- FormShell tests (FE-309)
//
// The contract here is one rule of the comment field's voice dictation (FE-305):
// a take owns the form from the permission prompt to the transcript, and the
// submit button waits for it. A tap on it in the middle of a take would send the
// form WITHOUT the take (the recording is dropped without a word, or the
// transcript lands after the check-in left). The diary's save holds the same
// way (EntryView, FE-94).
//
// The recorder composable is mocked at its module seam, as in
// VoiceCommentField.test.ts; the field, the shell and the useVoiceFieldInput
// pipeline between them are real. Layout is not visible to happy-dom.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, h, nextTick, reactive, ref, type App } from 'vue'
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

const voice = {
  state: voiceState,
  elapsedSec: voiceElapsed,
  errorReason: voiceError,
  start,
  stop,
  cancel,
}

// The real recorder lets go of the microphone with the scope that made it.
vi.mock('@/composables/useVoiceRecorder', async () => {
  const { onScopeDispose } = await import('vue')
  return {
    useVoiceRecorder: () => {
      onScopeDispose(() => {
        voiceState.value = 'idle'
      })
      return voice as Recorder
    },
  }
})
vi.mock('@/api/transcription', () => ({ transcribeAudio: vi.fn() }))
vi.mock('@/platform', () => ({
  platform: { hapticFeedback: vi.fn(), hapticNotification: vi.fn() },
}))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}))

// -- Mount helpers -----------------------------------------------------------

const shell = reactive({ voiceInput: true, loadError: null as string | null })
const submits = vi.fn()

let app: App | null = null
let host: HTMLElement | null = null

function submitBtn(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('.form-shell__actions button') ?? null
}
function mic(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('[data-testid="voice-mic"]') ?? null
}
function cancelBtn(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('[data-testid="voice-cancel"]') ?? null
}

async function flush(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i++) await nextTick()
}

async function mount(): Promise<void> {
  const { default: FormShell } = await import('@/components/shared/FormShell.vue')
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () =>
      h(FormShell, {
        backLabel: 'Check-in',
        practice: null,
        practiceLoading: false,
        loadError: shell.loadError,
        questionTitle: 'Как вы?',
        questionSubtitle: 'Отметьте состояние',
        comment: '',
        submitting: false,
        submitDisabled: false,
        submitLabel: 'Отправить',
        voiceInput: shell.voiceInput,
        submitted: false,
        successTitle: 'Готово',
        successText: 'Записано',
        onSubmit: submits,
      }),
  }).use(createTestI18n())
  app.mount(host)
  await flush(2)
}

beforeEach(() => {
  shell.voiceInput = true
  shell.loadError = null
  voiceState.value = 'idle'
  voiceElapsed.value = 0
  voiceError.value = null
  submits.mockClear()
  start.mockReset()
  start.mockImplementation(async () => {
    voiceState.value = 'recording'
  })
  cancel.mockReset()
  cancel.mockImplementation(() => {
    voiceState.value = 'idle'
  })
})

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
})

describe('FormShell -- the submit waits for a voice take (FE-309)', () => {
  it('held from the first tap on the mic to the end of the take, and sent again after it', async () => {
    await mount()
    expect(submitBtn()?.disabled).toBe(false)
    submitBtn()?.click()
    expect(submits).toHaveBeenCalledTimes(1)

    mic()?.click()
    await flush()
    expect(submitBtn()?.disabled).toBe(true)

    cancelBtn()?.click()
    await flush()
    expect(submitBtn()?.disabled).toBe(false)
    submitBtn()?.click()
    expect(submits).toHaveBeenCalledTimes(2)
  })

  it('a form without the voice field never holds its submit', async () => {
    shell.voiceInput = false
    await mount()
    expect(mic()).toBeNull()

    submitBtn()?.click()
    expect(submitBtn()?.disabled).toBe(false)
    expect(submits).toHaveBeenCalledTimes(1)
  })

  it('the field swapped out mid-take (a load error rung) leaves no hold behind when the form returns', async () => {
    await mount()
    mic()?.click()
    await flush()
    expect(submitBtn()?.disabled).toBe(true)

    shell.loadError = 'Не загрузилось'
    await flush()
    expect(submitBtn()).toBeNull()
    expect(voiceState.value).toBe('idle')

    shell.loadError = null
    await flush()
    expect(mic()).not.toBeNull()
    expect(submitBtn()?.disabled).toBe(false)
  })
})
