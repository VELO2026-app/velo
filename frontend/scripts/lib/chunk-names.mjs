// =============================================================================
// VELO Frontend -- chunk-name hashes out of the gzip measure (FE-434)
// =============================================================================
// The startup JS names every lazy chunk: the dependency list of the routes
// (`__vite__mapDeps`) holds `assets/Name-HASH.js` and `assets/Name-HASH.css`
// (426 names at FE-434). The HASH of a file follows its bytes, so a one-line
// CSS edit renames a chunk, and gzip packs the startup chunk by a few bytes
// differently: ~17 B of noise (sigma), ~100 B from the lowest to the highest
// draw, with the same code. A gate with 14 B of room (FE-429 review) turned
// red on a re-ordered pair of CSS declarations.
//
// The measure therefore gzips the files with every chunk-name hash replaced by
// one constant of the same length. The bytes stay the same; only the part that
// follows from names, not from code, is gone. The number is lower than the
// download by what the hashes cost: ~4.3 kB, 4320 B on the core build. The
// gzip ceilings in bundle-budget.json are set for this measure (150 kB as
// shipped less NAME_COST_LIMIT, scripts/lib/bundle-budget.mjs), and the gate
// fails when the cost passes the limit (docs/agents/bundle.md).
//
// Pure functions, no I/O: node:test pins them (chunk-names.test.mjs).
// =============================================================================

/** Length of the hash Vite/Rolldown puts in an output file name. */
export const HASH_LENGTH = 8

/** The constant every hash is replaced by; same length, so raw bytes stay the same. */
export const HASH_CONSTANT = '0'.repeat(HASH_LENGTH)

/**
 * `Name-HASH.ext`: the hash is the last HASH_LENGTH characters of the stem of
 * a base64url alphabet, so it may hold `-` and `_` itself (`Banner-VaEGG-8k.js`).
 * The match is anchored at the end, so the split is unique.
 */
const HASHED_FILE = new RegExp(`^.+-([A-Za-z0-9_-]{${HASH_LENGTH}})(\\.[A-Za-z0-9]+)$`)

/** Escape a string for a RegExp source. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
}

/**
 * The `-HASH.ext` tokens of the hashed files of a build.
 *
 * @param files - Paths of the build output, `/`-separated; only the file name counts.
 * @returns Unique tokens, longest first (so a token is never cut short by a
 * shorter one that is its prefix, `-HASH.js` against `-HASH.json`).
 */
export function hashedNameTokens(files) {
  const tokens = new Set()
  for (const file of files) {
    const m = HASHED_FILE.exec(file.slice(file.lastIndexOf('/') + 1))
    if (m) tokens.add(`-${m[1]}${m[2]}`)
  }
  return [...tokens].sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
}

/**
 * Build the function that takes a file's bytes to the bytes the gzip measure
 * packs: every `-HASH.ext` of a file of this build is rewritten to
 * `-HASH_CONSTANT.ext`. Only names of files that exist in the build are
 * touched, so a string that merely looks like a hashed name stays as is.
 *
 * @param files - Paths of the build output (see hashedNameTokens).
 * @returns `(bytes) => bytes`; the result has the length of the input. The
 * bytes are read as latin1 (one char per byte), so any text encoding passes
 * through unchanged; the names are ASCII.
 */
export function createNameNormalizer(files) {
  const tokens = hashedNameTokens(files)
  if (tokens.length === 0) return (bytes) => bytes
  const names = new RegExp(tokens.map(escapeRegExp).join('|'), 'g')
  return (bytes) =>
    Buffer.from(
      bytes
        .toString('latin1')
        .replace(names, (token) => `-${HASH_CONSTANT}${token.slice(1 + HASH_LENGTH)}`),
      'latin1',
    )
}
