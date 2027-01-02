// =============================================================================
// A sheet of comms/ with every text velo needs (BE-470)
// =============================================================================
// Written out of the needs themselves (export-comms-needs.mjs), for the tests
// of validate-texts and for the smoke of the image
// (.github/scripts/docker-smoke.mjs), which runs them under the image's njs.
// =============================================================================

/**
 * comms/<lang>.yaml of every required type; `skip` leaves out what it is true
 * for: (type), (type, channel), (type, channel, field).
 *
 * @param {{ types: Record<string, { required: boolean, channels: Record<string, string[]> }> }} needs
 * @param {(type: string, channel?: string, field?: string) => boolean} [skip]
 */
export function fullSheet(needs, skip = () => false) {
  const lines = []
  for (const [type, { required, channels }] of Object.entries(needs.types)) {
    if (!required || skip(type)) continue
    lines.push(`${type}:`)
    for (const [channel, fields] of Object.entries(channels)) {
      if (skip(type, channel)) continue
      lines.push(`  ${channel}:`)
      for (const field of fields) {
        if (!skip(type, channel, field)) lines.push(`    ${field}: "Текст {${field}}"`)
      }
    }
  }
  return `${lines.join('\n')}\n`
}
