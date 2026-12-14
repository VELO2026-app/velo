// =============================================================================
// VELO Frontend -- the .xlsx writer (FE-419)
// =============================================================================
//
// The one test that runs the real library: the downloaded bytes are unzipped
// and read. What a finance file holds is financeSheets.test.ts.
// =============================================================================

import { inflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  dayCell,
  moneyCell,
  noteRows,
  safeSheetTitle,
  saveExcel,
  type ExcelSheet,
} from '@/components/console/finance/excelFile'

/** The entries of a ZIP, read from its central directory. */
function unzip(zip: Buffer): Record<string, string> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let at = zip.readUInt32LE(end + 16)
  const files: Record<string, string> = {}
  for (let entry = 0; entry < zip.readUInt16LE(end + 10); entry++) {
    const method = zip.readUInt16LE(at + 10)
    const size = zip.readUInt32LE(at + 20)
    const nameLength = zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const data = zip.subarray(from, from + size)
    files[name] = (method === 8 ? inflateRawSync(data) : data).toString('utf8')
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return files
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('moneyCell', () => {
  it.each([
    ['two decimals with a rest', 1_050, 'EUR', 10.5, '"€"#,##0.00'],
    ['two decimals, a round amount', 1_000, 'EUR', 10, '"€"#,##0'],
    ['no minor unit (yen)', 1_500, 'JPY', 1500, '"¥"#,##0'],
    ['three decimals (Kuwaiti dinar)', 1_500, 'KWD', 1.5, '"KWD"#,##0.000'],
  ])('writes %s', (_name, cents, currency, value, format) => {
    expect(moneyCell(cents, currency, 'en')).toEqual({ value, format })
  })
})

describe('saveExcel', () => {
  it('downloads an .xlsx with figures as numbers and text that stays text', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let blob: Blob | undefined
    vi.spyOn(URL, 'createObjectURL').mockImplementation((made) => {
      blob = made as Blob
      return 'blob:file'
    })
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const clicked: { href: string; download: string }[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ href: this.href, download: this.download })
    })
    const sheet: ExcelSheet = {
      name: 'Report: 2026/11',
      title: 'Report [11]',
      widths: [30, 12, 12],
      rows: [
        // A name from the data that a spreadsheet must not run.
        ['=1+1', moneyCell(1234_50, 'UAH', 'uk'), dayCell('2026-11-14', 'UTC', 'uk')],
        [{ value: 'under the line above', indent: 1 }],
      ],
    }

    await saveExcel(sheet)

    expect(clicked).toEqual([{ href: 'blob:file', download: 'Report 2026 11.xlsx' }])
    expect(document.querySelector('a[download]')).toBeNull()
    if (!blob) throw new Error('no file was made')
    expect(blob.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    const files = unzip(Buffer.from(await blob.arrayBuffer()))
    const cells = files['xl/worksheets/sheet1.xml'] ?? ''
    expect(cells).toContain('<v>1234.5</v>')
    // The serial number of 14.11.2026.
    expect(cells).toContain('<v>46340</v>')
    expect(cells).not.toContain('<f>')
    expect(files['xl/sharedStrings.xml']).toContain('=1+1')
    expect(files['xl/workbook.xml']).toContain('name="Report 11"')
    expect(files['xl/styles.xml']).toContain('#,##0.00 &quot;₴&quot;')
    expect(files['xl/styles.xml']).toContain('<name val="Calibri"/>')
    expect(files['xl/styles.xml']).toMatch(/<alignment (?=[^>]*horizontal="left")[^>]*indent="1"/)

    expect(revoke).not.toHaveBeenCalled()
    // Only the revoke waits: the write's own deadline went with the write.
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(revoke).toHaveBeenCalledWith('blob:file')
  })

  it('gives up on a writer that never answers, and saves nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let asked = (): void => {}
    const writing = new Promise<void>((resolve) => (asked = resolve))
    // What a policy that refuses the compressor's blob: worker leaves behind.
    vi.doMock('write-excel-file/browser', () => ({
      default: () => ({
        toBlob: () => {
          asked()
          return new Promise<Blob>(() => {})
        },
      }),
    }))
    const made = vi.spyOn(URL, 'createObjectURL')
    const failure = vi.fn()

    void saveExcel({ name: 'a', title: 'a', widths: [], rows: [] }).catch(failure)
    await writing
    await vi.advanceTimersByTimeAsync(19_999)
    expect(failure).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(failure).toHaveBeenCalledWith(new Error('The Excel file was not written in time'))
    expect(made).not.toHaveBeenCalled()
    vi.doUnmock('write-excel-file/browser')
  })
})

describe('the cells', () => {
  it('writes money with the sign where the locale puts it, minor units only when there are', () => {
    expect(moneyCell(736_800_00, 'UAH', 'uk')).toEqual({ value: 736_800, format: '#,##0 "₴"' })
    expect(moneyCell(-12_50, 'USD', 'en')).toEqual({ value: -12.5, format: '"$"#,##0.00' })
  })

  it('leaves no line for an empty note', () => {
    expect(noteRows(['period', '', 'issued'])).toEqual([[], ['period'], ['issued']])
  })

  it("reads a moment's day in the zone and orders it as the locale does", () => {
    // 22:30 UTC on the 14th is already the 15th in Kyiv.
    const cell = dayCell('2026-11-14T22:30:00Z', 'Europe/Kyiv', 'en')

    expect(cell).toEqual({ value: new Date('2026-11-15T00:00:00Z'), format: 'mm/dd/yyyy' })
  })

  it('cuts a sheet title to what Excel accepts, by whole characters', () => {
    expect(safeSheetTitle(`'A/B: ${'x'.repeat(40)}`)).toBe(`A B ${'x'.repeat(27)}`)
    expect(safeSheetTitle(`${'x'.repeat(30)}😀`)).toBe('x'.repeat(30))
    expect(safeSheetTitle('[]')).toBe('Sheet1')
  })
})
