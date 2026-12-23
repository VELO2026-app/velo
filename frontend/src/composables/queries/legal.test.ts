// =============================================================================
// VELO Frontend -- the record of a consent on the cache (FE-195)
// =============================================================================
//
// What an accept leaves in the entry of the person's consents. The screens over
// it are in LegalConsentBlock.test.ts and OnboardingView.test.ts.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import * as legalApi from '@/api/legal'
import {
  useAcceptLegalDocuments,
  useLegalConsents,
  type LegalConsents,
} from '@/composables/queries/legal'
import { coladaOptions, useQueryScopeStore } from '@/composables/queries/setup'

vi.mock('@/api/legal')

const BODY = { language: 'ru', documents: [{ document: 'terms', version: '1.0' }] }
const RECORDED = {
  consents: [
    { document: 'terms', version: '1.0', language: 'ru', accepted_at: '2026-12-01T00:00:00Z' },
  ],
}

let app: App | null = null
let state: LegalConsents
let accept: (body: typeof BODY) => Promise<unknown>

function mountConsents(): void {
  const Host = defineComponent({
    setup() {
      state = useLegalConsents()
      accept = useAcceptLegalDocuments().mutateAsync
      return () => h('div')
    },
  })
  app = createApp(Host).use(createPinia()).use(PiniaColada, coladaOptions)
  app.mount(document.createElement('div'))
}

beforeEach(() => {
  vi.mocked(legalApi.getLegalConsents).mockReset().mockResolvedValue({ consents: [] })
  vi.mocked(legalApi.acceptLegalDocuments).mockReset().mockResolvedValue(RECORDED)
})

afterEach(() => {
  app?.unmount()
  app = null
})

describe('useAcceptLegalDocuments', () => {
  it('the answer is what the person has accepted, with no second read', async () => {
    mountConsents()
    await flushPromises()
    await accept(BODY)

    expect(state.consents.value).toEqual(RECORDED.consents)
    expect(legalApi.getLegalConsents).toHaveBeenCalledTimes(1)
  })

  it('a read asked before the accept does not land over its answer', async () => {
    let answer!: (value: { consents: [] }) => void
    vi.mocked(legalApi.getLegalConsents).mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    )
    mountConsents()
    await accept(BODY)
    answer({ consents: [] })
    await flushPromises()

    expect(state.consents.value).toEqual(RECORDED.consents)
  })

  it('an answer that comes after the session ended is not the next person’s', async () => {
    let answer!: (value: typeof RECORDED) => void
    vi.mocked(legalApi.acceptLegalDocuments).mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    )
    mountConsents()
    await flushPromises()
    const accepting = accept(BODY)
    await flushPromises()
    app?.runWithContext(() => useQueryScopeStore().$reset())
    answer(RECORDED)
    await accepting
    await flushPromises()

    expect(state.consents.value ?? []).toEqual([])
  })
})
