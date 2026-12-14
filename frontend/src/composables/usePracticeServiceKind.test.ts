// =============================================================================
// VELO Frontend -- usePracticeServiceKind (FE-396, BE-318)
// =============================================================================
//
// The states of the field (loading, failed, no kinds, kinds on offer), who must
// pick a kind (create yes, edit never), the stored kind that is switched off,
// the pick the active kinds do not hold, and the two refusals the backend gives
// for a kind, and the default number of places of a new practice (FE-457). The
// screens' suites pin the wiring into the forms.
// =============================================================================

import { describe, it, expect, vi } from 'vitest'
import { effectScope, nextTick, reactive, ref, shallowRef } from 'vue'
import { ApiResponseError } from '@/api/client'
import type { ServiceKindResponse } from '@/api/serviceKinds'
import { usePracticeServiceKind } from '@/composables/usePracticeServiceKind'

const kinds = shallowRef<ServiceKindResponse[] | null>(null)
const failed = ref(false)
const reload = vi.fn(async () => {})
vi.mock('@/composables/queries/serviceKinds', async () => {
  const { computed } = await import('vue')
  return {
    useServiceKinds: () => ({
      kinds: computed(() => kinds.value),
      loading: computed(() => kinds.value === null && !failed.value),
      failed: computed(() => failed.value),
      reload: () => reload(),
    }),
  }
})

const kind = (value: string, label: string): ServiceKindResponse => ({
  id: `id-${value}`,
  value,
  label,
  display_order: 1,
  is_active: true,
  billed_per_event: false,
})
const WEBINAR = kind('webinar', 'Вебинар')
const TRAINING = kind('training', 'Тренинг')
const CONSULTATION = kind('consultation', 'Консультация')
const GROUP_THERAPY = { ...kind('group', 'Групповая терапия'), billed_per_event: true }

function setup(stored?: () => string, pick = '') {
  kinds.value = null
  failed.value = false
  reload.mockClear()
  const form = reactive({ service_kind: pick, max_participants_raw: '' })
  const scope = effectScope()
  const field = scope.run(() => usePracticeServiceKind(form, stored))
  if (!field) throw new Error('the scope did not run')
  return { form, field, scope }
}

function badRequest(code: string): ApiResponseError {
  return new ApiResponseError(400, `detail ${code}`, code)
}

describe('usePracticeServiceKind', () => {
  it('is loading until the first answer, failed when it fails, none for an empty list', async () => {
    const { field } = setup()
    expect(field.state.value).toBe('loading')

    failed.value = true
    expect(field.state.value).toBe('failed')

    failed.value = false
    kinds.value = []
    expect(field.state.value).toBe('none')

    kinds.value = [WEBINAR]
    expect(field.state.value).toBe('ready')
  })

  it('offers the active kinds in the catalog order', () => {
    const { field } = setup()
    kinds.value = [WEBINAR, TRAINING]

    expect(field.options.value).toEqual([
      { value: 'webinar', label: 'Вебинар' },
      { value: 'training', label: 'Тренинг' },
    ])
  })

  it('create: required while kinds are on offer or not yet known, not once the list is empty', () => {
    const { field } = setup()
    expect(field.required.value).toBe(true)

    failed.value = true
    expect(field.required.value).toBe(true)

    failed.value = false
    kinds.value = [WEBINAR]
    expect(field.required.value).toBe(true)

    kinds.value = []
    expect(field.required.value).toBe(false)
  })

  it('edit: never required, a practice stored without a kind stays editable', () => {
    const { field } = setup(() => '')
    kinds.value = [WEBINAR]

    expect(field.required.value).toBe(false)
  })

  it('edit: the stored kind stays on offer when it is switched off, and the field says so', () => {
    const { field } = setup(() => 'old', 'old')
    kinds.value = [WEBINAR]

    expect(field.options.value.map((o) => o.value)).toEqual(['webinar', 'old'])
    // Named by what it is, never by its machine value.
    expect(field.options.value[1]?.label).toBe('Отключённый вид')
    expect(field.hint.value).toBe(
      'Этот вид услуги отключён в справочнике. Можно оставить его или выбрать другой.',
    )
  })

  it('edit: no note while the stored kind is listed, or after another one is picked', () => {
    const { form, field } = setup(() => 'webinar', 'webinar')
    kinds.value = [WEBINAR, TRAINING]
    expect(field.hint.value).toBe('')

    form.service_kind = 'training'
    expect(field.hint.value).toBe('')
  })

  it('create: a pick the known kinds do not hold (a restored draft) is cleared; a held one stays', async () => {
    const { form } = setup(undefined, 'gone')
    kinds.value = [WEBINAR]
    await nextTick()
    expect(form.service_kind).toBe('')

    form.service_kind = 'webinar'
    await nextTick()
    expect(form.service_kind).toBe('webinar')
  })

  it('create: a pick made before the kinds were known is judged by them, not dropped before', async () => {
    const { form } = setup(undefined, 'webinar')
    await nextTick()
    expect(form.service_kind).toBe('webinar')

    kinds.value = [TRAINING]
    await nextTick()
    expect(form.service_kind).toBe('')
  })

  it('edit: a pick the kinds do not hold falls back to the stored kind, not to none', async () => {
    const { form } = setup(() => 'old', 'old')
    kinds.value = [WEBINAR]
    form.service_kind = 'gone'
    await nextTick()

    expect(form.service_kind).toBe('old')
  })

  it('takes the two refusals of a kind into the field, asks for the kinds again, and no other failure', () => {
    const { field } = setup()

    expect(field.takeRefusal(badRequest('service_kind_required'))).toBe(true)
    expect(field.refusal.value).toBe('Выберите вид услуги из списка')
    expect(reload).toHaveBeenCalledTimes(1)

    field.clearRefusal()
    expect(field.refusal.value).toBe('')

    expect(field.takeRefusal(badRequest('service_kind_not_active'))).toBe(true)
    expect(field.refusal.value).toBe('Этот вид услуги больше недоступен. Выберите другой.')

    field.onPicked()
    expect(field.refusal.value).toBe('')

    reload.mockClear()
    expect(field.takeRefusal(badRequest('direction_not_confirmed'))).toBe(false)
    expect(field.takeRefusal(new ApiResponseError(500, 'x', 'service_kind_required'))).toBe(false)
    expect(field.takeRefusal(new Error('boom'))).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})

// FE-457: the places a new practice starts with follow the billing of its kind.
describe('usePracticeServiceKind: the default places', () => {
  function onForm(stored?: () => string) {
    const ctx = setup(stored)
    kinds.value = [CONSULTATION, WEBINAR, GROUP_THERAPY]
    const pick = (value: string): void => {
      ctx.form.service_kind = value
      ctx.field.onPicked()
    }
    return { ...ctx, pick }
  }
  const quietly = vi.fn((write: () => void) => write())

  it('create: a kind billed per participant starts with 1, a kind billed as an event with no limit', () => {
    const { form, pick } = onForm()

    pick('group')
    expect(form.max_participants_raw).toBe('')

    pick('consultation')
    expect(form.max_participants_raw).toBe('1')

    pick('group')
    expect(form.max_participants_raw).toBe('')
  })

  it('create: a number the master set stays through every pick', () => {
    const { form, pick } = onForm()
    form.max_participants_raw = '5'

    pick('consultation')
    expect(form.max_participants_raw).toBe('5')
    pick('group')
    expect(form.max_participants_raw).toBe('5')
  })

  it('create: a 1 the master typed before any kind stays through a one-to-one kind and an event', () => {
    const { form, pick } = onForm()
    form.max_participants_raw = '1'

    pick('consultation')
    pick('group')

    expect(form.max_participants_raw).toBe('1')
  })

  it('create: a 1 the master typed back over the default stays on an event', () => {
    const { form, pick } = onForm()
    pick('consultation')
    form.max_participants_raw = '3'
    form.max_participants_raw = '1'

    pick('group')

    expect(form.max_participants_raw).toBe('1')
  })

  it('create: a released 1 (a restored draft brings it) stays on an event', () => {
    const { form, field, pick } = onForm()
    pick('consultation')
    field.releasePlaces()

    pick('group')

    expect(form.max_participants_raw).toBe('1')
  })

  it('create: a template fills an empty field only, and its 1 stays on an event', () => {
    const { form, field, pick } = onForm()
    pick('consultation')
    // The template holds the same 1 the default wrote: no write tells them apart.
    field.onTemplateApplied(quietly)
    pick('group')
    expect(form.max_participants_raw).toBe('1')

    form.service_kind = 'consultation'
    form.max_participants_raw = ''
    field.onTemplateApplied(quietly)
    expect(form.max_participants_raw).toBe('1')
    // A default the template took is a default: an event drops it.
    pick('group')
    expect(form.max_participants_raw).toBe('')
  })

  it('create: a template that came before the kinds gets the default when they are read, once', async () => {
    const { form, field } = setup(undefined, 'consultation')
    quietly.mockClear()
    field.onTemplateApplied(quietly)
    expect(form.max_participants_raw).toBe('')

    kinds.value = [CONSULTATION]
    await nextTick()
    expect(form.max_participants_raw).toBe('1')

    form.max_participants_raw = ''
    kinds.value = [CONSULTATION, WEBINAR]
    await nextTick()
    expect(form.max_participants_raw).toBe('')
    expect(quietly).toHaveBeenCalledTimes(1)
  })

  it('create: the first read of the kinds settles what a template was owed', async () => {
    const { form, field } = setup(undefined, 'consultation')
    field.onTemplateApplied(quietly)
    kinds.value = [{ ...CONSULTATION, billed_per_event: true }]
    await nextTick()

    kinds.value = [CONSULTATION]
    await nextTick()

    expect(form.max_participants_raw).toBe('')
  })

  it('create: a field written while the kinds were read is not filled, even when emptied again', async () => {
    const { form, field } = setup(undefined, 'consultation')
    field.onTemplateApplied(quietly)
    form.max_participants_raw = '4'
    form.max_participants_raw = ''

    kinds.value = [CONSULTATION]
    await nextTick()

    expect(form.max_participants_raw).toBe('')
  })

  it('edit: neither a pick nor a template writes the places', () => {
    const { form, field, pick } = onForm(() => '')

    pick('consultation')
    field.onTemplateApplied(quietly)
    expect(form.max_participants_raw).toBe('')

    form.max_participants_raw = '1'
    pick('group')
    expect(form.max_participants_raw).toBe('1')
  })
})
