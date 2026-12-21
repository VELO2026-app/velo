// =============================================================================
// VELO Frontend -- platform/analytics.ts: the PostHog gate (FE-491)
// =============================================================================
//
// Pinned here: without PostHog on the instance (the option off, or no key or
// no address) nothing of PostHog is loaded -- the chunk is never imported, so
// no script and no request; with it the chunk is loaded and started with the
// instance's target and the person source; a chunk that fails to load is
// taken (no reload of the page for analytics) and nothing throws. And the
// shape of the code that keeps PostHog out of the startup bundle: no static
// import of the chunk or of posthog-js outside it.
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { applyInstanceConfig } from './instance'
import { startAnalytics, type AnalyticsPersonSource } from './analytics'

const { takeChunkError } = vi.hoisted(() => ({ takeChunkError: vi.fn(() => true) }))
vi.mock('./chunk-reload', () => ({ takeChunkError }))

const KEY = 'phc_test_not_a_key'
const HOST = 'https://ph.example.test'
const nobody: AnalyticsPersonSource = () => null

/** A fake of the PostHog chunk: records the start. */
function fakeChunk() {
  const startPosthog = vi.fn()
  const load = vi.fn(async () => ({ startPosthog }) as unknown as typeof import('./posthog'))
  return { load, startPosthog }
}

afterEach(() => {
  applyInstanceConfig({})
  takeChunkError.mockClear()
})

describe('startAnalytics', () => {
  it.each([
    ['the option off', { posthogKey: KEY, posthogHost: HOST, options: { posthog: 'false' } }],
    ['no key', { posthogHost: HOST, options: { posthog: 'true' } }],
    ['no address', { posthogKey: KEY, options: { posthog: 'true' } }],
    ['no /config.json at all (local dev)', {}],
  ])('%s: the PostHog chunk is never loaded', async (_name, config) => {
    applyInstanceConfig(config)
    const { load, startPosthog } = fakeChunk()

    await startAnalytics(nobody, load)

    expect(load).not.toHaveBeenCalled()
    expect(startPosthog).not.toHaveBeenCalled()
  })

  it('PostHog on the instance: the chunk is loaded and started with its target and the person', async () => {
    applyInstanceConfig({ posthogKey: KEY, posthogHost: HOST, options: { posthog: 'true' } })
    const { load, startPosthog } = fakeChunk()
    const person: AnalyticsPersonSource = () => ({ id: 'u-1', role: 'user' })

    await startAnalytics(person, load)

    expect(load).toHaveBeenCalledTimes(1)
    expect(startPosthog).toHaveBeenCalledWith({ key: KEY, host: HOST }, person)
  })

  it('a chunk that fails to load is taken, so the page is not reloaded, and nothing throws', async () => {
    applyInstanceConfig({ posthogKey: KEY, posthogHost: HOST, options: { posthog: 'true' } })
    const lost = new Error('Failed to fetch dynamically imported module')

    await expect(startAnalytics(nobody, () => Promise.reject(lost))).resolves.toBeUndefined()

    expect(takeChunkError).toHaveBeenCalledWith(lost)
  })
})

describe('PostHog stays out of the startup bundle', () => {
  const SRC = resolve(__dirname, '..')

  /** Every source file under src/, tests aside. */
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) return sources(path)
      return /\.(ts|vue)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : []
    })
  }

  it('posthog-js is imported by platform/posthog.ts alone', () => {
    const importers = sources(SRC)
      .filter((path) => /from 'posthog-js|import 'posthog-js/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SRC, path))

    expect(importers).toEqual(['platform/posthog.ts'])
  })

  it('the gate reaches the chunk by a dynamic import only', () => {
    const gate = readFileSync(resolve(__dirname, 'analytics.ts'), 'utf8')

    expect(gate).not.toMatch(/^import [^'\n]*from '\.\/posthog'/m)
    expect(gate).toContain("import('./posthog')")
  })
})
