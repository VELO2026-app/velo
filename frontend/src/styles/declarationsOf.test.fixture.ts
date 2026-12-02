// =============================================================================
// VELO Frontend -- read one rule of a stylesheet, for the CSS contract tests
// =============================================================================
// happy-dom does not compute SFC styles, so a test that pins a design rule reads
// the stylesheet (or the <style> of a component) as text and compares the
// declarations of one rule. Test-only: imported by *.test.ts, never by the app.
// =============================================================================

/** The declarations of one rule `selector { ... }` of a stylesheet, as a map.
 *  @internal */
export function declarationsOf(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  if (!match) throw new Error(`${selector} is not a rule of the stylesheet`)
  // Comments go first: one may hold a colon or a semicolon of its own.
  const body = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Record<string, string> = {}
  for (const line of body.split(';')) {
    const at = line.indexOf(':')
    if (at < 0) continue
    const name = line.slice(0, at).trim()
    if (name) out[name] = line.slice(at + 1).trim()
  }
  return out
}
