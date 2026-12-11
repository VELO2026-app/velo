// =============================================================================
// FE-408 -- what the pre-push hook runs
// (Vitest, the `scripts` project of vitest.config.ts).
// =============================================================================
// The hook runs only the affected tests, so its mistakes are silent: it stays
// green and nothing else notices. Held here: the two commands and their base,
// the git variables of a linked worktree, and the pushes where only the whole
// suite is honest.
//
// The hook runs in a throwaway repository, with a pnpm that only reports what
// it was given. No git call here can reach the working repository (gitEnv).
// =============================================================================
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitEnv } from './brand-git.mjs'

const HOOK = fileURLToPath(new URL('../../.husky/pre-push', import.meta.url))
const BASE = 'refs/remotes/origin/deploy-machine'
/** What git writes for the local side of a deleted branch. */
const DELETED = '0'.repeat(40)
const AFFECTED = '-r exec vitest run --changed origin/deploy-machine --passWithNoTests'
const EVERYTHING = '-r exec vitest run'

let tmp
let repo
let bin

/** The environment of the throwaway repository: neither the caller's
 *  repository nor the user's git setup reaches it. */
const fixtureEnv = () => ({
  ...gitEnv(),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
})

const git = (...args) =>
  execFileSync('git', args, { cwd: repo, env: fixtureEnv(), encoding: 'utf8' }).trim()

/** Runs the hook as husky does (`sh -e`) for a push of these commits, one ref
 *  each, and returns what pnpm was asked to do. */
function push(...shas) {
  const out = execFileSync('sh', ['-e', HOOK], {
    cwd: repo,
    encoding: 'utf8',
    input: shas.map((sha, i) => `refs/heads/b${i} ${sha} refs/heads/b${i} ${DELETED}\n`).join(''),
    env: {
      ...fixtureEnv(),
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      // As git does in a linked worktree: variables the commands must not get.
      GIT_DIR: '/nowhere/.git',
      GIT_WORK_TREE: '/nowhere',
    },
  })
  return out.trim().split('\n')
}

/** The report of a hook that type-checked and then ran `tests`. */
const ran = (tests) => ['-r typecheck', tests].map((args) => `dir=none tree=none ${args}`)

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'velo-pre-push-'))
  repo = join(tmp, 'repo')
  bin = join(tmp, 'bin')
  mkdirSync(repo)
  mkdirSync(bin)
  const pnpm = join(bin, 'pnpm')
  writeFileSync(pnpm, '#!/bin/sh\necho "dir=${GIT_DIR-none} tree=${GIT_WORK_TREE-none} $*"\n')
  chmodSync(pnpm, 0o755)
  // A branch with one commit of its own on top of the base.
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'base')
  git('update-ref', BASE, 'HEAD')
  git('commit', '-q', '--allow-empty', '-m', 'work')
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

describe('the pre-push hook', () => {
  it('runs the tests the diff against origin/deploy-machine touches', () => {
    expect(push(git('rev-parse', 'HEAD'))).toEqual(ran(AFFECTED))
  })

  it('takes a deleted branch for nothing pushed', () => {
    expect(push(DELETED, git('rev-parse', 'HEAD'))).toEqual(ran(AFFECTED))
  })

  // vitest drops git's error here, finds no changed file and passes.
  it.each([
    ['there is no base ref', () => git('update-ref', '-d', BASE)],
    [
      'the base shares no history',
      () => {
        const emptyTree = git('hash-object', '-t', 'tree', '/dev/null')
        git('update-ref', BASE, git('commit-tree', emptyTree, '-m', 'unrelated'))
      },
    ],
  ])('runs the whole suite when %s', (_why, breakBase) => {
    breakBase()

    expect(push(git('rev-parse', 'HEAD'))).toEqual(ran(EVERYTHING))
  })

  // `git push origin other`, `--all`: `--changed` would look at HEAD alone.
  it('runs the whole suite when a pushed commit is not HEAD', () => {
    const shas = [git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD~1')]

    expect(push(...shas)).toEqual(ran(EVERYTHING))
  })
})
