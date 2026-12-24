// =============================================================================
// VELO Frontend -- nginx/45-pay-frame.sh (FE-379)
// =============================================================================
//
// The payment page of velpay is shown in an iframe, so the CSP header of
// nginx.conf lists its origin in frame-src. The origin is an instance value
// (DOMAIN_PAY) that the entrypoint script writes into a conf.d map at container
// start. That is a security boundary: a value from the environment goes into a
// response header, so the script must let ONE bare host through and nothing
// else (no `;` that opens another directive, no `"` that closes the quoted
// value, no wildcard that widens the policy). Every guard is held here by a
// case that goes red when the guard goes (docs/testing.md, 5); the shipped
// default (frame-src as it was) and the way a bad value fails (a warning, the
// start of nginx goes on) are pinned too.
//
// The script's seam is PAY_FRAME_CONF (where the conf is written); the case
// copies the pattern of manifest.test.ts, which runs 40-manifest-locale.sh.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** What the conf holds before the script runs, and still holds when it refuses a value. */
const UNTOUCHED = '# untouched\n'

interface Run {
  /** The conf after the script ran. */
  conf: string
  /** What the script printed. */
  out: string
}

/** Run the script with `domain` as DOMAIN_PAY (undefined: the variable is not set at all). */
function run(domain: string | undefined): Run {
  const dir = mkdtempSync(join(tmpdir(), 'pay-frame-'))
  const conf = join(dir, 'pay-frame.conf')
  writeFileSync(conf, UNTOUCHED)
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', PAY_FRAME_CONF: conf }
  if (domain !== undefined) env['DOMAIN_PAY'] = domain
  const out = execFileSync('sh', ['nginx/45-pay-frame.sh'], { env, encoding: 'utf8' })
  return { conf: readFileSync(conf, 'utf8'), out }
}

describe('nginx/45-pay-frame.sh', () => {
  describe('no value: frame-src stays as it was', () => {
    it.each([
      ['unset', undefined],
      ['empty', ''],
    ])('%s -> the conf is not touched and nothing is printed', (_name, value) => {
      const { conf, out } = run(value)

      expect(conf).toBe(UNTOUCHED)
      expect(out).toBe('')
    })
  })

  describe('a bare host becomes the one source of the header', () => {
    it.each([
      ['pay.example.com', 'https://pay.example.com'],
      ['pay.x:8443', 'https://pay.x:8443'],
      ['pay-1.dev.example.com', 'https://pay-1.dev.example.com'],
      ['localhost', 'https://localhost'],
    ])('%s -> frame-src %s', (host, source) => {
      const { conf, out } = run(host)

      expect(conf).toContain('map $uri $velo_pay_frame_src {')
      expect(conf).toContain(`default "${source}";`)
      expect(out).toContain(source)
      expect(out).not.toContain('not a bare host')
    })
  })

  describe('anything else is refused with a warning, and nginx still starts', () => {
    it.each([
      ['a directive separator', 'a;b'],
      ['a header injection', 'x.com; script-src *'],
      ['a quote', 'a"b'],
      ['a wildcard', '*.x'],
      ['a space', 'a b'],
      ['a variable', 'a$b'],
      ['a scheme', 'https://pay.example.com'],
      ['a path', 'pay.example.com/x'],
      ['a newline', 'a\nb'],
      ['a leading dot', '.x'],
      ['a leading hyphen', '-x'],
      ['an empty label', 'a..b'],
    ])('%s (%j) -> the conf is not touched', (_name, value) => {
      const { conf, out } = run(value)

      expect(conf).toBe(UNTOUCHED)
      expect(out).toContain('not a bare host')
      expect(out).not.toContain('https://')
    })
  })

  it('ships with an empty source, so a container without DOMAIN_PAY keeps the frame-src of the calls only', () => {
    const shipped = readFileSync('nginx/00-pay-frame.conf', 'utf8')

    expect(shipped).toContain('map $uri $velo_pay_frame_src {')
    expect(shipped).toMatch(/default\s+"";/)
  })
})
