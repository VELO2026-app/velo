// =============================================================================
// VELO Frontend -- the texts package check (FE-133, protocol v1.7 §4.5-4.7)
// =============================================================================
// The `texts` slot of primer.yaml carries an instance's wording over the
// product's base catalogs. The package is DATA from a partner repository
// (untrusted): this module is the check the machine runs before it switches
// to a package (`validate:` of the slot, apply: runtime) -- as
// `validate-texts <dir>` in the frontend's image (nginx/validate.js, the njs
// CLI of the nginx image), the same shape as primer-blank's.
//
// THE PACKAGE (contract "1.x" of the VELO texts slot, up to TEXTS_CONTRACT;
// 1.1 added payments/, BE-310; 1.2 added legal/, BE-225):
//
//   primer-package.yaml    block form: `schema: 1`, `contract: "1.2"` -- the
//                          contract is a quoted POINT "X.Y" (a range lives
//                          only in the product's slot); a minor newer than
//                          this product's is refused: it may carry a section
//                          this product does not know
//   ui/<lang>.json         OVERRIDES only, in the format of the base catalogs
//                          (src/locales/<lang>/*.json merged root-wise):
//                          nested objects, string leaves, arrays of strings
//                          where the base has them. <lang> must be one of the
//                          product's languages
//   comms/**               overrides of the comms profile. NOT read here --
//                          `validate --profile` of comms checks it (contract 3
//                          item 27); this product only keeps it to plain files
//   payments/**            the Brand of velpay's payment page (velpay --
//                          contract for products 8). NOT read here --
//                          velpay's `validate payments` (its accepts.texts)
//                          checks it; kept to plain files, as comms/
//   legal/index.json       the legal documents of the instance (BE-225): for
//                          each its id, set (user | master), version X.Y,
//                          effective_from and a title in every language of
//                          the package. One version of a document: the one in
//                          force; the texts before it are the package's history
//   legal/<id>/<version>/<lang>.md
//                          the text: Markdown, no HTML, no images. One for
//                          every language of the package, which are its
//                          comms/<lang>.yaml sheets (comms wants one for each
//                          language of the instance). The version is in the
//                          path, so a page that read the index before a
//                          rollout gets a 404, never the new text under the
//                          old version. A package without legal/ passes with
//                          a warning: the instance has no documents to show
//   README.md, LICENSE     read past
//
// Nothing else: any other file, a symlink, an executable file is refused (a
// package is data).
//
// THE PRODUCT'S BASE. The product's languages and its messages are the files
// of BUILT_IN_DIR: <lang>.json, the base catalogs of the language merged
// root-wise (scripts/export-base-texts.mjs writes them at build; the image
// carries them). An override must have the shape of the message it replaces:
// a string for a string, a group for a group, an array of the same length for
// an array -- the runtime would drop it otherwise (locales/overlayShape.ts).
// A key the base does not have is a WARNING, never a refusal: a package
// outlives key renames between product releases. The root key `brand` is
// refused: the brand is a skin property (tz-whitelabel §1), never wording.
//
// THE SUBSET. This file runs under njs (the nginx image) AND Node (the unit
// suite, the build), so it is written in what both share, after primer-blank's
// package.js: no for..of, spread, destructuring, default parameters, classes
// or regex flag u; `import fs from 'fs'`; one default export.
// =============================================================================

import fs from 'fs'

/**
 * The texts contract this product reads: its major, every minor up to this
 * one (primer.yaml's slot is `>=1,<1.3`; backend tests/test_primer_env.py
 * holds the two equal). 1.1 added payments/ (BE-310), 1.2 legal/ (BE-225).
 */
const TEXTS_CONTRACT = '1.2'
const CONTRACT_MAJOR = Number(TEXTS_CONTRACT.split('.')[0])
const CONTRACT_MINOR = Number(TEXTS_CONTRACT.split('.')[1])
const MANIFEST = 'primer-package.yaml'
/** The base catalogs in the image: <lang>.json, written at build. */
const BUILT_IN_DIR = '/usr/local/lib/primer/texts'

// Files and directories of a package, at most: a check reads each, so a
// package of many files would hold the machine's check.
const MAX_ENTRIES = 512
const UI_MAX_BYTES = 1024 * 1024
const TEXT_MAX_CHARS = 2000
const MAX_DEPTH = 8

const TOP_FILES = [/^primer-package\.yaml$/, /^README\.md$/, /^LICENSE$/]
const LANGUAGE_FILE = /^ui\/([a-z]{2,3})\.json$/
const COMMS_FILE = /^comms\/([A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/
const PAYMENTS_FILE = /^payments\/([A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/
const LEGAL_INDEX = 'legal/index.json'
const LEGAL_MINOR = 2
// The forms of an id and of a version: the backend records a consent by the
// same two (backend/app/modules/legal/models.py; its tests hold them equal).
const LEGAL_ID = /^[a-z][a-z0-9-]{0,63}$/
const LEGAL_VERSION = /^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/
const LEGAL_SETS = ['user', 'master']
const LEGAL_FIELDS = ['id', 'set', 'version', 'effective_from', 'title']
const LEGAL_TITLE_MAX_CHARS = 200
const COMMS_SHEET = /^comms\/([a-z]{2,3})\.yaml$/
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype']
const MARKUP = /<[A-Za-z/!?]/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/

function report(problems, file, where, text) {
  problems.push(where ? file + ': ' + where + ': ' + text : file + ': ' + text)
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** legal/<id>/<version>/<lang>.md or the index; false for any other name. */
function isLegalFile(file) {
  if (file === LEGAL_INDEX) return true
  const parts = file.split('/')
  return (
    parts.length === 4 &&
    parts[0] === 'legal' &&
    LEGAL_ID.test(parts[1]) &&
    LEGAL_VERSION.test(parts[2]) &&
    /^[a-z]{2,3}\.md$/.test(parts[3])
  )
}

/** A BOM (a Windows editor) is not content. */
function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** The message of a caught value (njs and Node both throw Error objects). */
function errorMessage(e) {
  return String(/** @type {{ message?: string }} */ (e).message)
}

function isDir(path) {
  try {
    return fs.statSync(path).isDirectory()
  } catch (e) {
    const code = /** @type {{ code?: string }} */ (e).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    throw e
  }
}

// Every regular file of the package, relative to its root; a symlink, an
// executable file or anything that is neither a file nor a directory is a
// problem. ".git" at the root is the worktree's link, not the package's, and
// OS litter is read past.
function walk(root, rel, files, problems, seen) {
  const path = rel ? root + '/' + rel : root
  const entries = fs.readdirSync(path, { withFileTypes: true })
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  entries.forEach((entry) => {
    const name = rel ? rel + '/' + entry.name : entry.name
    if (seen.over || (!rel && entry.name === '.git')) {
      return
    }
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db' || entry.name === 'desktop.ini') {
      return
    }
    seen.count += 1
    if (seen.count > MAX_ENTRIES) {
      seen.over = true
      report(
        problems,
        name,
        '',
        'past ' + MAX_ENTRIES + ' files and directories: a package is smaller',
      )
      return
    }
    if (entry.isSymbolicLink()) {
      report(problems, name, '', 'a symlink: a package holds files only')
    } else if (entry.isDirectory()) {
      walk(root, name, files, problems, seen)
    } else if (entry.isFile()) {
      if (fs.statSync(root + '/' + name).mode & 0o111) {
        report(problems, name, '', 'executable: a package holds no code')
      }
      files.push(name)
    } else {
      report(problems, name, '', 'not a regular file')
    }
  })
}

/**
 * Refuse every path of `files` (relative, `/`-separated) that is not a file of
 * the texts format. A pure check of names, so a test can hand it two names
 * that differ only in case, which a case-folding disk cannot hold.
 *
 * @param {string[]} files
 * @param {string[]} problems
 */
function checkFileNames(files, problems) {
  files.forEach((file) => {
    const ok =
      TOP_FILES.some((pattern) => pattern.test(file)) ||
      LANGUAGE_FILE.test(file) ||
      COMMS_FILE.test(file) ||
      PAYMENTS_FILE.test(file) ||
      isLegalFile(file)
    if (!ok) {
      report(
        problems,
        file,
        '',
        'not a file of the texts format (primer-package.yaml, ui/<lang>.json, comms/..., payments/..., legal/index.json, legal/<id>/<version>/<lang>.md)',
      )
    }
  })
}

function packageFiles(dir, problems) {
  const files = []
  if (!isDir(dir)) {
    report(problems, dir, '', 'not a directory')
    return files
  }
  walk(dir, '', files, problems, { count: 0, over: false })
  checkFileNames(files, problems)
  return files
}

/**
 * primer-package.yaml, block form: `key: value` lines, `#` comments.
 *
 * @returns {{ error?: string, fields?: Record<string, string> }}
 */
function parseManifest(text) {
  /** @type {Record<string, string>} */
  const out = {}
  const lines = stripBom(text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
      .replace(/\s+#.*$/, '')
      .replace(/^#.*$/, '')
      .replace(/\s+$/, '')
    if (line.replace(/\s+/g, '') === '') continue
    const m = line.match(/^([a-z_]+):\s*(.*)$/)
    if (!m)
      return { error: 'cannot read the line "' + lines[i].trim() + '" (block form: key: value)' }
    out[m[1]] = m[2].trim()
  }
  return { fields: out }
}

function checkManifest(dir, files, problems) {
  if (files.indexOf(MANIFEST) < 0) {
    report(problems, MANIFEST, '', 'missing')
    return
  }
  const parsed = parseManifest(fs.readFileSync(dir + '/' + MANIFEST, 'utf8'))
  if (parsed.error) {
    report(problems, MANIFEST, '', parsed.error)
    return
  }
  const fields = parsed.fields || {}
  const schema = fields.schema
  const contract = fields.contract
  if (schema !== '1') {
    report(problems, MANIFEST, '', 'schema must be 1, got ' + (schema || 'nothing'))
  }
  const point = String(contract || '').match(/^"(\d+)\.(\d+)"$/)
  if (!point) {
    report(
      problems,
      MANIFEST,
      '',
      'contract must be a quoted point "X.Y" (a range belongs to the product\'s slot), got ' +
        (contract || 'nothing'),
    )
  } else if (Number(point[1]) !== CONTRACT_MAJOR || Number(point[2]) > CONTRACT_MINOR) {
    report(
      problems,
      MANIFEST,
      '',
      'contract "' +
        point[1] +
        '.' +
        point[2] +
        '": this product reads contract ' +
        CONTRACT_MAJOR +
        '.x up to ' +
        TEXTS_CONTRACT,
    )
  }
}

/** The minor of the package's contract; -1 when checkManifest refused it. */
function contractMinor(dir, files) {
  if (files.indexOf(MANIFEST) < 0) return -1
  const fields = parseManifest(fs.readFileSync(dir + '/' + MANIFEST, 'utf8')).fields || {}
  const point = String(fields.contract || '').match(/^"(\d+)\.(\d+)"$/)
  return point ? Number(point[2]) : -1
}

/** A day of the calendar, written YYYY-MM-DD. */
function isDay(value) {
  const m = typeof value === 'string' ? value.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return month >= 1 && month <= 12 && Number(m[3]) >= 1 && Number(m[3]) <= days[month - 1]
}

/** The title of one document: a plain line in every language of the package. */
function checkLegalTitle(where, title, languages, problems) {
  if (!isObject(title)) {
    report(problems, LEGAL_INDEX, where + '.title', 'one title per language: {"ru": "..."}')
    return
  }
  languages.forEach((language) => {
    const at = where + '.title.' + language
    const text = title[language]
    if (typeof text !== 'string' || text.trim() === '') {
      report(problems, LEGAL_INDEX, at, 'missing or empty')
    } else if (text.length > LEGAL_TITLE_MAX_CHARS) {
      report(problems, LEGAL_INDEX, at, 'longer than ' + LEGAL_TITLE_MAX_CHARS + ' characters')
    } else if (/\n/.test(text)) {
      report(problems, LEGAL_INDEX, at, 'a title is one line')
    } else {
      checkString(LEGAL_INDEX, at, text, problems)
    }
  })
  Object.keys(title).forEach((language) => {
    if (languages.indexOf(language) < 0) {
      report(
        problems,
        LEGAL_INDEX,
        where + '.title.' + language,
        "not a language of the package's comms/: " + languages.join(', '),
      )
    }
  })
}

/** One text of a document: Markdown with something in it, no HTML, no images. */
function checkLegalText(dir, file, problems) {
  if (fs.statSync(dir + '/' + file).size > UI_MAX_BYTES) {
    report(problems, file, '', 'larger than ' + UI_MAX_BYTES + ' bytes')
    return
  }
  const text = stripBom(fs.readFileSync(dir + '/' + file, 'utf8')).replace(/\r\n/g, '\n')
  if (text.trim() === '') {
    report(problems, file, '', 'empty')
  } else if (text.indexOf('\ufffd') >= 0) {
    report(problems, file, '', 'not UTF-8')
  } else if (MARKUP.test(text)) {
    report(problems, file, '', 'has HTML: a document is Markdown alone')
  } else if (/!\[/.test(text)) {
    report(problems, file, '', 'has an image: a document is text')
  } else if (CONTROL.test(text)) {
    report(problems, file, '', 'has a control character')
  }
}

/** One entry of the index; the texts it names, for the check of what is left over. */
function checkLegalDocument(entry, where, languages, files, seen, problems) {
  if (!isObject(entry)) {
    report(problems, LEGAL_INDEX, where, 'a document is a JSON object')
    return []
  }
  Object.keys(entry).forEach((key) => {
    if (LEGAL_FIELDS.indexOf(key) < 0) {
      report(problems, LEGAL_INDEX, where, 'unknown field ' + key)
    }
  })
  const id = entry.id
  const version = entry.version
  const idOk = typeof id === 'string' && LEGAL_ID.test(id)
  const versionOk = typeof version === 'string' && LEGAL_VERSION.test(version)
  if (!idOk) {
    report(problems, LEGAL_INDEX, where + '.id', 'a-z, 0-9 and "-", a letter first, up to 64')
  } else if (seen.indexOf(id) >= 0) {
    report(
      problems,
      LEGAL_INDEX,
      where + '.id',
      id + ' twice: one version of a document is in force',
    )
  } else {
    seen.push(id)
  }
  if (!versionOk) {
    report(problems, LEGAL_INDEX, where + '.version', 'a string "X.Y" with no leading zeros')
  }
  if (LEGAL_SETS.indexOf(entry.set) < 0) {
    report(problems, LEGAL_INDEX, where + '.set', 'one of ' + LEGAL_SETS.join(', '))
  }
  if (!isDay(entry.effective_from)) {
    report(problems, LEGAL_INDEX, where + '.effective_from', 'a day YYYY-MM-DD')
  }
  checkLegalTitle(where, entry.title, languages, problems)
  if (!idOk || !versionOk) return []
  return languages.map((language) => {
    const file = 'legal/' + id + '/' + version + '/' + language + '.md'
    if (files.indexOf(file) < 0) {
      report(problems, file, '', 'missing: a document has a text in every language of the package')
    }
    return file
  })
}

/** The section legal/ (module header). */
function checkLegal(dir, files, problems, warnings) {
  const legal = files.filter((file) => file.indexOf('legal/') === 0)
  if (legal.length === 0) {
    warnings.push('legal/: missing: the instance has no legal documents to show')
    return
  }
  const minor = contractMinor(dir, files)
  if (minor >= 0 && minor < LEGAL_MINOR) {
    report(
      problems,
      MANIFEST,
      '',
      'legal/ needs contract "' + CONTRACT_MAJOR + '.' + LEGAL_MINOR + '" or newer',
    )
  }
  if (files.indexOf(LEGAL_INDEX) < 0) {
    report(problems, LEGAL_INDEX, '', 'missing')
    return
  }
  const languages = files
    .filter((file) => COMMS_SHEET.test(file))
    .map((file) => /** @type {RegExpExecArray} */ (COMMS_SHEET.exec(file))[1])
  if (languages.length === 0) {
    report(problems, LEGAL_INDEX, '', 'the package has no comms/<lang>.yaml to name its languages')
    return
  }
  // readJson's null is a reported failure, or the document `null`, which is not.
  const before = problems.length
  const index = readJson(dir + '/' + LEGAL_INDEX, problems, LEGAL_INDEX)
  if (problems.length > before) return
  if (
    !isObject(index) ||
    Object.keys(index).join() !== 'documents' ||
    !Array.isArray(index.documents) ||
    index.documents.length === 0
  ) {
    report(problems, LEGAL_INDEX, '', '{"documents": [...]} with at least one document')
    return
  }
  const seen = []
  let named = [LEGAL_INDEX]
  index.documents.forEach((entry, i) => {
    named = named.concat(
      checkLegalDocument(entry, 'documents.' + i, languages, files, seen, problems),
    )
  })
  // A name that is not of the format is reported by checkFileNames already.
  legal.filter(isLegalFile).forEach((file) => {
    if (named.indexOf(file) < 0) {
      report(problems, file, '', 'not named by ' + LEGAL_INDEX + ' in a language of the package')
    } else if (file !== LEGAL_INDEX) {
      checkLegalText(dir, file, problems)
    }
  })
}

/** The product's languages: <lang>.json files of the base directory, sorted. */
function productLanguages(builtIn, problems) {
  const languages = isDir(builtIn)
    ? fs
        .readdirSync(builtIn)
        .filter((name) => /^[a-z]{2,3}\.json$/.test(name))
        .map((name) => name.replace(/\.json$/, ''))
        .sort()
    : []
  if (languages.length === 0) {
    report(problems, builtIn, '', "the product's base texts are not here")
  }
  return languages
}

function kindOf(value) {
  if (Array.isArray(value)) return 'array'
  if (isObject(value)) return 'group'
  return 'message'
}

/** One string of an override: size, no markup, no control characters. */
function checkString(file, where, value, problems) {
  if (value.length > TEXT_MAX_CHARS) {
    report(problems, file, where, 'longer than ' + TEXT_MAX_CHARS + ' characters')
  } else if (MARKUP.test(value)) {
    report(problems, file, where, 'has markup: texts are plain')
  } else if (CONTROL.test(value)) {
    report(problems, file, where, 'has a control character')
  }
}

/**
 * Walk an override node against the base node it lands on (undefined = a key
 * the base does not have). Problems are failures; dead keys go to `warnings`.
 */
function checkNode(file, path, value, base, problems, warnings, dead) {
  const where = path.join('.')
  if (path.length > MAX_DEPTH) {
    report(problems, file, where, 'nested deeper than ' + MAX_DEPTH + ' levels')
    return
  }
  const kind = kindOf(value)
  if (base === undefined) {
    // One warning per dead subtree, at its root.
    if (!dead) warnings.push(file + ': ' + where + ': not in the base texts (a dead key)')
  } else if (kindOf(base) !== kind) {
    report(problems, file, where, 'a ' + kind + ' where the base has a ' + kindOf(base))
    return
  }
  if (kind === 'message') {
    if (typeof value !== 'string') {
      report(problems, file, where, 'a text is a string, not ' + typeof value)
    } else {
      checkString(file, where, value, problems)
    }
  } else if (kind === 'array') {
    if (base !== undefined && base.length !== value.length) {
      report(
        problems,
        file,
        where,
        'a list of ' + value.length + ' where the base has ' + base.length,
      )
      return
    }
    value.forEach((item, index) => {
      if (typeof item !== 'string') {
        report(problems, file, where + '.' + index, 'a text is a string, not ' + typeof item)
      } else {
        checkString(file, where + '.' + index, item, problems)
      }
    })
  } else {
    Object.keys(value).forEach((key) => {
      const here = path.concat([key])
      if (
        key === '' ||
        key.indexOf('.') >= 0 ||
        FORBIDDEN_KEYS.indexOf(key) >= 0 ||
        CONTROL.test(key)
      ) {
        report(
          problems,
          file,
          here.join('.'),
          'a key is non-empty, has no dot and is not ' + FORBIDDEN_KEYS.join(', '),
        )
      } else if (path.length === 0 && key === 'brand') {
        report(problems, file, key, 'the brand is a skin property, not wording')
      } else {
        const known =
          base !== undefined && Object.prototype.hasOwnProperty.call(base, key)
            ? base[key]
            : undefined
        checkNode(file, here, value[key], known, problems, warnings, base === undefined)
      }
    })
  }
}

function readJson(path, problems, file) {
  let text
  try {
    if (fs.statSync(path).size > UI_MAX_BYTES) {
      report(problems, file, '', 'larger than ' + UI_MAX_BYTES + ' bytes')
      return null
    }
    text = fs.readFileSync(path, 'utf8')
  } catch (e) {
    report(problems, file, '', 'cannot be read: ' + errorMessage(e))
    return null
  }
  try {
    return JSON.parse(stripBom(text))
  } catch (e) {
    report(problems, file, '', 'not valid JSON: ' + errorMessage(e))
    return null
  }
}

/**
 * Check the texts package at `dir` against the base texts in `builtIn`
 * (BUILT_IN_DIR when not given).
 *
 * @returns {{ problems: string[], warnings: string[] }} problems refuse the
 *   package; warnings are dead keys and a package without legal/
 */
function checkTexts(dir, builtIn) {
  const problems = []
  const warnings = []
  const baseDir = builtIn === undefined ? BUILT_IN_DIR : builtIn
  const languages = productLanguages(baseDir, problems)
  const files = packageFiles(dir, problems)
  if (files.length === 0 && problems.length > 0) {
    return { problems: problems, warnings: warnings }
  }
  checkManifest(dir, files, problems)
  checkLegal(dir, files, problems, warnings)
  files
    .filter((file) => LANGUAGE_FILE.test(file))
    .forEach((file) => {
      const language = /** @type {RegExpExecArray} */ (LANGUAGE_FILE.exec(file))[1]
      if (languages.indexOf(language) < 0) {
        report(
          problems,
          file,
          '',
          'language ' + language + " is not one of the product's: " + languages.join(', '),
        )
        return
      }
      const doc = readJson(dir + '/' + file, problems, file)
      if (doc === null) return
      if (!isObject(doc)) {
        report(problems, file, '', 'a file of overrides is a JSON object')
        return
      }
      const base = readJson(baseDir + '/' + language + '.json', problems, language + '.json (base)')
      if (base === null) return
      checkNode(file, [], doc, base, problems, warnings, false)
    })
  return { problems: problems, warnings: warnings }
}

export default {
  checkTexts,
  checkFileNames,
  parseManifest,
  BUILT_IN_DIR,
  CONTRACT_MAJOR,
  TEXTS_CONTRACT,
}
