// =============================================================================
// VELO Frontend -- what the finance Excel files hold (FE-419)
// =============================================================================
//
// Each file against the answer it is built from: the screen's headers, its rows
// and states, the figures as they came. The totals in the fixtures are not the
// sum of the rows on purpose. How a cell is written is excelFile.test.ts; that
// the buttons save these files is in the panels' tests.
// =============================================================================

import { describe, expect, it } from 'vitest'
import type { ExcelCell, ExcelSheet } from '@/components/console/finance/excelFile'
import {
  accrualsSheet,
  invoiceSheet,
  invoicesSheet,
  reportSheet,
} from '@/components/console/finance/financeSheets'
import type {
  Accruals,
  CompanyInvoiceDetail,
  CompanyInvoiceRow,
  CompanyInvoices,
  MonthReport,
} from '@/api/types'

/** The rows as their values; money as "1234.5 zł", so a number and a word cannot be confused. */
function values(sheet: ExcelSheet): unknown[][] {
  const plain = (cell: ExcelCell): unknown => {
    if (cell === null || typeof cell === 'string') return cell?.replace(/\s+/g, ' ') ?? null
    if (cell.value instanceof Date) return cell.value.toISOString().slice(0, 10)
    if (cell.format?.includes('zł')) return `${cell.value} zł`
    if (cell.format?.includes('%')) return `${cell.value}%`
    return cell.value
  }
  return sheet.rows.map((row) => row.map(plain))
}

const report: MonthReport = {
  month: '2026-11',
  currency: 'PLN',
  segments: [
    {
      segment: 'b2b',
      sessions: 11,
      events: 2,
      revenue_cents: 100_00,
      share_pct: 37,
      change_pct: 18,
      service_kinds: [],
    },
    {
      segment: 'b2c',
      sessions: 22,
      events: 0,
      revenue_cents: 200_00,
      share_pct: 63,
      change_pct: null,
      service_kinds: [
        {
          service_kind: 'webinar',
          label: 'Вебинары',
          sessions: 5,
          revenue_cents: 50_50,
          share_pct: null,
          change_pct: -4,
        },
      ],
    },
  ],
  revenue_cents: 999_00,
  revenue_change_pct: 12,
  billable_sessions: 77,
  late_cancel_and_no_show_sessions: 2,
  companies_without_price: 1,
  master_costs_cents: 400_00,
  masters_without_rate: 0,
  master_costs_share_pct: 57,
  margin_cents: 111_00,
  margin_share_pct: 43,
  margin_change_pct: 15,
  series: [],
}

describe('reportSheet', () => {
  it('writes the table of the screen, then the month and what it is missing', () => {
    const sheet = reportSheet(report)

    expect(sheet.name).toBe('Отчёт за месяц 2026-11')
    expect(values(sheet)).toEqual([
      ['Статья', 'Сессий', 'Выручка', 'Доля', 'К октябрю'],
      ['Компании (B2B) · 2 мероприятия', 11, '100 zł', '0.37%', '0.18%'],
      ['Частные клиенты (B2C)', 22, '200 zł', '0.63%', '—'],
      ['Вебинары', 5, '50.5 zł', '—', '-0.04%'],
      ['Итого выручка', 77, '999 zł', null, '0.12%'],
      ['Расходы на мастеров', null, '-400 zł', null, null],
      ['Маржа', null, '111 zł', null, '0.15%'],
      [],
      ['Ноябрь 2026'],
      ['Без цены: 1 компания. Выручка неполная.'],
    ])
    expect(sheet.rows[3]?.[0]).toMatchObject({ indent: 1 })
  })

  it('writes no fees as zero, not as a negative zero', () => {
    const sheet = reportSheet({ ...report, master_costs_cents: 0 })

    expect(sheet.rows[5]?.[2]).toMatchObject({ value: 0 })
  })

  it('says an empty month is empty', () => {
    const sheet = reportSheet({
      ...report,
      segments: [],
      revenue_cents: 0,
      billable_sessions: 0,
      master_costs_cents: 0,
      companies_without_price: 0,
    })

    expect(values(sheet).slice(1, 3)).toEqual([['За этот месяц нет оплачиваемых сессий'], []])
  })
})

function company(over: Partial<CompanyInvoiceRow>): CompanyInvoiceRow {
  return {
    company_id: 'id',
    company_name: 'Acme',
    sessions: 3,
    events: 0,
    price_state: 'single',
    unit_price_cents: 40_00,
    events_amount_cents: 0,
    amount_cents: 120_00,
    status: 'due',
    issued_at: null,
    changed_since_issue: false,
    ...over,
  }
}

const invoices: CompanyInvoices = {
  month: '2026-11',
  half: 2,
  period_start: '2026-11-16',
  period_end: '2026-11-30',
  currency: 'PLN',
  items: [
    company({ status: 'open' }),
    company({ company_name: 'Mixed', price_state: 'mixed', unit_price_cents: null }),
    company({
      company_name: 'No price',
      price_state: 'missing',
      unit_price_cents: null,
      amount_cents: null,
    }),
    company({
      company_name: null,
      sessions: 0,
      events: 1,
      price_state: 'events',
      unit_price_cents: null,
      status: 'issued',
    }),
  ],
  total_sessions: 50,
  total_events: 5,
  total_amount_cents: 999_00,
  companies_without_price: 1,
}

describe('invoicesSheet', () => {
  it('writes every company by its name alone, with its states, the totals and the period', () => {
    const sheet = invoicesSheet(invoices)

    expect(sheet.name).toBe('К выставлению 2026-11 16-30')
    expect(values(sheet)).toEqual([
      ['Компания', 'Сессий', 'Мероприятий', 'Цена', 'Сумма', 'Статус'],
      ['Acme', 3, 0, '40 zł', '120 zł', 'Период идёт'],
      ['Mixed', 3, 0, 'разные', '120 zł', 'К выставлению'],
      ['No price', 3, 0, 'не задана', '—', 'К выставлению'],
      ['Удалённая компания', 0, 1, '—', '120 zł', 'Выставлен'],
      ['Итого', 50, 5, null, '999 zł', null],
      [],
      ['16–30 ноября'],
      ['Без цены: 1 компания, её сумма не входит в итог'],
    ])
  })

  it('says an empty period is empty, with no totals', () => {
    const sheet = invoicesSheet({ ...invoices, items: [], companies_without_price: 0 })

    expect(values(sheet).slice(1)).toEqual([
      ['За этот период нет оплачиваемых сессий и мероприятий'],
      [],
      ['16–30 ноября'],
    ])
  })
})

const invoice: CompanyInvoiceDetail = {
  ...company({ events: 1, price_state: 'single', amount_cents: 999_00, changed_since_issue: true }),
  // 23:30 UTC on the 1st is the 2nd in Kyiv.
  issued_at: '2026-12-01T23:30:00Z',
  events_amount_cents: 900_00,
  month: '2026-11',
  half: 1,
  period_start: '2026-11-01',
  period_end: '2026-11-15',
  currency: 'PLN',
  counts: { attended: 2, late_cancel: 1, no_show: 0 },
  lines: [
    {
      booking_id: 'b1',
      practice_id: 'p1',
      practice_title: 'Consultation',
      // The 5th in the admin's Kyiv; the instance counts it to the 4th.
      scheduled_at: '2026-11-04T23:30:00Z',
      session_date: '2026-11-04',
      member_name: 'Anna',
      outcome: 'attended',
      price_cents: 40_00,
    },
    {
      booking_id: 'b2',
      practice_id: 'p2',
      practice_title: 'Group',
      scheduled_at: '2026-11-10T09:00:00Z',
      session_date: '2026-11-10',
      member_name: 'Boris',
      outcome: 'late_cancel',
      price_cents: null,
    },
  ],
  event_lines: [
    {
      practice_id: 'e1',
      practice_title: 'Team day',
      scheduled_at: '2026-11-12T10:00:00Z',
      session_date: '2026-11-12',
      service_kind: 'training',
      master_name: 'Olha',
      price_cents: 900_00,
    },
  ],
}

describe('invoiceSheet', () => {
  it("writes the events, then the sessions in the card's column order, the sum and the notes", () => {
    const sheet = invoiceSheet(invoice, 'Acme', 'Europe/Kyiv')

    expect(sheet.name).toBe('Acme 2026-11 01-15')
    expect(values(sheet)).toEqual([
      ['Дата', 'Мероприятие', 'Мастер', 'Цена'],
      ['2026-11-12', 'Team day', 'Olha', '900 zł'],
      [],
      ['Дата', 'Сотрудник', 'Сессия', 'Цена', 'Итог'],
      ['2026-11-04', 'Anna', 'Consultation', '40 zł', 'Проведена'],
      ['2026-11-10', 'Boris', 'Group', 'не задана', 'Поздняя отмена'],
      [],
      ['Итого', null, null, '999 zł'],
      [],
      ['Acme · 1–15 ноября'],
      ['Сессии всех итогов: фильтр экрана к файлу не применяется'],
      ['3 сессии × 40 zł + 1 мероприятие на 900 zł'],
      ['Отмечен выставленным 02.12.2026'],
      ['Состав или сумма изменились после отметки'],
    ])
  })

  it('has no table of events without them, and says there is no session', () => {
    const sheet = invoiceSheet(
      { ...invoice, events: 0, lines: [], event_lines: [] },
      'Acme',
      'Europe/Kyiv',
    )

    expect(values(sheet).slice(0, 3)).toEqual([
      ['Дата', 'Сотрудник', 'Сессия', 'Цена', 'Итог'],
      ['Таких сессий в этом периоде нет'],
      [],
    ])
  })

  it('has no table of sessions for events alone, and no sum while a price is missing', () => {
    const sheet = invoiceSheet(
      {
        ...invoice,
        sessions: 0,
        price_state: 'missing',
        amount_cents: null,
        issued_at: null,
        changed_since_issue: false,
        lines: [],
        event_lines: invoice.event_lines.map((event) => ({ ...event, price_cents: null })),
      },
      'Acme',
      'Europe/Kyiv',
    )

    expect(values(sheet)).toEqual([
      ['Дата', 'Мероприятие', 'Мастер', 'Цена'],
      ['2026-11-12', 'Team day', 'Olha', 'не задана'],
      [],
      ['Итого', null, null, '—'],
      [],
      ['Acme · 1–15 ноября'],
      ['Не у всех сессий и мероприятий задана цена'],
    ])
  })
})

const accruals: Accruals = {
  month: '2026-11',
  currency: 'PLN',
  items: [
    {
      master_id: 'a',
      name: 'Anna',
      methods: ['Yoga'],
      attended: 10,
      late_cancel_and_no_show: 2,
      payable_sessions: 11,
      events: 1,
      // 11 sessions at 25 and the event at 25: the 300 of the row.
      event_lines: [
        {
          practice_id: 'p1',
          practice_title: 'Webinar',
          scheduled_at: '2026-11-10T12:00:00Z',
          session_date: '2026-11-10',
          service_kind: 'webinar',
          company_id: 'c1',
          company_name: 'Northwind',
          rate_cents: 25_00,
        },
      ],
      rate_state: 'single',
      rate_cents: 25_00,
      accrued_cents: 300_00,
    },
    {
      master_id: 'b',
      name: 'Boris',
      methods: [],
      attended: 1,
      late_cancel_and_no_show: 0,
      payable_sessions: 1,
      events: 0,
      event_lines: [],
      rate_state: 'missing',
      rate_cents: null,
      accrued_cents: null,
    },
  ],
  totals: {
    masters: 38,
    attended: 374,
    late_cancel_and_no_show: 38,
    payable_sessions: 400,
    events: 5,
    accrued_cents: 10_480_00,
    masters_without_rate: 1,
    average_rate_cents: 25_40,
  },
}

describe('accrualsSheet', () => {
  it('writes a row per master, the totals, the company events and who has no rate', () => {
    const sheet = accrualsSheet(accruals)

    expect(sheet.name).toBe('Начисления мастерам 2026-11')
    expect(values(sheet)).toEqual([
      [
        'Мастер',
        'Проведено',
        'Поздние отмены и неявки',
        'К начислению',
        'Мероприятий',
        'Ставка',
        'Начислено',
      ],
      ['Anna', 10, 2, 11, 1, '25 zł', '300 zł'],
      ['Boris', 1, 0, 1, 0, 'не задана', '—'],
      ['Итого · 38 мастеров', 374, 38, 400, 5, null, '10480 zł'],
      [],
      ['Мастер', 'Дата', 'Мероприятие', 'Компания', 'Ставка'],
      ['Anna', '2026-11-10', 'Webinar', 'Northwind', '25 zł'],
      [],
      ['Ноябрь 2026'],
      ['без ставки: 1'],
    ])
  })

  it("lists the events in the masters' order, a zero rate apart from a missing one", () => {
    // Anna's one event, for her at zero and for Boris as another with no rate.
    const lines = accruals.items.flatMap((item) => item.event_lines)
    const sheet = accrualsSheet({
      ...accruals,
      items: accruals.items.map((item, i) => ({
        ...item,
        events: 1,
        event_lines: lines.map((line) =>
          i === 0
            ? { ...line, rate_cents: 0 }
            : { ...line, practice_id: 'p2', practice_title: 'Talk', rate_cents: null },
        ),
      })),
    })

    // Two masters, the totals, a blank row and the events' header come first.
    expect(values(sheet).slice(6, 8)).toEqual([
      ['Anna', '2026-11-10', 'Webinar', 'Northwind', '0 zł'],
      ['Boris', '2026-11-10', 'Talk', 'Northwind', 'не задана'],
    ])
  })

  it('has no table of events in a month without them', () => {
    const sheet = accrualsSheet({
      ...accruals,
      items: accruals.items.map((item) => ({ ...item, events: 0, event_lines: [] })),
    })

    expect(values(sheet).slice(3)).toEqual([
      ['Итого · 38 мастеров', 374, 38, 400, 5, null, '10480 zł'],
      [],
      ['Ноябрь 2026'],
      ['без ставки: 1'],
    ])
  })

  it('says a month without accruals has none', () => {
    const sheet = accrualsSheet({
      ...accruals,
      items: [],
      totals: { ...accruals.totals, masters_without_rate: 0 },
    })

    expect(values(sheet).slice(1)).toEqual([['За этот месяц нет начислений'], [], ['Ноябрь 2026']])
  })
})
