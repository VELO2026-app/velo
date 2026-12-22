/**
 * BE-407 (owner, 22.12): a new text goes to the brands only -- none of the
 * words of a session moved to Zoom is in velo's frontend, its catalogs
 * included. They are the brands' (velo-brand v0.7.4, goodo-brand v0.11.20,
 * texts/comms); the backend's half of this check is
 * backend/tests/test_be407_two_platform_attendance.py over the package `app`.
 * The ru and uk words: the English of the brands' sheets is also the language
 * of velo's comments, read by developers, not by a person on a screen.
 * Pair: frontend/src is there and holds its sources, so an empty search
 * cannot pass for a clean one.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

// Vitest runs from frontend/; import.meta.url is not a file:// URL here.
const SRC = join(process.cwd(), 'src')
// This file names the words to look for: it is the one file left out.
const SELF = join('locales', 'moveToZoomWords.test.ts')

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.(ts|vue|json)$/.test(path) && path !== SELF)
  .map((path) => ({ path, code: readFileSync(join(SRC, path), 'utf8') }))

const WORDS = [
  'Zoom занят другой',
  'Zoom зайнятий',
  'продолжится в Zoom',
  'продовжиться в Zoom',
  'перенесли в Zoom',
]

describe('BE-407: the words of the move to Zoom are not in velo frontend', () => {
  it.each(WORDS)('"%s" is in no source of frontend/src', (words) => {
    expect(files.filter(({ code }) => code.includes(words)).map(({ path }) => path)).toEqual([])
  })

  it('frontend/src is there and holds its sources', () => {
    expect(files.some(({ path }) => path === 'main.ts')).toBe(true)
    expect(files.some(({ path }) => path === join('locales', 'ru', 'admin.json'))).toBe(true)
    expect(files.filter(({ path }) => path.endsWith('.vue')).length).toBeGreaterThan(100)
    expect(files.length).toBeGreaterThan(500)
  })
})
