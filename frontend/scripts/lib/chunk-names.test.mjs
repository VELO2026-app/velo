// =============================================================================
// FE-434 -- unit tests for the chunk-name normalizer of the gzip measure
// (Vitest, the `scripts` project of vitest.config.ts).
// =============================================================================
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { HASH_CONSTANT, createNameNormalizer, hashedNameTokens } from './chunk-names.mjs'

const text = (buf) => buf.toString('latin1')

test('the constant has the length of a hash, so raw bytes do not move', () => {
  assert.equal(HASH_CONSTANT.length, 8)
})

test('hashedNameTokens takes the hash and the extension of each hashed file name', () => {
  const tokens = hashedNameTokens([
    'assets/AiSummaryView-CPTizFDr.css',
    'assets/AiSummaryView-BBhwh3Ip.js',
    'assets/zoom-sdk-Bbz5QeCc.js',
    'assets/Inter-Ab12Cd34.woff2',
  ])
  assert.deepEqual(
    new Set(tokens),
    new Set(['-CPTizFDr.css', '-BBhwh3Ip.js', '-Bbz5QeCc.js', '-Ab12Cd34.woff2']),
  )
})

test('a hash may hold - and _ itself: the split is anchored at the end of the name', () => {
  assert.deepEqual(hashedNameTokens(['assets/Banner-VaEGG-8k.js']), ['-VaEGG-8k.js'])
  assert.deepEqual(hashedNameTokens(['assets/AnalyticsView-BHP_5Tna.css']), ['-BHP_5Tna.css'])
  // A hash that starts with a hyphen: `Lazy1--abc1234.js`, the stem is `Lazy1`.
  assert.deepEqual(hashedNameTokens(['assets/Lazy1--abc1234.js']), ['--abc1234.js'])
})

test('files without a hash are not tokens', () => {
  assert.deepEqual(
    hashedNameTokens([
      'sw.js',
      'index.html',
      'assets/registerSW.js',
      'assets/x-abc.js',
      'skin/LICENSE',
    ]),
    [],
  )
})

test('the same hash on two stems is one token; tokens come longest first', () => {
  const tokens = hashedNameTokens([
    'assets/A-AbCdEfGh.js',
    'assets/B-AbCdEfGh.js',
    'assets/C-AbCdEfGh.json',
  ])
  assert.deepEqual(tokens, ['-AbCdEfGh.json', '-AbCdEfGh.js'])
})

test('normalizer rewrites every name of the build, in a dependency list and in an import', () => {
  const files = ['assets/Home-CPTizFDr.js', 'assets/Home-BBhwh3Ip.css', 'assets/Banner-VaEGG-8k.js']
  const normalize = createNameNormalizer(files)
  const src =
    'const m=["assets/Home-CPTizFDr.js","assets/Home-BBhwh3Ip.css"];import"./Banner-VaEGG-8k.js";'
  assert.equal(
    text(normalize(Buffer.from(src))),
    `const m=["assets/Home-${HASH_CONSTANT}.js","assets/Home-${HASH_CONSTANT}.css"];import"./Banner-${HASH_CONSTANT}.js";`,
  )
})

test('normalizer keeps the length, so raw bytes are the same', () => {
  const normalize = createNameNormalizer(['assets/Home-CPTizFDr.js'])
  const src = Buffer.from('a"./Home-CPTizFDr.js"b"./Home-CPTizFDr.js"c')
  assert.equal(normalize(src).length, src.length)
})

test('an extension longer than a prefix of another is not cut short', () => {
  const normalize = createNameNormalizer(['assets/a-AbCdEfGh.js', 'assets/a-AbCdEfGh.json'])
  assert.equal(
    text(normalize(Buffer.from('x"./a-AbCdEfGh.json"y"./a-AbCdEfGh.js"'))),
    `x"./a-${HASH_CONSTANT}.json"y"./a-${HASH_CONSTANT}.js"`,
  )
})

test('only names of files of this build are touched: a look-alike string stays', () => {
  const normalize = createNameNormalizer(['assets/Home-CPTizFDr.js'])
  const src = 'x"./Other-ZZZZZZZZ.js"y'
  assert.equal(text(normalize(Buffer.from(src))), src)
})

test('a hash in a place that is not a file name (no extension) stays', () => {
  const normalize = createNameNormalizer(['assets/Home-CPTizFDr.js'])
  const src = 'const id="CPTizFDr";'
  assert.equal(text(normalize(Buffer.from(src))), src)
})

test('bytes outside ASCII pass through unchanged', () => {
  const normalize = createNameNormalizer(['assets/Home-CPTizFDr.js'])
  const src = Buffer.concat([
    Buffer.from([0xd0, 0x9f, 0xff, 0x00, 0xc3, 0xa9]),
    Buffer.from('"./Home-CPTizFDr.js"'),
    Buffer.from([0xe2, 0x82, 0xac]),
  ])
  const out = normalize(src)
  assert.equal(out.length, src.length)
  assert.deepEqual([...out.subarray(0, 6)], [0xd0, 0x9f, 0xff, 0x00, 0xc3, 0xa9])
  assert.deepEqual([...out.subarray(out.length - 3)], [0xe2, 0x82, 0xac])
})

test('a build without hashed files is returned as it is', () => {
  const normalize = createNameNormalizer(['sw.js', 'index.html'])
  const src = Buffer.from('anything')
  assert.equal(normalize(src), src)
})

test('two builds of the same code under other hashes normalize to the same bytes and gzip', () => {
  const build = (hashes) => {
    const files = hashes.map((h, i) => `assets/Lazy${i}-${h}.js`)
    const deps = files.map((f) => `"${f}"`).join(',')
    return { files, source: Buffer.from(`const code=1;const __vite__mapDeps=[${deps}];`) }
  }
  const hashesA = Array.from({ length: 200 }, (_, i) => `a${String(i).padStart(3, '0')}Zq_-`)
  const hashesB = Array.from({ length: 200 }, (_, i) => `q${String(i * 3).padStart(3, '0')}Xk-_`)
  const a = build(hashesA)
  const b = build(hashesB)
  const na = createNameNormalizer(a.files)(a.source)
  const nb = createNameNormalizer(b.files)(b.source)
  assert.deepEqual(na, nb)
  assert.equal(gzipSync(na).length, gzipSync(nb).length)
  // The fixture is sensitive: as built, the two do not pack the same.
  assert.notEqual(gzipSync(a.source).length, gzipSync(b.source).length)
})
