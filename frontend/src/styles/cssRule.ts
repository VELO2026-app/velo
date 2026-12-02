// =============================================================================
// VELO Frontend -- read one rule of a stylesheet, for the CSS contract tests
// =============================================================================
// happy-dom does not compute SFC styles, so the tests that pin a design rule
// (styles/type-roles.test.ts, styles/layout-grid.test.ts) read the stylesheet
// text and compare the declarations of one rule.
// =============================================================================

/** The declarations of one rule `selector { ... }` of a stylesheet, as a map. */
export function declarationsOf(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  if (!match) throw new Error(`${selector} is not a rule of the stylesheet`)
  const out: Record<string, string> = {}
  // Comments go first: one may hold a colon or a semicolon of its own.
  const body = (match?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '')
  for (const line of body.split(';')) {
    const at = line.indexOf(':')
    if (at < 0) continue
    const name = line.slice(0, at).trim()
    if (name) out[name] = line.slice(at + 1).trim()
  }
  return out
}
