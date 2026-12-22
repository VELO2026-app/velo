// ClientRequest (FE-483): what a client comes with, on the psychologist's screens --
// no request, no block; the topics in the server's order, then the own words; personal
// data stays out of attributes and out of recordings.
import { createTestI18n } from '@/locales/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, type App } from 'vue'
import ClientRequest, { hasClientRequest } from '@/components/shared/ClientRequest.vue'
import type { ClientRequest as ClientRequestData } from '@/api/types'

const SLEEP = { id: 'sleep', label: 'Сон' }
const ANXIETY = { id: 'anxiety', label: 'Тревога' }

let app: App | null = null
let root: HTMLElement | null = null

function mount(props: { request: ClientRequestData | null; labelled?: boolean }): HTMLElement {
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp(ClientRequest, props).use(createTestI18n())
  app.mount(root)
  return root
}

const block = (el: HTMLElement) => el.querySelector('[data-testid="client-request"]')

afterEach(() => {
  app?.unmount()
  root?.remove()
})

describe('ClientRequest', () => {
  it('draws nothing without a request', () => {
    expect(block(mount({ request: null }))).toBeNull()
  })

  it('draws nothing for a request with no topic and no words', () => {
    expect(block(mount({ request: { topics: [], text: null } }))).toBeNull()
    expect(hasClientRequest({ topics: [], text: '' })).toBe(false)
  })

  it('names the topics in the order they came, after the title, then the own words', () => {
    const el = mount({ request: { topics: [SLEEP, ANXIETY], text: 'Плохо сплю' } })

    const paragraphs = Array.from(el.querySelectorAll('p')).map((p) => p.textContent)
    expect(paragraphs).toEqual(['Цели: Сон, Тревога', 'Плохо сплю'])
    expect(el.querySelector('.client-request__label')?.textContent).toBe('Цели: ')
  })

  it('puts the own words on the title line when no topic is shown', () => {
    const el = mount({ request: { topics: [], text: 'Плохо сплю' } })

    const paragraphs = Array.from(el.querySelectorAll('p')).map((p) => p.textContent)
    expect(paragraphs).toEqual(['Цели: Плохо сплю'])
  })

  it('shows the own words alone under a section title', () => {
    const el = mount({ request: { topics: [], text: 'Плохо сплю' }, labelled: false })

    const paragraphs = Array.from(el.querySelectorAll('p')).map((p) => p.textContent)
    expect(paragraphs).toEqual(['Плохо сплю'])
  })

  it('leaves the title out where a section title names it', () => {
    const el = mount({ request: { topics: [SLEEP], text: null }, labelled: false })

    expect(el.querySelector('.client-request__label')).toBeNull()
    expect(el.querySelector('.client-request__topics')?.textContent).toBe('Сон')
    expect(el.querySelector('.client-request__text')).toBeNull()
  })

  it('keeps the words out of recordings and out of every attribute', () => {
    const el = mount({ request: { topics: [SLEEP], text: 'Плохо сплю' } })

    expect(block(el)?.classList.contains('ph-no-capture')).toBe(true)
    const attributes = Array.from(el.querySelectorAll('*')).flatMap((node) =>
      Array.from(node.attributes).map((attribute) => attribute.value),
    )
    expect(attributes.some((value) => value.includes('Плохо сплю'))).toBe(false)
  })
})
