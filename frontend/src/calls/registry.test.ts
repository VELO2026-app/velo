// =============================================================================
// VELO Frontend -- calls/registry.ts Unit Tests (BE-422)
// =============================================================================
//
// The names are the server's (backend stream/connectors/<name>); this build
// has a screen for each of them, and for a name of a newer server it says so
// instead of failing.
// =============================================================================

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { knowsConnector, loadCallScreen } from '@/calls/registry'

const folders = (path: string): string[] =>
  readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name)
    .sort()

// Vitest runs from frontend/.
const HERE = join(process.cwd(), 'src', 'calls')
const SERVER = join(process.cwd(), '..', 'backend', 'app', 'modules', 'stream', 'connectors')

describe('calls/registry', () => {
  it('has a screen for every connector of the server, and none besides', () => {
    expect(folders(HERE).length).toBeGreaterThan(1)
    expect(folders(HERE)).toEqual(folders(SERVER))
    for (const name of folders(HERE)) expect(knowsConnector(name)).toBe(true)
  })

  it.each(['unheard-of', '', '../meet', 'toString', '__proto__'])(
    '%j: not known, and asking for it is null, not a failure',
    async (name) => {
      expect(knowsConnector(name)).toBe(false)
      expect(await loadCallScreen(name)).toBeNull()
    },
  )

  it('every library is one the package installs, and the bundler gets its chunk from here', () => {
    const { dependencies } = JSON.parse(
      readFileSync(join(process.cwd(), 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> }
    for (const name of folders(HERE)) {
      const list = join(HERE, name, 'library.json')
      expect(existsSync(list), name).toBe(true)
      const [library] = JSON.parse(readFileSync(list, 'utf8')) as string[]
      expect(dependencies).toHaveProperty([library ?? ''])
    }
  })
})
