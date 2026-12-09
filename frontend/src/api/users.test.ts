// =============================================================================
// VELO Frontend -- users API: the end of a Telegram link waits for comms (BE-284)
// =============================================================================
//
// POST /api/v1/users/me/telegram/complete makes the backend ask comms, which
// asks Telegram twice; the backend waits 30 s for it. The call therefore
// rides api.request with its own timeout -- the default 15 s would give up
// first. The client itself is mocked: what is pinned is what this wrapper
// asks of it.
// =============================================================================

import { describe, expect, it, vi } from 'vitest'
import { api } from './client'
import { completeAccountTelegramLink, TELEGRAM_COMPLETE_TIMEOUT_MS } from './users'

vi.mock('./client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./client')>()
  return { ...actual, api: { request: vi.fn(), post: vi.fn() } }
})

describe('completeAccountTelegramLink', () => {
  it('posts the return with the Telegram sign-in timeout, longer than the default', async () => {
    vi.mocked(api.request).mockResolvedValue({ id: 'u1' })
    const body = { code: 'C1', state: 'S1', mark: 'M1' }

    await completeAccountTelegramLink(body)

    expect(api.request).toHaveBeenCalledWith('POST', '/api/v1/users/me/telegram/complete', {
      body,
      timeoutMs: TELEGRAM_COMPLETE_TIMEOUT_MS,
    })
    expect(TELEGRAM_COMPLETE_TIMEOUT_MS).toBe(40_000)
    expect(api.post).not.toHaveBeenCalled()
  })
})
