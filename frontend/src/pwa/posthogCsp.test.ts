// =============================================================================
// VELO Frontend -- nginx/46-posthog.sh (FE-491)
// =============================================================================
//
// With the option posthog on, the app talks to the instance's PostHog address,
// so the CSP header of nginx.conf lists it in connect-src. The address is an
// instance value (POSTHOG_HOST) that the entrypoint script writes into a
// conf.d map at container start. A value from the environment goes into a
// response header, so the script lets one https origin through (and, for
// PostHog's cloud, the assets host of its region) and nothing else. With the
// option off it reads nothing: the variables of a switched-off option carry
// the machine's literal (protocol 5.2.3). Each guard is held by a case that
// goes red when the guard goes (docs/testing.md, 5).
//
// The script's seam is POSTHOG_CONF, as PAY_FRAME_CONF is 45-pay-frame.sh's.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** What the conf holds before the script runs, and still holds when it writes nothing. */
const UNTOUCHED = '# untouched\n'

interface Run {
  /** The conf after the script ran. */
  conf: string
  /** What the script printed. */
  out: string
}

/** Run the script with the flag and the address (undefined: the variable is not set). */
function run(flag: string | undefined, address: string | undefined): Run {
  const dir = mkdtempSync(join(tmpdir(), 'posthog-csp-'))
  const conf = join(dir, 'posthog.conf')
  writeFileSync(conf, UNTOUCHED)
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', POSTHOG_CONF: conf }
  if (flag !== undefined) env['OPTION_POSTHOG'] = flag
  if (address !== undefined) env['POSTHOG_HOST'] = address
  const out = execFileSync('sh', ['nginx/46-posthog.sh'], { env, encoding: 'utf8' })
  return { conf: readFileSync(conf, 'utf8'), out }
}

describe('nginx/46-posthog.sh', () => {
  describe('the option off: nothing is read, connect-src stays as it was', () => {
    it.each([
      ['unset', undefined],
      ['false', 'false'],
      ['the literal', 'primer-switched-off'],
      ['a typo', 'True'],
    ])('flag %s -> the conf is not touched and nothing is printed', (_name, flag) => {
      const { conf, out } = run(flag, 'https://ph.example.test')

      expect(conf).toBe(UNTOUCHED)
      expect(out).toBe('')
    })
  })

  describe('the option on: the address becomes the source of connect-src', () => {
    it.each([
      ['https://ph.example.test', 'https://ph.example.test'],
      ['https://ph.example.test/', 'https://ph.example.test'],
      ['https://ph.example.test:8443/ingest', 'https://ph.example.test:8443'],
      // PostHog's cloud reads the project's configuration from its region's assets host.
      ['https://eu.i.posthog.com', 'https://eu.i.posthog.com https://eu-assets.i.posthog.com'],
      ['https://us.i.posthog.com/', 'https://us.i.posthog.com https://us-assets.i.posthog.com'],
    ])('%s -> %s', (address, sources) => {
      const { conf, out } = run('true', address)

      expect(conf).toContain('map $uri $velo_posthog_src {')
      expect(conf).toContain(`default "${sources}";`)
      expect(out).toContain(sources)
    })
  })

  describe('anything else is refused with a warning, and nginx still starts', () => {
    it.each([
      ['no value', ''],
      ['no scheme', 'ph.example.test'],
      ['plain http', 'http://ph.example.test'],
      ['a directive separator', 'https://a;b'],
      ['a header injection', 'https://x.com; script-src *'],
      ['a quote', 'https://a"b'],
      ['a wildcard', 'https://*.x'],
      ['a space', 'https://a b'],
      ['a variable', 'https://a$b'],
      ['a query', 'https://a.example?x'],
      ['a newline', 'https://a\nb'],
      ['a leading dot', 'https://.x'],
      ['a leading hyphen', 'https://-x'],
      ['an empty label', 'https://a..b'],
      ['no host', 'https:///x'],
    ])('%s (%j) -> the conf is not touched', (_name, address) => {
      const { conf, out } = run('true', address)

      expect(conf).toBe(UNTOUCHED)
      expect(out).toContain('connect-src is left as it was')
    })
  })

  it('ships with an empty source, so a container without PostHog keeps connect-src as it was', () => {
    const shipped = readFileSync('nginx/00-posthog.conf', 'utf8')

    expect(shipped).toContain('map $uri $velo_posthog_src {')
    expect(shipped).toMatch(/default\s+"";/)
  })

  it('nginx.conf puts the source into connect-src, and nowhere else', () => {
    const nginx = readFileSync('nginx.conf', 'utf8')
    const csp = /Content-Security-Policy-Report-Only "([^"]*)"/.exec(nginx)?.[1] ?? ''
    const users = csp.split(';').filter((directive) => directive.includes('$velo_posthog_src'))

    expect(users.map((directive) => directive.trim().split(' ')[0])).toEqual(['connect-src'])
  })
})
