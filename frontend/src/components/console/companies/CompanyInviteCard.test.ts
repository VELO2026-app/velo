// =============================================================================
// VELO Frontend -- CompanyInviteCard tests (FE-456)
// =============================================================================
//
// What the card owns: the link that is copied, the picture that is downloaded,
// and a change of the link that never leaves a dead one on the screen -- told
// or not, alone or with another admin. Which company gets the card, and what a
// school opened meanwhile does, is ConsoleCompanyDetailView.test.ts. The seam
// mocked is @/api/adminCompanies.
//
// The canvas and the download are the browser's: what is drawn and under which
// name is checked here, that a scanner reads the picture was checked by hand with a decoder.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import CompanyInviteCard from '@/components/console/companies/CompanyInviteCard.vue'
import * as companiesApi from '@/api/adminCompanies'
import { ApiResponseError } from '@/api/client'
import { coladaOptions } from '@/composables/queries/setup'
import { createTestI18n } from '@/locales/testing'

vi.mock('@/api/adminCompanies')
const picture = vi.hoisted(() => ({ draw: vi.fn(), save: vi.fn() }))
vi.mock('@/platform/pathPng', () => ({ pathPng: picture.draw }))
vi.mock('@/platform/download', () => ({ downloadFile: picture.save }))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess }),
}))

/** The company's invite link as the server holds it. */
let invite: string
let app: App | null = null
let host: HTMLElement | null = null
let refetch: () => Promise<void>

async function flush(): Promise<void> {
  for (let n = 0; n < 8; n++) await nextTick()
  await vi.advanceTimersByTimeAsync(0)
  for (let n = 0; n < 6; n++) await nextTick()
}

async function mount(props: { frozen?: boolean } = {}): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(CompanyInviteCard, { companyId: 'c1', companyName: 'Company one', ...props })
    .use(createTestI18n())
    .use(createPinia())
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  const cache = app.runWithContext(() => useQueryCache())
  // What a window focus does: ask again over what is already shown.
  refetch = async () => {
    // A refetch that fails rejects here too; the screen is what is checked.
    await cache.invalidateQueries().catch(() => {})
    await flush()
  }
  await flush()
}

function text(el: Element | null | undefined): string {
  return el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
}
const section = (id: string) => host?.querySelector(`[data-testid="${id}"]`) ?? null
function button(scope: ParentNode | null | undefined, label: string): HTMLButtonElement {
  const found = Array.from(scope?.querySelectorAll('button') ?? []).find((b) => text(b) === label)
  if (!found) throw new Error(`no button ${label}`)
  return found
}
const dialog = () =>
  Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).pop() ?? null

beforeEach(() => {
  vi.useFakeTimers()
  invite = 'https://api.test/i/school__first'
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(companiesApi.getCompanyInvite)
    .mockReset()
    .mockImplementation(async () => invite)
  vi.mocked(companiesApi.changeCompanyInvite)
    .mockReset()
    .mockImplementation(async () => (invite = 'https://api.test/i/school__second'))
  picture.draw.mockReset().mockResolvedValue(new Blob(['png']))
  picture.save.mockReset()
})

afterEach(() => {
  app?.unmount()
  document.body.innerHTML = ''
  app = null
  host = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const INVITE = 'console.companies.invite'
const inviteCard = () => host?.querySelector('[data-testid="company-invite"]') ?? null
const inviteLink = () => text(section('company-invite-link'))
const inviteCode = () =>
  section('company-invite-qr')?.querySelector('path')?.getAttribute('d') ?? null
/** Press "change the link" and confirm. */
async function changeLink(presses = 1): Promise<void> {
  button(inviteCard(), `${INVITE}.change`).click()
  await flush()
  const confirm = button(dialog(), `${INVITE}.change`)
  for (let n = 0; n < presses; n++) confirm.click()
  await flush()
}

// The card's words are the brands' alone (locales/brand-keys.json): a test
// without a texts package reads the keys.
describe('CompanyInviteCard', () => {
  const write = vi.fn<(text: string) => Promise<void>>()
  beforeEach(() => {
    write.mockReset().mockResolvedValue()
    vi.stubGlobal('navigator', { clipboard: { writeText: write } })
  })

  it('writes the link, and copies exactly it', async () => {
    await mount()
    expect(companiesApi.getCompanyInvite).toHaveBeenCalledWith('c1')
    expect(inviteLink()).toBe(invite)
    expect(section('company-invite-frozen')).toBeNull()

    button(inviteCard(), `${INVITE}.copy`).click()
    await flush()

    expect(write.mock.calls).toEqual([[invite]])
    expect(toastSuccess).toHaveBeenCalledWith('Ссылка скопирована')
  })

  it('tells a clipboard that refused', async () => {
    write.mockRejectedValue(new Error('denied'))
    await mount()

    button(inviteCard(), `${INVITE}.copy`).click()
    await flush()

    expect(toastError).toHaveBeenCalledWith(`${INVITE}.copyFailed`)
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('says that the link of a frozen company lets nobody in', async () => {
    await mount({ frozen: true })

    expect(section('company-invite-frozen')).not.toBeNull()
  })

  it('downloads the code on the screen as a picture named after the company', async () => {
    await mount()

    button(inviteCard(), `${INVITE}.download`).click()
    await flush()

    const [path, side, pixels] = picture.draw.mock.calls[0] ?? []
    expect(path).toBe(inviteCode())
    expect(section('company-invite-qr')?.getAttribute('viewBox')).toBe(`0 0 ${side} ${side}`)
    expect(pixels).toBe(1024)
    expect(picture.save.mock.calls).toEqual([[expect.any(Blob), 'QR Company one.png']])
  })

  it('draws one picture for two presses, and tells a failed one', async () => {
    let fail = (): void => {}
    picture.draw.mockImplementation(
      () => new Promise((_resolve, reject) => (fail = () => reject(new Error('no canvas')))),
    )
    await mount()
    const download = button(inviteCard(), `${INVITE}.download`)

    download.click()
    download.click()
    await flush()
    fail()
    await flush()

    expect(picture.draw).toHaveBeenCalledTimes(1)
    expect(picture.save).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith(`${INVITE}.downloadFailed`)
  })

  it('writes a link too long for a code without the code', async () => {
    invite = `https://api.test/i/${'a'.repeat(3000)}`
    await mount()

    expect(inviteLink()).toBe(invite)
    expect(inviteCode()).toBeNull()
    expect(text(inviteCard())).not.toContain(`${INVITE}.download`)
  })

  it('changes the link after a confirmation, and nothing after a cancel', async () => {
    await mount()
    const before = inviteCode()

    button(inviteCard(), `${INVITE}.change`).click()
    await flush()
    expect(text(dialog())).toContain(`${INVITE}.changeConfirm`)
    button(dialog(), 'Отмена').click()
    await vi.advanceTimersByTimeAsync(500)
    await flush()
    expect(dialog()).toBeNull()
    expect(companiesApi.changeCompanyInvite).not.toHaveBeenCalled()

    await changeLink()
    await vi.advanceTimersByTimeAsync(500)
    await flush()

    expect(vi.mocked(companiesApi.changeCompanyInvite).mock.calls).toEqual([['c1']])
    expect(toastSuccess).toHaveBeenCalledWith(`${INVITE}.changed`)
    expect(dialog()).toBeNull()
    expect(inviteLink()).toBe('https://api.test/i/school__second')
    expect(inviteCode()).not.toBe(before)
  })

  it('shows the new link even when it cannot be read again', async () => {
    await mount()
    vi.mocked(companiesApi.getCompanyInvite).mockImplementation(async () => {
      throw new Error('down')
    })

    await changeLink()

    expect(inviteLink()).toBe('https://api.test/i/school__second')
  })

  it('shows the link that lives when another admin changed it at the same moment', async () => {
    vi.mocked(companiesApi.changeCompanyInvite).mockImplementation(async () => {
      invite = 'https://api.test/i/school__theirs'
      return 'https://api.test/i/school__mine'
    })
    await mount()

    await changeLink()

    expect(inviteLink()).toBe('https://api.test/i/school__theirs')
  })

  it('sends one change for two presses', async () => {
    let answer = (): void => {}
    vi.mocked(companiesApi.changeCompanyInvite).mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve(invite))),
    )
    await mount()

    await changeLink(2)
    answer()
    await flush()

    expect(companiesApi.changeCompanyInvite).toHaveBeenCalledTimes(1)
  })

  it('tells a change whose answer was lost as the change it was', async () => {
    vi.mocked(companiesApi.changeCompanyInvite).mockImplementation(async () => {
      invite = 'https://api.test/i/school__second'
      throw new Error('timeout')
    })
    await mount()

    await changeLink()

    expect(inviteLink()).toBe('https://api.test/i/school__second')
    expect(toastSuccess.mock.calls).toEqual([[`${INVITE}.changed`]])
    expect(toastError).not.toHaveBeenCalled()
  })

  it('tells a change that did not happen, and keeps the link', async () => {
    vi.mocked(companiesApi.changeCompanyInvite).mockImplementation(async () => {
      throw new Error('down')
    })
    await mount()

    await changeLink()

    expect(companiesApi.getCompanyInvite).toHaveBeenCalledTimes(2)
    expect(inviteLink()).toBe('https://api.test/i/school__first')
    expect(toastError.mock.calls).toEqual([[`${INVITE}.changeFailed`]])
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('keeps the link when a background refetch fails, and tells it once', async () => {
    await mount()
    vi.mocked(companiesApi.getCompanyInvite).mockImplementation(async () => {
      throw new Error('down')
    })

    await refetch()
    await refetch()

    expect(inviteLink()).toBe(invite)
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('a failed link is told on the card with a retry', async () => {
    vi.mocked(companiesApi.getCompanyInvite).mockRejectedValueOnce(
      new ApiResponseError(503, 'no bot', 'bot_url_not_configured'),
    )
    await mount()
    expect(text(inviteCard())).toContain('Ссылки для приглашений временно недоступны')
    expect(toastError).not.toHaveBeenCalled()

    button(inviteCard(), 'Повторить').click()
    await flush()

    expect(inviteLink()).toBe(invite)
  })
})
