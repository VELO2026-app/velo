// =============================================================================
// FE-408 -- the pre-push hook hands its commands no git repository variables
// (Vitest, the `scripts` project of vitest.config.ts).
// =============================================================================
// In a linked worktree git exports GIT_DIR to a hook. `vitest --changed`, run
// from a member directory with it, takes every file for changed, so the push
// runs the whole suite. The hook stays green then: nothing else would notice.
// =============================================================================
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HOOK = fileURLToPath(new URL('../../.husky/pre-push', import.meta.url))
const ROOT = fileURLToPath(new URL('../../..', import.meta.url))

test('the hook drops the git variables before its commands run', () => {
  const bin = mkdtempSync(join(tmpdir(), 'velo-pre-push-'))
  try {
    // In place of the real pnpm: it only says what it was given.
    const pnpm = join(bin, 'pnpm')
    writeFileSync(pnpm, '#!/bin/sh\necho "dir=${GIT_DIR-none} tree=${GIT_WORK_TREE-none} $1"\n')
    chmodSync(pnpm, 0o755)

    // As husky runs it: `sh -e`, from the repository root.
    const out = execFileSync('sh', ['-e', HOOK], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        GIT_DIR: '/nowhere/.git',
        GIT_WORK_TREE: '/nowhere',
      },
    })

    // Both commands ran, neither with a variable left.
    assert.deepEqual(out.trim().split('\n'), ['dir=none tree=none -r', 'dir=none tree=none -r'])
  } finally {
    rmSync(bin, { recursive: true, force: true })
  }
})
