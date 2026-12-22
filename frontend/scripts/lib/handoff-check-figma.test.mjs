// =============================================================================
// The designer's handoff check (docs/figma/velo-figma-designer/scripts/
// handoff-check.figma.js) and token search (similar-tokens.figma.js) against a
// minimal fake of the plugin API (Vitest, the `scripts` project).
// Pins the rule: a raw colour / spacing value passes only as a warning, and only when
// the `Новое` note links a token request (FE-NNN) in an approved or done status.
// =============================================================================
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import { runInNewContext } from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const script = (name) =>
  readFileSync(join(root, 'docs/figma/velo-figma-designer/scripts', name), 'utf8')
const CHECK = script('handoff-check.figma.js')
const SIMILAR = script('similar-tokens.figma.js')

let ids = 0
class Node {
  constructor(type, name, props = {}) {
    this.id = `n:${++ids}`
    this.type = type
    this.name = name
    this.parent = null
    this.children = []
    this.visible = true
    this.data = {}
    Object.assign(this, { width: 10, height: 10, fills: [], strokes: [] }, props)
  }
  appendChild(c) {
    c.parent = this
    this.children.push(c)
    return c
  }
  getPluginData(k) {
    return this.data[k] || ''
  }
  findAll(fn) {
    const out = []
    const walk = (n) => n.children.forEach((c) => (fn(c) && out.push(c), walk(c)))
    walk(this)
    return out
  }
}

const rgb = (hex) => ({
  r: parseInt(hex.slice(1, 3), 16) / 255,
  g: parseInt(hex.slice(3, 5), 16) / 255,
  b: parseInt(hex.slice(5, 7), 16) / 255,
  ...(hex.length > 7 ? { a: parseInt(hex.slice(7, 9), 16) / 255 } : {}),
})
const solid = (hex) => ({ type: 'SOLID', color: rgb(hex) })

/**
 * A handoff section with one 402 screen: a bound title, a card with a raw `#a1e0c7`
 * fill and a raw 13 px gap, and a `Новое` note with the given lines.
 * @param {string[]} noteLines
 */
function section(noteLines, fillOpacity) {
  const sec = new Node('SECTION', 'Handoff / FE-5 / Home')
  sec.data['f2c:issue'] = 'FE-5'
  const screen = sec.appendChild(
    new Node('FRAME', 'Home / Default / 402', { width: 402, layoutMode: 'VERTICAL' }),
  )
  screen.appendChild(
    new Node('TEXT', 'title', {
      characters: 'Привет',
      fontName: { family: 'VELO Marmelad', style: 'Regular' },
      textStyleId: 'style:fs-16',
    }),
  )
  screen.appendChild(
    new Node('FRAME', 'Card', {
      layoutMode: 'VERTICAL',
      itemSpacing: 13,
      fills: [
        { ...solid('#a1e0c7'), ...(fillOpacity === undefined ? {} : { opacity: fillOpacity }) },
      ],
      boundVariables: {},
    }),
  )
  const note = sec.appendChild(new Node('FRAME', 'Новое', { layoutMode: 'VERTICAL' }))
  note.appendChild(new Node('TEXT', 'line', { characters: noteLines.join('\n') }))
  return sec
}

/** Runs HANDOFF_CHECK on a section with the given token-request statuses. */
function check(noteLines, tokenRequests, fillOpacity) {
  const sec = section(noteLines, fillOpacity)
  const figma = {
    mixed: Symbol('mixed'),
    getNodeByIdAsync: (id) => Promise.resolve(id === sec.id ? sec : null),
    getStyleByIdAsync: () => Promise.resolve({ name: 'velo/fs-16' }),
  }
  const fn = runInNewContext(`${CHECK}\n;HANDOFF_CHECK`, { figma })
  return fn(sec.id, { tokenRequests })
}

const TOKEN_LINE = 'Новые токены: accent/mint = #a1e0c7, gap 13px — FE-231'

/**
 * Runs HANDOFF_CHECK on a section whose title has the given font family and text style.
 * @param {string | null} family null = several fonts in one layer (figma.mixed)
 * @param {string | null} style
 */
function checkText(family, style) {
  const sec = section([TOKEN_LINE], undefined)
  const mixed = Symbol('mixed')
  /** @type {any} */
  const title = sec.children[0].children[0]
  title.fontName = family === null ? mixed : { family, style: 'Regular' }
  title.textStyleId = style === null ? '' : 'style:x'
  const figma = {
    mixed,
    getNodeByIdAsync: (id) => Promise.resolve(id === sec.id ? sec : null),
    getStyleByIdAsync: () => Promise.resolve({ name: style }),
  }
  const fn = runInNewContext(`${CHECK}\n;HANDOFF_CHECK`, { figma })
  return fn(sec.id, { tokenRequests: { 'FE-231': 'done' } })
}

test('H-05: the product font with its own text styles passes (gold: VELO Marmelad, Goodo: Manrope)', async () => {
  for (const [family, style] of [
    ['VELO Marmelad', 'velo/fs-16'],
    ['VELO Marmelad', 'velo/fs-18 · Bold'],
    ['VELO Marmelad', 'velo/fs-16/lh 24'],
    ['VELO Marmelad', 'gold/app/text/fs-18/lh 23.4 · Bold'], // a copy of a «Gold · Приложение» screen
    ['Manrope', 'goodo/app/text/Body 16'],
    ['Manrope', 'goodo/app/text/DSGN-32/Heading'],
  ]) {
    const r = await checkText(family, style)
    assert.equal(r.errors['H-05'], undefined, `${family} | ${style}`)
    assert.equal(r.ready, true, `${family} | ${style}`)
  }
})

test("H-05: the font before DSGN-39, another font, no style or the other product's style is an error", async () => {
  for (const [family, style] of [
    ['Marmelad', 'velo/fs-16'],
    ['Inter', 'velo/fs-16'],
    ['Montserrat', 'goodo/text/Body 16'],
    ['VELO Marmelad', null],
    ['VELO Marmelad', 'doc/body'],
    ['VELO Marmelad', 'goodo/app/text/Body 16'],
    ['Manrope', 'velo/fs-16'],
    ['Manrope', 'gold/app/text/fs-16/lh 24 · Regular'],
    ['Marmelad', 'gold/app/text/fs-16/lh 24 · Regular'],
    ['VELO Marmelad', 'gold/text/fs-16'],
    ['Manrope', null],
    [null, 'velo/fs-16'],
  ]) {
    const r = await checkText(family, style)
    assert.equal(r.errors['H-05'], 1, `${family} | ${style}`)
    assert.equal(r.ready, false, `${family} | ${style}`)
  }
})

test('H-10: only the kit, the Goodo library sets and the app background are known masters', async () => {
  /** @param {Node | null} master */
  const runMaster = async (master) => {
    const sec = section([TOKEN_LINE], undefined)
    /** @type {any} */
    const inst = new Node('INSTANCE', 'Button')
    inst.getMainComponentAsync = () => Promise.resolve(master)
    sec.children[0].appendChild(inst)
    const figma = {
      mixed: Symbol('mixed'),
      getNodeByIdAsync: (id) => Promise.resolve(id === sec.id ? sec : null),
      getStyleByIdAsync: () => Promise.resolve({ name: 'velo/fs-16' }),
    }
    const fn = runInNewContext(`${CHECK}\n;HANDOFF_CHECK`, { figma })
    return (await fn(sec.id, { tokenRequests: { 'FE-231': 'done' } })).errors['H-10']
  }
  /**
   * @param {string} pageName
   * @param {string} component
   * @param {object} [props]
   */
  const run = (pageName, component, props) =>
    runMaster(new Node('PAGE', pageName).appendChild(new Node('COMPONENT', component, props)))
  assert.equal(await run('Kit и токены', 'VButton'), undefined)
  assert.equal(await run('Goodo · Библиотека', 'Goodo / VButton'), undefined)
  assert.equal(await run('Скины', 'Asset / App background (skin gold)'), undefined)
  assert.equal(await run('Goodo · Библиотека', 'VButton'), 1)
  assert.equal(await run('Скины', 'Logo'), 1)
  assert.equal(await run('User App', 'VButton'), 1)
  assert.equal(await run('User App', 'Goodo / VButton'), 1)
  assert.equal(await run('Фронт · Kit и токены', 'VButton'), 1)
  // a variant is known by the name of its set, not by its own `Type=…` name
  const variant = (pageName, setName) =>
    new Node('PAGE', pageName)
      .appendChild(new Node('COMPONENT_SET', setName))
      .appendChild(new Node('COMPONENT', 'Type=Primary'))
  assert.equal(await runMaster(variant('Goodo · Библиотека', 'Goodo / VButton')), undefined)
  assert.equal(await runMaster(variant('Goodo · Библиотека', 'VButton')), 1)
  // a master from another file, a deleted one (no page) and a missing one
  assert.equal(await run('Kit и токены', 'VButton', { remote: true }), 1)
  assert.equal(await runMaster(new Node('COMPONENT', 'VButton')), 1)
  assert.equal(await runMaster(null), 1)
})

test('H-06/H-08: a raw value with no note line is an error', async () => {
  const r = await check(['Задача: FE-5'], {})
  assert.equal(r.ready, false)
  assert.equal(r.errors['H-06'], 1)
  assert.equal(r.errors['H-08'], 1)
})

test('H-06/H-08: «одобрено <кто>, <дата>» text without a request link approves nothing', async () => {
  const r = await check(
    ['Новые токены: accent/mint = #a1e0c7, gap 13px — одобрено Владимир, 22.11'],
    {},
  )
  assert.equal(r.ready, false)
  assert.equal(r.errors['H-06'], 1)
  assert.equal(r.errors['H-08'], 1)
})

test('H-06/H-08: a request in an approved or done status turns both errors into warnings', async () => {
  for (const status of ['approved', 'done']) {
    const r = await check([TOKEN_LINE], { 'FE-231': status })
    assert.equal(r.ready, true, status)
    assert.equal(r.errors['H-06'], undefined, status)
    assert.equal(r.warnings['H-06'], 1, status)
    assert.equal(r.warnings['H-08'], 1, status)
    assert.equal(r.tokenRequests['FE-231'], status)
  }
})

test('H-06/H-08: a pending, canceled or unknown request stays an error', async () => {
  for (const reqs of [{ 'FE-231': 'pending' }, { 'FE-231': 'canceled' }, {}]) {
    const r = await check([TOKEN_LINE], reqs)
    assert.equal(r.ready, false, JSON.stringify(reqs))
    assert.equal(r.errors['H-06'], 1, JSON.stringify(reqs))
    assert.equal(r.tokenRequests['FE-231'], reqs['FE-231'] || 'unknown')
  }
})

test("the screen's own task in a note line never approves a raw value, whatever its status", async () => {
  // the section is FE-5 (f2c:issue); its status is passed as approved, e.g. In Progress
  const r = await check(['Новые токены: accent/mint = #a1e0c7, gap = 13px — FE-5'], {
    'FE-5': 'approved',
  })
  assert.equal(r.ready, false)
  assert.equal(r.errors['H-06'], 1)
  assert.equal(r.errors['H-08'], 1)
  assert.equal(Object.keys(r.tokenRequests).length, 0)
})

test('a spacing value written without «px» after `=` is approved by its request', async () => {
  const r = await check(
    ['Новые токены: app/gap-13 = 13 — FE-231', 'Новые токены: accent/mint = #a1e0c7 — FE-231'],
    {
      'FE-231': 'approved',
    },
  )
  assert.equal(r.ready, true)
  assert.equal(r.warnings['H-08'], 1)
})

test('a canceled or pending request is listed as blocked', async () => {
  const r = await check([TOKEN_LINE], { 'FE-231': 'canceled' })
  assert.equal(r.blockedRequests.length, 1)
  assert.equal(r.blockedRequests[0], 'FE-231')
})

test('the `Задача: FE-NNN` line never counts as a token request', async () => {
  const r = await check(['Задача: FE-5 #a1e0c7 13px'], { 'FE-5': 'approved' })
  assert.equal(r.ready, false)
  assert.equal(Object.keys(r.tokenRequests).length, 0)
})

test('a request approves only the values on its own line', async () => {
  const r = await check(
    ['Новые токены: accent/mint = #a1e0c7 — FE-231', 'Новые токены: gap = 8px — FE-232'],
    {
      'FE-231': 'approved',
      'FE-232': 'approved',
    },
  )
  assert.equal(r.warnings['H-06'], 1)
  assert.equal(r.errors['H-08'], 1, '13 px is not on an approved line')
})

test('an opaque approval does not cover a translucent fill, and #rrggbbaa covers it', async () => {
  const opaque = await check(
    ['Новые токены: accent/mint = #a1e0c7, gap 13px — FE-231'],
    { 'FE-231': 'approved' },
    0.5,
  )
  assert.equal(opaque.errors['H-06'], 1, 'the 50 % fill is another colour than #a1e0c7')
  const withAlpha = await check(
    ['Новые токены: accent/mint-50 = #a1e0c780, gap 13px — FE-231'],
    { 'FE-231': 'approved' },
    0.5,
  )
  assert.equal(withAlpha.errors['H-06'], undefined)
  assert.equal(withAlpha.warnings['H-06'], 1)
  const alphaOnOpaque = await check(
    ['Новые токены: accent/mint-50 = #a1e0c780, gap 13px — FE-231'],
    { 'FE-231': 'approved' },
  )
  assert.equal(
    alphaOnOpaque.errors['H-06'],
    1,
    'a translucent approval does not cover an opaque fill',
  )
})

// --- SIMILAR_TOKENS --------------------------------------------------------------------
function similar(value) {
  const vars = [
    ['v1', 'COLOR', 'app/accent', rgb('#a0e0c8')],
    ['v2', 'COLOR', 'app/bg', rgb('#102030')],
    ['v3', 'FLOAT', 'app/gap-12', 12],
    ['v4', 'FLOAT', 'radius/md', 8],
    ['v5', 'FLOAT', 'font/fs-14', 14],
    ['v6', 'COLOR', 'glass/mint-30', rgb('#a1e0c74d')],
  ].map(([id, type, name, v]) => ({
    id,
    resolvedType: type,
    name,
    variableCollectionId: 'c1',
    valuesByMode: { m: v },
  }))
  const figma = {
    variables: {
      getLocalVariablesAsync: (type) =>
        Promise.resolve(vars.filter((v) => v.resolvedType === type)),
      getVariableCollectionByIdAsync: () => Promise.resolve({ name: 'velo' }),
      getVariableByIdAsync: () => Promise.resolve(null),
    },
  }
  const fn = runInNewContext(`${SIMILAR}\n;SIMILAR_TOKENS`, { figma })
  return fn(value)
}

test('SIMILAR_TOKENS: a colour a few steps away is offered as near, an exact one as use-existing', async () => {
  const near = await similar('#a1e0c7')
  assert.equal(near.advice, 'offer-near-first')
  assert.equal(near.near.length, 1)
  assert.equal(near.near[0].name, 'app/accent')
  const exact = await similar('#102030')
  assert.equal(exact.advice, 'use-existing')
  assert.equal(exact.exact[0].name, 'app/bg')
})

test('SIMILAR_TOKENS: spacing within 2 px is near, far values and bad input are not', async () => {
  assert.equal((await similar(13)).near[0].name, 'app/gap-12')
  assert.equal((await similar(40)).advice, 'no-similar')
  assert.ok((await similar('red')).error)
})

test('SIMILAR_TOKENS: alpha counts, a translucent token is not an opaque colour', async () => {
  const opaque = await similar('#a1e0c7')
  assert.ok(!opaque.near.some((t) => t.name === 'glass/mint-30'))
  const translucent = await similar('#a1e0c750')
  assert.equal(translucent.advice, 'offer-near-first')
  assert.equal(translucent.near.length, 1)
  assert.equal(translucent.near[0].name, 'glass/mint-30')
})

test('SIMILAR_TOKENS: numbers are compared with spacing and radius only, not font sizes', async () => {
  const r = await similar(14)
  assert.equal(r.advice, 'offer-near-first')
  assert.ok(r.near.every((t) => !t.name.startsWith('font/')))
  assert.equal(r.near[0].name, 'app/gap-12')
})

test('SIMILAR_TOKENS: reads the gold mode, not the first one (FE-234: the core comes first)', async () => {
  const col = {
    name: 'velo',
    defaultModeId: 'core',
    modes: [
      { modeId: 'core', name: 'core' },
      { modeId: 'g', name: 'gold' },
    ],
  }
  const v = {
    id: 'v',
    resolvedType: 'COLOR',
    name: 'color/primary',
    variableCollectionId: 'c1',
    valuesByMode: { core: rgb('#787878'), g: rgb('#627a9c') },
  }
  const figma = {
    variables: {
      getLocalVariablesAsync: () => Promise.resolve([v]),
      getVariableCollectionByIdAsync: () => Promise.resolve(col),
      getVariableByIdAsync: () => Promise.resolve(null),
    },
  }
  const fn = runInNewContext(`${SIMILAR}\n;SIMILAR_TOKENS`, { figma })
  assert.equal((await fn('#627a9c')).advice, 'use-existing')
  assert.equal((await fn('#787878', { mode: 'core' })).advice, 'use-existing')
})

test('SIMILAR_TOKENS: a collection with several modes and no gold is an error, not the core', async () => {
  const col = {
    name: 'velo',
    defaultModeId: 'core',
    modes: [
      { modeId: 'core', name: 'core' },
      { modeId: 'n', name: 'night' },
    ],
  }
  const v = {
    id: 'v',
    resolvedType: 'COLOR',
    name: 'color/primary',
    variableCollectionId: 'c1',
    valuesByMode: { core: rgb('#787878'), n: rgb('#000000') },
  }
  const figma = {
    variables: {
      getLocalVariablesAsync: () => Promise.resolve([v]),
      getVariableCollectionByIdAsync: () => Promise.resolve(col),
      getVariableByIdAsync: () => Promise.resolve(null),
    },
  }
  const fn = runInNewContext(`${SIMILAR}\n;SIMILAR_TOKENS`, { figma })
  const r = await fn('#787878')
  assert.match(r.error, /no mode "gold" in velo/)
  assert.equal(r.exact, undefined)
})

test('F2C_INSPECT: a variable value in the mode of the nearest node with an explicit mode', async () => {
  const INSPECT = script('inspect.figma.js')
  const col = {
    id: 'c1',
    name: 'velo',
    defaultModeId: 'core',
    modes: [
      { modeId: 'core', name: 'core' },
      { modeId: 'g', name: 'gold' },
    ],
  }
  const v = {
    id: 'v',
    resolvedType: 'COLOR',
    name: 'color/primary',
    variableCollectionId: 'c1',
    valuesByMode: { core: rgb('#787878'), g: rgb('#627a9c') },
  }
  const pageNode = { type: 'PAGE', name: 'Эксперименты · x', explicitVariableModes: {} }
  /** @type {any} */
  const sectionNode = {
    type: 'SECTION',
    name: 'S',
    parent: pageNode,
    explicitVariableModes: { c1: 'g' },
  }
  /** @type {any} */
  const leaf = {
    id: '1:2',
    type: 'RECTANGLE',
    name: 'Box',
    parent: sectionNode,
    visible: true,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
    fills: [{ type: 'SOLID', color: rgb('#627a9c'), boundVariables: { color: { id: 'v' } } }],
    explicitVariableModes: {},
  }
  const figma = {
    mixed: Symbol('mixed'),
    getNodeByIdAsync: () => Promise.resolve(leaf),
    getStyleByIdAsync: () => Promise.resolve(null),
    variables: {
      getVariableByIdAsync: () => Promise.resolve(v),
      getVariableCollectionByIdAsync: () => Promise.resolve(col),
    },
  }
  const fn = runInNewContext(`${INSPECT}\n;F2C_INSPECT`, { figma, Object, JSON, Math })
  const r = await fn('1:2')
  assert.deepEqual(
    {
      mode: r.variables['velo/color/primary'].mode,
      value: r.variables['velo/color/primary'].value,
    },
    { mode: 'gold', value: '#627a9c' },
  )
  sectionNode.explicitVariableModes = {}
  const r2 = await runInNewContext(`${INSPECT}\n;F2C_INSPECT`, { figma, Object, JSON, Math })('1:2')
  assert.equal(r2.variables['velo/color/primary'].mode, 'core')
  // Figma's resolved mode comes first (an instance can take gold from its main component)
  leaf.resolvedVariableModes = { c1: 'g' }
  const r3 = await runInNewContext(`${INSPECT}\n;F2C_INSPECT`, { figma, Object, JSON, Math })('1:2')
  assert.equal(r3.variables['velo/color/primary'].mode, 'gold')
})

test('DESIGNER.startExperiment: the copy keeps the mode its source showed (gold from the sheet)', async () => {
  const LIB = script('designer-lib.figma.js')
  const col = { id: 'c1', name: 'velo' }
  /** @returns {any} */
  const mkNode = (type, name, extra = {}) => ({
    type,
    name,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    children: [],
    parent: null,
    data: {},
    explicitVariableModes: {},
    getPluginData(k) {
      return this.data[k] || ''
    },
    setPluginData(k, v) {
      this.data[k] = v
    },
    getPluginDataKeys() {
      return Object.keys(this.data)
    },
    appendChild(c) {
      c.parent = this
      this.children.push(c)
    },
    setExplicitVariableModeForCollection(c, m) {
      this.explicitVariableModes = { ...this.explicitVariableModes, [c.id]: m }
    },
    resizeWithoutConstraints() {},
    ...extra,
  })
  const front = mkNode('PAGE', 'Gold · Приложение')
  const sheet = mkNode('SECTION', 'Legacy screen / user.dashboard / Dashboard', {
    explicitVariableModes: { c1: 'g' },
  })
  front.appendChild(sheet)
  const frame = mkNode('FRAME', 'Dashboard / Default / 402', { id: 'f1' })
  frame.clone = () => mkNode('FRAME', frame.name)
  sheet.appendChild(frame)
  /** @type {any} */
  const docRoot = { type: 'DOCUMENT', children: [front] }
  front.parent = docRoot
  const figma = {
    root: docRoot,
    loadAllPagesAsync: () => Promise.resolve(),
    getNodeByIdAsync: () => Promise.resolve(frame),
    createPage: () => {
      const p = mkNode('PAGE', '', { loadAsync: () => Promise.resolve() })
      docRoot.children.push(p)
      return p
    },
    createSection: () => mkNode('SECTION', ''),
    saveVersionHistoryAsync: () => Promise.resolve(),
    variables: { getVariableCollectionByIdAsync: () => Promise.resolve(col) },
  }
  const DESIGNER = runInNewContext(`${LIB}\n;DESIGNER`, { figma, Object, JSON, Math, Date })
  const r = await DESIGNER.startExperiment('Тест', 'f1')
  const page = docRoot.children.find((/** @type {any} */ p) => p.name === 'Эксперименты · Тест')
  const copy = page.children[0].children[0]
  assert.equal(r.created.length, 1)
  assert.deepEqual(copy.explicitVariableModes, { c1: 'g' })
  assert.equal(DESIGNER.version > 2026112400, true)
})

test('DESIGNER.fix: assigns the text styles H-05 accepts and refuses any other', async () => {
  const LIB = script('designer-lib.figma.js')
  /** @param {string} textStyle */
  const run = async (textStyle) => {
    const page = new Node('PAGE', 'Эксперименты · Тест')
    /** @type {any} */ const pageData = page
    pageData.setPluginData = (k, v) => (page.data[k] = v)
    /** @type {any} */
    const text = page.appendChild(new Node('TEXT', 'title'))
    let applied = null
    text.setTextStyleIdAsync = (id) => Promise.resolve(void (applied = id))
    const figma = {
      getNodeByIdAsync: () => Promise.resolve(text),
      getLocalTextStylesAsync: () =>
        Promise.resolve([{ id: 'S:1', name: textStyle, fontName: { family: 'X', style: 'Y' } }]),
      loadFontAsync: () => Promise.resolve(),
      saveVersionHistoryAsync: () => Promise.resolve(),
    }
    const DESIGNER = runInNewContext(`${LIB}\n;DESIGNER`, { figma, Object, JSON, Date })
    await DESIGNER.fix([{ id: text.id, textStyle }])
    return applied
  }
  for (const style of [
    'velo/fs-16',
    'gold/app/text/fs-16/lh 24 · Regular',
    'goodo/app/text/Body 16',
  ]) {
    await assert.doesNotReject(run(style), style)
    assert.equal(await run(style), 'S:1', style)
  }
  for (const style of ['goodo/text/Body 16', 'gold/text/fs-16', 'doc/body']) {
    await assert.rejects(run(style), /only the text styles of H-05/, style)
  }
})
