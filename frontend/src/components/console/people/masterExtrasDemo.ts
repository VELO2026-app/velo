// =============================================================================
// VELO Frontend -- invented figures of a master in the demo build (FE-369)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminMasterExtras.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: it owns every count and sum. Sessions, payouts and actions are
// invented; the rate is the one the master's rate card holds
// (financeCompaniesDemo.ts), so a change there moves the sums. The people of
// the actions are the invented admin team. Delete this file when the API ships.
// =============================================================================

import { INSTANCE } from '@/platform/instance'
import { DateTime } from 'luxon'
import type { AuditEntry, AuditPage } from '@/api/adminAccess'
import type {
  MasterMoney,
  MasterMonth,
  MasterPayout,
  MasterRates,
  MasterRef,
  MasterSessions,
} from '@/api/adminMasterExtras'
import { DEMO_EXTRA, seedOf } from '@/components/console/demo/demoData'
import { demoPriced } from '@/components/console/finance/financeCompaniesDemo'
import { demoRoles, demoTeam } from '@/components/console/settings/adminAccessDemo'

/** How many months a master's money goes back, this one included. */
const MONTHS = 6

const iso = (date: DateTime): string => date.toFormat('yyyy-MM-dd')

const monthStart = (back: number): DateTime =>
  DateTime.utc().startOf('month').minus({ months: back })

/**
 * Sessions of the month `back` months ago. Only an admitted master holds any; a
 * revoked one held them until this month.
 */
function sessionsOf(master: MasterRef, back: number): number | null {
  if (master.master_status === 'suspended' && back === 0) return 0
  if (master.master_status !== 'verified' && master.master_status !== 'suspended') return null
  return 6 + ((seedOf(`${DEMO_EXTRA}${master.id}`) + back * 5) % 23)
}

/** Sessions of this month and the one before. */
export function demoMasterSessions(masters: readonly MasterRef[]): MasterSessions {
  return {
    month: monthStart(0).toFormat('yyyy-MM'),
    items: Object.fromEntries(
      masters.map((m) => [m.id, { current: sessionsOf(m, 0), previous: sessionsOf(m, 1) }]),
    ),
  }
}

/** The rate that holds today; a master who is not admitted now has none. */
export function demoMasterRates(masters: readonly MasterRef[]): MasterRates {
  return {
    currency: INSTANCE.currency,
    items: Object.fromEntries(
      masters.map((m) => [
        m.id,
        m.master_status === 'verified'
          ? (demoPriced({ kind: 'master', id: m.id }).current?.amount_cents ?? null)
          : null,
      ]),
    ),
  }
}

/** The rate in force on a day, by the history of the master's rate card. */
function rateOn(masterId: string, day: string): number | null {
  const { history } = demoPriced({ kind: 'master', id: masterId })
  return history.find((period) => period.effective_from <= day)?.amount_cents ?? null
}

/** The months and payouts; a month is paid on the 2nd of the next one. */
export function demoMasterMoney(master: MasterRef): MasterMoney {
  const today = DateTime.utc()
  const months: MasterMonth[] = []
  const payouts: MasterPayout[] = []
  for (let back = 0; back < MONTHS; back += 1) {
    const sessions = sessionsOf(master, back)
    if (sessions === null) continue
    const start = monthStart(back)
    const month = start.toFormat('yyyy-MM')
    const rate = rateOn(master.id, iso(back === 0 ? today : start.endOf('month')))
    const accrued = sessions * (rate ?? 0)
    months.push({ month, sessions, rate_cents: rate, accrued_cents: accrued })
    const paidOn = start.plus({ months: 1, days: 1 })
    if (back > 0 && paidOn <= today)
      payouts.push({
        id: `${DEMO_EXTRA}payout-${master.id}-${month}`,
        paid_on: iso(paidOn),
        month,
        amount_cents: accrued,
      })
  }
  return {
    currency: INSTANCE.currency,
    months,
    payouts,
    paid_total_cents: payouts.reduce((sum, payout) => sum + payout.amount_cents, 0),
  }
}

/** A member of the invented team as the author of an entry. */
function actor(index: number): AuditEntry['actor'] {
  const team = demoTeam()
  const member = team[index % team.length] as (typeof team)[number]
  const role = demoRoles().find((r) => r.id === member.role_id)
  return { user_id: member.user_id, name: member.name, role_name: role?.name ?? '' }
}

/** The actions on one master: the verification, the rate and the payouts. */
export function demoMasterHistory(
  master: MasterRef & { name: string },
  money: boolean,
  limit: number,
  offset: number,
): AuditPage {
  // An application that was never admitted has had no action yet.
  if (sessionsOf(master, 1) === null) return { items: [], total: 0 }
  const entry = (
    id: string,
    at: DateTime,
    by: number,
    module: AuditEntry['module'],
    action: string,
    object: string,
  ): AuditEntry => ({
    id: `${DEMO_EXTRA}history-${master.id}-${id}`,
    at: at.toISO() as string,
    actor: actor(by),
    module,
    action,
    object,
  })
  const admitted = monthStart(MONTHS - 1).plus({ days: 2, hours: 11 })
  const items = [entry('verified', admitted, 1, 'masters', 'profile_verified', master.name)]
  if (money) {
    items.push(
      entry('rate', admitted.plus({ hours: 1 }), 0, 'finance', 'rate_changed', master.name),
      ...demoMasterMoney(master).payouts.map((payout, i) =>
        entry(
          `payout-${payout.month}`,
          DateTime.fromISO(payout.paid_on, { zone: 'utc' }).plus({ hours: 10 }),
          4,
          'finance',
          'withdrawal_approved',
          `№ W-${100 + MONTHS - i}`,
        ),
      ),
    )
  }
  items.sort((a, b) => b.at.localeCompare(a.at))
  return { items: items.slice(offset, offset + limit), total: items.length }
}
