// =============================================================================
// VELO Frontend -- nginx/46-connect-src.sh (FE-491, BE-308)
// =============================================================================
//
// The instance's sources of connect-src, one per option that talks to a host
// of its own, written by the entrypoint script into a conf.d map at container
// start:
//   - posthog: the app talks to the instance's PostHog address (POSTHOG_HOST);
//     the script lets one https origin through (and, for PostHog's cloud, the
//     assets host of its region) and nothing else;
//   - meet (BE-308): the meet call of a session talks to meet's calls
//     domain (MEET_CALLS_DOMAIN), a bare lowercase host -> https://<host>.
// A value from the environment goes into a response header, so anything else
// is left out with a warning. With an option off its variables are not read:
// the variables of a switched-off option carry the machine's literal
// (protocol 5.2.3). Each guard is held by a case that goes red when the guard
// goes (docs/testing.md, 5). It was nginx/46-posthog.sh, PostHog's alone; its
// cases are here unchanged, with meet's beside them.
//
// The script's seam is CONNECT_SRC_CONF, as PAY_FRAME_CONF is 45-pay-frame.sh's.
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

/** The variables of the run; undefined: the variable is not set. */
interface Env {
  posthog?: string | undefined
  address?: string | undefined
  meet?: string | undefined
  domain?: string | undefined
}

/** Run the script with the environment `vars`. */
function runWith(vars: Env): Run {
  const dir = mkdtempSync(join(tmpdir(), 'connect-src-csp-'))
  const conf = join(dir, 'connect-src.conf')
  writeFileSync(conf, UNTOUCHED)
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', CONNECT_SRC_CONF: conf }
  if (vars.posthog !== undefined) env['OPTION_POSTHOG'] = vars.posthog
  if (vars.address !== undefined) env['POSTHOG_HOST'] = vars.address
  if (vars.meet !== undefined) env['OPTION_MEET'] = vars.meet
  if (vars.domain !== undefined) env['MEET_CALLS_DOMAIN'] = vars.domain
  const out = execFileSync('sh', ['nginx/46-connect-src.sh'], { env, encoding: 'utf8' })
  return { conf: readFileSync(conf, 'utf8'), out }
}

/** PostHog's flag and address alone, meet's variables not set (the cases of FE-491). */
function run(flag: string | undefined, address: string | undefined): Run {
  return runWith({ posthog: flag, address })
}

describe('nginx/46-connect-src.sh', () => {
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

      expect(conf).toContain('map $uri $velo_connect_src {')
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

  describe('meet (BE-308): the calls domain becomes https://<domain>', () => {
    it.each([
      ['unset', undefined],
      ['false', 'false'],
      ['the literal', 'primer-switched-off'],
      ['a typo', 'True'],
    ])('meet flag %s -> its domain is not read', (_name, flag) => {
      const { conf, out } = runWith({ meet: flag, domain: 'meet.example.test' })

      expect(conf).toBe(UNTOUCHED)
      expect(out).toBe('')
    })

    it('the option on, a bare lowercase host -> its https origin', () => {
      const { conf, out } = runWith({ meet: 'true', domain: 'meet.example.test' })

      expect(conf).toContain('map $uri $velo_connect_src {')
      expect(conf).toContain('default "https://meet.example.test";')
      expect(out).toContain('https://meet.example.test')
    })

    it.each([
      ['no value', ''],
      ['a scheme', 'https://meet.example.test'],
      ['a port', 'meet.example.test:443'],
      ['a path', 'meet.example.test/x'],
      ['uppercase', 'Meet.example.test'],
      ['a header injection', 'x.com; script-src *'],
      ['a quote', 'a"b'],
      ['a wildcard', '*.example.test'],
      ['a space', 'a b'],
      ['a variable', 'a$b'],
      ['a newline', 'a\nb'],
      ['a leading dot', '.x'],
      ['a leading hyphen', '-x'],
      ['an empty label', 'a..b'],
      ['a trailing dot', 'x.'],
    ])('%s (%j) -> left out, the conf is not touched', (_name, domain) => {
      const { conf, out } = runWith({ meet: 'true', domain })

      expect(conf).toBe(UNTOUCHED)
      expect(out).toContain('meet is left out of connect-src')
      expect(out).toContain('connect-src is left as it was')
    })

    it('both options on -> both sources, PostHog first', () => {
      const { conf } = runWith({
        posthog: 'true',
        address: 'https://eu.i.posthog.com',
        meet: 'true',
        domain: 'meet.example.test',
      })

      expect(conf).toContain(
        'default "https://eu.i.posthog.com https://eu-assets.i.posthog.com https://meet.example.test";',
      )
    })

    it('a bad PostHog address does not take meet out, nor the other way round', () => {
      const meetOnly = runWith({
        posthog: 'true',
        address: 'http://x',
        meet: 'true',
        domain: 'meet.example.test',
      })
      const posthogOnly = runWith({
        posthog: 'true',
        address: 'https://ph.example.test',
        meet: 'true',
        domain: 'MEET.example.test',
      })

      expect(meetOnly.conf).toContain('default "https://meet.example.test";')
      expect(meetOnly.out).toContain('PostHog is left out of connect-src')
      expect(posthogOnly.conf).toContain('default "https://ph.example.test";')
      expect(posthogOnly.out).toContain('meet is left out of connect-src')
    })
  })

  it('ships with an empty source, so a container without either keeps connect-src as it was', () => {
    const shipped = readFileSync('nginx/00-connect-src.conf', 'utf8')

    expect(shipped).toContain('map $uri $velo_connect_src {')
    expect(shipped).toMatch(/default\s+"";/)
  })

  it('nginx.conf puts the source into connect-src, and nowhere else', () => {
    const nginx = readFileSync('nginx.conf', 'utf8')
    const csp = /Content-Security-Policy-Report-Only "([^"]*)"/.exec(nginx)?.[1] ?? ''
    const users = csp.split(';').filter((directive) => directive.includes('$velo_connect_src'))

    expect(users.map((directive) => directive.trim().split(' ')[0])).toEqual(['connect-src'])
  })
})
