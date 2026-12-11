// api/serviceKinds.ts: the URL and the body each wrapper sends (FE-396, BE-318).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createServiceKind,
  getActiveServiceKinds,
  getAdminServiceKinds,
  setPracticeServiceKind,
  updateServiceKind,
} from '@/api/serviceKinds'
import { api } from '@/api/client'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }
})

beforeEach(() => {
  vi.mocked(api.get).mockReset().mockResolvedValue({})
  vi.mocked(api.post).mockReset().mockResolvedValue({})
  vi.mocked(api.patch).mockReset().mockResolvedValue({})
})

describe('api/serviceKinds.ts', () => {
  it('reads the active kinds for the form and the whole catalog for the admin', async () => {
    await getActiveServiceKinds()
    await getAdminServiceKinds()

    expect(api.get).toHaveBeenNthCalledWith(1, '/api/v1/service-kinds')
    expect(api.get).toHaveBeenNthCalledWith(2, '/api/v1/admin/service-kinds')
  })

  it('adds a kind with the body as given', async () => {
    const body = { value: 'webinar', label: 'Вебинар', display_order: 2 }
    await createServiceKind(body)

    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/service-kinds', body)
  })

  it('patches a kind by its id, only with the fields given', async () => {
    await updateServiceKind('k1', { is_active: false })

    expect(api.patch).toHaveBeenCalledWith('/api/v1/admin/service-kinds/k1', { is_active: false })
  })

  it('sets the kind of one practice: the key is always in the body, null included', async () => {
    await setPracticeServiceKind('p1', 'webinar')
    await setPracticeServiceKind('p1', null)

    expect(api.patch).toHaveBeenNthCalledWith(1, '/api/v1/admin/practices/p1/service-kind', {
      service_kind: 'webinar',
    })
    expect(api.patch).toHaveBeenNthCalledWith(2, '/api/v1/admin/practices/p1/service-kind', {
      service_kind: null,
    })
  })
})
