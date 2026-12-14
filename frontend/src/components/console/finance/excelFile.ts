// =============================================================================
// VELO Frontend -- an .xlsx file of one sheet (FE-419)
// =============================================================================
//
// The cells of the finance files and the one writer. A figure goes in as a
// number or a date with a format, not as the words the screen shows: the file
// is loaded into an accounting program, which must read an amount as an amount.
// A cell of text stays text -- a name that starts with "=" is not a formula.
//
// The library that writes the file is loaded on the click (a chunk of its own).
// It compresses a large sheet in a worker made from a blob: URL; a write that
// does not answer fails instead of holding the button (see inTime).
// =============================================================================

import { DateTime } from 'luxon'
import type { Cell } from 'write-excel-file/browser'
import { minorDigits } from '@/components/console/finance/reportFormat'
import { getLocale } from '@/locales'
import { downloadFile } from '@/platform/download'

/** A cell with a figure, a date, or text that is set apart. */
export interface ExcelValue {
  value: string | number | Date
  /** An Excel number format ("#,##0"). */
  format?: string
  bold?: boolean
  /** Steps to the right: a line under another one. */
  indent?: number
}

/** One cell; a string is plain text, null an empty one. */
export type ExcelCell = ExcelValue | string | null

/** A file of one sheet. */
export interface ExcelSheet {
  /** The file's name without the extension. */
  name: string
  /** The sheet's tab. */
  title: string
  /** Column widths, in characters. */
  widths: number[]
  rows: ExcelCell[][]
}

/** A cell of a header. */
export function headerCell(label: string): ExcelValue {
  return { value: label, bold: true }
}

/** The lines under a table, after an empty row; an empty note takes no line. */
export function noteRows(notes: readonly string[]): ExcelCell[][] {
  return [[], ...notes.filter(Boolean).map((note) => [note])]
}

/** A whole number. */
export function countCell(count: number): ExcelValue {
  return { value: count, format: '#,##0' }
}

/**
 * An amount in minor units, with the currency sign on the side the locale puts
 * it and the currency's decimals only when there are minor units -- as the
 * screens write it.
 *
 * @param cents - minor units of `currency`
 * @param currency - ISO 4217 code, from the data
 */
export function moneyCell(
  cents: number,
  currency: string,
  locale: string = getLocale(),
): ExcelValue {
  const parts = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
  }).formatToParts(1)
  const sign = parts.findIndex((part) => part.type === 'currency')
  const symbol = `"${parts[sign]?.value ?? currency}"`
  const decimals = minorDigits(currency)
  const unit = 10 ** decimals
  const number = cents % unit === 0 ? '#,##0' : `#,##0.${'0'.repeat(decimals)}`
  const signFirst = sign < parts.findIndex((part) => part.type === 'integer')
  return { value: cents / unit, format: signFirst ? `${symbol}${number}` : `${number} ${symbol}` }
}

/** A share in whole percent: "37%". */
export function shareCell(percent: number): ExcelValue {
  return { value: percent / 100, format: '0%' }
}

/** A change in whole percent with its sign: "+18%", "-4%", "0%". */
export function changeCell(percent: number): ExcelValue {
  return { value: percent / 100, format: '+0%;-0%;0%' }
}

/**
 * The calendar day of a moment, as a date the file can sort and count by.
 *
 * @param isoString - a moment, or a plain `YYYY-MM-DD`
 * @param timeZone - the IANA zone the day is read in; the runtime's own when undefined
 */
export function dayCell(
  isoString: string,
  timeZone: string | undefined,
  locale: string = getLocale(),
): ExcelValue {
  const { year, month, day } = DateTime.fromISO(
    isoString,
    timeZone === undefined ? {} : { zone: timeZone },
  )
  const parts = new Intl.DateTimeFormat(locale).formatToParts(0)
  const at = (type: 'day' | 'month'): number => parts.findIndex((part) => part.type === type)
  return {
    // The writer reads a Date as UTC: midnight UTC is the day itself.
    value: new Date(Date.UTC(year, month - 1, day)),
    format: at('month') < at('day') ? 'mm/dd/yyyy' : 'dd.mm.yyyy',
  }
}

/** A file name without the characters a file system refuses. */
export function safeFileName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Excel's limit for a sheet's tab. */
const TITLE_LIMIT = 31

/** A sheet tab Excel accepts: no `[ ] : * ? / \`, 31 characters at most, never empty. */
export function safeSheetTitle(title: string): string {
  // Excel refuses an apostrophe at either end of a tab.
  const clean = safeFileName(title.replace(/[[\]]/g, ' ')).replace(/^'+/, '')
  let cut = ''
  // By code point: a cut in the middle of an emoji would leave half of it.
  for (const char of clean) {
    if (cut.length + char.length > TITLE_LIMIT) break
    cut += char
  }
  return cut.replace(/['\s]+$/, '') || 'Sheet1'
}

function toLibraryCell(cell: ExcelCell): Cell {
  if (cell === null || typeof cell === 'string') return cell
  const { value, format, bold, indent } = cell
  return {
    value,
    ...(format === undefined ? {} : { format }),
    ...(bold ? { fontWeight: 'bold' as const } : {}),
    // Excel applies an indent only to a cell whose side is named.
    ...(indent ? { indent, align: 'left' as const } : {}),
  }
}

/** Far longer than writing any finance file takes. */
const WRITE_TIMEOUT_MS = 20_000

/**
 * The write, or a failure once it is late. A Content-Security-Policy that
 * refuses a worker from a blob: URL leaves the library's promise unsettled for
 * good: its compressor listens for no error of the worker.
 */
function inTime<T>(writing: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(
      () => reject(new Error('The Excel file was not written in time')),
      WRITE_TIMEOUT_MS,
    )
    writing.then(resolve, reject).finally(() => clearTimeout(late))
  })
}

/** Write the sheet into an .xlsx and save it to the user's downloads. */
export async function saveExcel(sheet: ExcelSheet): Promise<void> {
  const { default: writeExcelFile } = await import('write-excel-file/browser')
  const writing = writeExcelFile(
    sheet.rows.map((row) => row.map(toLibraryCell)),
    {
      sheet: safeSheetTitle(sheet.title),
      columns: sheet.widths.map((width) => ({ width })),
    },
    // Named, or the file carries no font at all and each program picks its own.
    { fontFamily: 'Calibri', fontSize: 11 },
  ).toBlob()
  const blob = await inTime(writing)
  downloadFile(blob, `${safeFileName(sheet.name)}.xlsx`)
}
