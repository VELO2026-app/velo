// =============================================================================
// VELO Frontend -- api/diary.ts Unit Tests (FE-255)
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { createExternalActivity } from '@/api/diary'
import type { CreateExternalActivityRequest } from '@/api/types'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { post: vi.fn() } }
})

beforeEach(() => {
  vi.mocked(api.post).mockReset().mockResolvedValue({})
})

describe('createExternalActivity', () => {
  it('posts the activity under the key of the attempt', async () => {
    const body: CreateExternalActivityRequest = {
      occurred_at: '2026-09-07T15:30:00.000+03:00',
      activity_type: 'meditation',
      custom_activity_name: null,
      mood: 6,
      thoughts: null,
    }

    await createExternalActivity(body, 'key-1')

    expect(api.post).toHaveBeenCalledWith('/api/v1/diary/external-activities', body, {
      'Idempotency-Key': 'key-1',
    })
  })
})
