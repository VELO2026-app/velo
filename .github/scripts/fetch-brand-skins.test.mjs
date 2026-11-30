#!/usr/bin/env node
// FE-234: the brand pins are well-formed (run by the scope job of ci.yml).
// The clone machinery (the hook-proof environment, the token, the failure
// format) is FE-239's shared frontend/scripts/lib/brand-git.mjs; its test
// (brand-git.test.mjs) runs with the frontend suite.
// Locally: node --test .github/scripts/fetch-brand-skins.test.mjs
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planBrands } from './fetch-brand-skins.mjs'

const config = JSON.parse(readFileSync(new URL('../brand-skins.json', import.meta.url), 'utf8'))

test('the committed pins plan one package dir per brand', () => {
  const plan = planBrands(config, '/out')
  assert.deepEqual(
    plan.map((b) => b.skinDir),
    ['/out/velo-brand/skin', '/out/goodo-brand/skin'],
  )
})

test('the committed pins name the texts package of each brand (FE-280)', () => {
  const plan = planBrands(config, '/out')
  assert.deepEqual(
    plan.map((b) => b.textsDir),
    ['/out/velo-brand/texts', '/out/goodo-brand/texts'],
  )
})

test('a pin without texts stays valid: the Visual job reads the base pins', () => {
  const old = {
    brands: {
      x: { repo: 'a/b', tag: 'v1.0.0', sha: 'f'.repeat(40), dir: 'skin' },
    },
  }
  const [b] = planBrands(old, '/out')
  assert.equal(b.skinDir, '/out/x/skin')
  assert.equal(b.textsDir, null)
})

test('a malformed texts dir throws instead of being skipped', () => {
  const pin = { repo: 'a/b', tag: 'v1.0.0', sha: 'f'.repeat(40), dir: 'skin' }
  for (const texts of ['a b', '', null, 'x/y']) {
    assert.throws(
      () => planBrands({ brands: { x: { ...pin, texts } } }, '/out'),
      /bad texts dir/,
      `texts ${JSON.stringify(texts)}`,
    )
  }
})

test('a malformed pin throws instead of dropping a brand', () => {
  const bad = {
    brands: {
      x: { repo: 'a/b', tag: 'main', sha: 'f'.repeat(40), dir: 'skin' },
    },
  }
  assert.throws(() => planBrands(bad, '/out'), /bad tag/)
  assert.throws(() => planBrands({ brands: {} }, '/out'), /no brands/)
})
