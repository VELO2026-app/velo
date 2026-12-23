// =============================================================================
// VELO Frontend -- what the console shows about a master beyond the API (FE-369)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. The master list and card of the
// design carry facts these functions invent: sessions per month (BE-246,
// BE-249), the money of a master (BE-245, BE-249) and the actions taken on a
// master (BE-253). The types below are the frontend's reading and are not part
// of generated.ts. When the backend ships them, the functions become HTTP
// requests and the screens stay as they are. The practices of a master and the
// invite links are real in every build (api/admin.ts; BE-254, BE-298).
//
// Money is asked for apart from the rest: an admin who may not see it gets no
// request for it. Every amount and sum arrives ready (integer minor units plus
// a currency code); a screen formats it and never adds up.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented figures from a lazy module that a normal build does not contain. A
// normal build never asks.
// =============================================================================

import type { AuditPage } from '@/api/adminAccess'

/** The master the figures are about: who, and in which verification state. */
export interface MasterRef {
  id: string
  master_status: string
}

/** Sessions held in a month and the one before; null -- the master never held any. */
export interface MasterSessionCount {
  current: number | null
  previous: number | null
}

/** Sessions of this month for some masters. */
export interface MasterSessions {
  /** The month, `YYYY-MM`. */
  month: string
  /** By master id. */
  items: Record<string, MasterSessionCount>
}

/** The rate per session of some masters. */
export interface MasterRates {
  /** ISO 4217 code of every rate. */
  currency: string
  /** Minor units by master id; null -- no rate. */
  items: Record<string, number | null>
}

/** One month of a master's work and what it earned. */
export interface MasterMonth {
  /** `YYYY-MM`. */
  month: string
  /** Sessions the master is paid for. */
  sessions: number
  /** The rate, minor units; null -- none. */
  rate_cents: number | null
  accrued_cents: number
}

/** One payout made to a master. */
export interface MasterPayout {
  id: string
  /** The day it was paid, `YYYY-MM-DD`. */
  paid_on: string
  /** The month it pays for, `YYYY-MM`. */
  month: string
  amount_cents: number
}

/** The money of one master. */
export interface MasterMoney {
  /** ISO 4217 code of every amount. */
  currency: string
  /** The latest first; the first is this month. Empty -- never worked. */
  months: MasterMonth[]
  /** The latest first. */
  payouts: MasterPayout[]
  /** Everything ever paid out. */
  paid_total_cents: number
}

/** A normal build has no source. */
function noSource(): never {
  throw new Error('master extras: this build has no data source')
}

/** Sessions of this month and the one before, for each of these masters. */
export async function getMasterSessions(masters: readonly MasterRef[]): Promise<MasterSessions> {
  // The literal guards each import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoMasterSessions } = await import('@/components/console/people/masterExtrasDemo')
    return demoMasterSessions(masters)
  }
  return noSource()
}

/** The rate per session of each of these masters. */
export async function getMasterRates(masters: readonly MasterRef[]): Promise<MasterRates> {
  if (__FINANCE_DEMO__) {
    const { demoMasterRates } = await import('@/components/console/people/masterExtrasDemo')
    return demoMasterRates(masters)
  }
  return noSource()
}

/** What one master earned by month, and what was paid out. */
export async function getMasterMoney(master: MasterRef): Promise<MasterMoney> {
  if (__FINANCE_DEMO__) {
    const { demoMasterMoney } = await import('@/components/console/people/masterExtrasDemo')
    return demoMasterMoney(master)
  }
  return noSource()
}

/**
 * One page of the actions taken on one master, newest first.
 *
 * @param master - the master and the name the entries call them by
 * @param money - whether the actions about money are asked for
 */
export async function getMasterHistory(
  master: MasterRef & { name: string },
  money: boolean,
  limit: number,
  offset: number,
): Promise<AuditPage> {
  if (__FINANCE_DEMO__) {
    const { demoMasterHistory } = await import('@/components/console/people/masterExtrasDemo')
    return demoMasterHistory(master, money, limit, offset)
  }
  return noSource()
}
