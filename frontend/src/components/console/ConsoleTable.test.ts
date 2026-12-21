import { createTestI18n } from '@/locales/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, type App, type Component } from 'vue'
import ConsoleTable from '@/components/console/ConsoleTable.vue'

const columns = [
  { key: 'name', label: 'Name' },
  { key: 'count', label: 'Count', width: 80, align: 'end' as const },
]
const rows = [
  { id: 'a', name: 'Alpha', count: 3 },
  { id: 'b', name: 'Beta', count: 0 },
]

let app: App | null = null
let root: HTMLElement | null = null

function mount(props: Record<string, unknown>, slots: Record<string, unknown> = {}): HTMLElement {
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp({ render: () => h(ConsoleTable as Component, props, slots) }).use(
    createTestI18n(),
  )
  app.mount(root)
  return root
}

function rowEls(): HTMLElement[] {
  return Array.from(root?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]') ?? [])
}

afterEach(() => {
  app?.unmount()
  root?.remove()
})

describe('ConsoleTable', () => {
  it('shows a header and one row per item, the field as text by default', () => {
    const el = mount({ columns, rows })

    expect(
      Array.from(el.querySelectorAll('[role="columnheader"]')).map((c) => c.textContent?.trim()),
    ).toEqual(['Name', 'Count'])
    expect(
      rowEls().map((r) =>
        Array.from(r.querySelectorAll('[role="cell"]')).map((c) => c.textContent?.trim()),
      ),
    ).toEqual([
      ['Alpha', '3'],
      ['Beta', '0'],
    ])
  })

  it('fills a cell through its cell-<key> slot', () => {
    mount(
      { columns, rows },
      { 'cell-name': ({ row }: { row: { name: string } }) => h('b', row.name.toUpperCase()) },
    )

    expect(rowEls()[0]?.querySelector('b')?.textContent).toBe('ALPHA')
  })

  it('makes clickable rows focusable controls that emit row-click', () => {
    const onRowClick = vi.fn()
    mount({ columns, rows, clickable: true, onRowClick })

    rowEls()[1]?.click()
    rowEls()[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))

    expect(onRowClick.mock.calls.map(([row]) => (row as { id: string }).id)).toEqual(['b', 'a'])
    expect(rowEls()[0]?.getAttribute('tabindex')).toBe('0')
  })

  it('leaves rows inert unless clickable', () => {
    const onRowClick = vi.fn()
    mount({ columns, rows, onRowClick })

    rowEls()[0]?.click()

    expect(rowEls()[0]?.getAttribute('tabindex')).toBeNull()
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('marks a secondary column in the header and in every row, for the narrow-window rule', () => {
    const el = mount({
      columns: [
        { key: 'name', label: 'Name' },
        { ...columns[1], secondary: true },
      ],
      rows,
    })

    const secondary = (node: Element | null | undefined) =>
      Array.from(node?.querySelectorAll('.console-table__cell') ?? []).map((c) =>
        c.classList.contains('console-table__cell--secondary'),
      )
    expect(secondary(el.querySelector('[role="row"]'))).toEqual([false, true])
    expect(rowEls().map((r) => secondary(r))).toEqual([
      [false, true],
      [false, true],
    ])
  })

  it('marks a wide column in the header and in every row, for the wide-window rule', () => {
    const el = mount({
      columns: [
        { key: 'name', label: 'Name' },
        { ...columns[1], secondary: true, wide: true },
      ],
      rows,
    })

    const wide = (node: Element | null | undefined) =>
      Array.from(node?.querySelectorAll('.console-table__cell') ?? []).map((c) =>
        c.classList.contains('console-table__cell--wide'),
      )
    expect(wide(el.querySelector('[role="row"]'))).toEqual([false, true])
    expect(rowEls().map((r) => wide(r))).toEqual([
      [false, true],
      [false, true],
    ])
  })

  it('gives a column without a width its share of the free space; a width wins', () => {
    const el = mount({
      columns: [
        { key: 'name', label: 'Name', grow: 2 },
        { key: 'id', label: 'Id' },
        { ...columns[1], grow: 3 },
      ],
      rows,
    })

    const flex = Array.from(el.querySelectorAll<HTMLElement>('[role="columnheader"]')).map(
      (c) => c.style.flex,
    )
    expect(flex).toEqual(['2 1 0px', '', '0 0 80px'])
  })

  it('marks the selected row', () => {
    mount({ columns, rows, selected: 'b' })

    expect(rowEls().map((r) => r.classList.contains('console-table__row--selected'))).toEqual([
      false,
      true,
    ])
  })

  it('puts the totals row under the rows: the same cells, never a control', () => {
    const onRowClick = vi.fn()
    const el = mount(
      { columns, rows, clickable: true, onRowClick, footer: { id: 't', name: 'Total', count: 9 } },
      { 'cell-name': ({ row }: { row: { name: string } }) => h('b', row.name) },
    )
    const footer = el.querySelector<HTMLElement>('[data-testid="console-table-footer"]')

    footer?.click()
    footer?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))

    expect(
      Array.from(footer?.querySelectorAll('[role="cell"]') ?? []).map((c) => c.textContent?.trim()),
    ).toEqual(['Total', '9'])
    expect(footer?.querySelector('b')?.textContent).toBe('Total')
    expect(footer?.getAttribute('tabindex')).toBeNull()
    expect(onRowClick).not.toHaveBeenCalled()
    expect(rowEls()).toHaveLength(2)
  })

  it('shows no totals row without rows', () => {
    const el = mount({ columns, rows: [], footer: { id: 't', name: 'Total', count: 0 } })

    expect(el.querySelector('[data-testid="console-table-footer"]')).toBeNull()
  })

  it('shows the empty slot when there are no rows', () => {
    const el = mount({ columns, rows: [] }, { empty: () => 'Nothing yet' })

    expect(el.querySelector('.console-table__empty')?.textContent?.trim()).toBe('Nothing yet')
  })
})
