// =============================================================================
// VELO Frontend -- the velpay top-up flow (FE-379; velpay contract 3.2, 3.5, 7.3)
// =============================================================================
//
// One top-up from the press of the button to its outcome:
//
//   form -> window -> waiting -> paid | failed | unconfirmed
//
//   form        the amount is chosen; nothing is in flight.
//   window      the invoice is issued and velpay's page is shown over the
//               app. Under it the app waits for the outcome.
//   waiting     the window is closed (by the page's signal, the person, or
//               by an outcome). The app still asks the backend.
//   paid        the backend credited the invoice: balance refreshed.
//   failed      the invoice expired, was refused, or its last attempt failed;
//               `failureCode` names the velpay code.
//   unconfirmed the backend has not answered "paid" within the waiting
//               budget. The money may still arrive; nothing is claimed.
//
// THE OUTCOME COMES ONLY FROM THE BACKEND (contract 3.5, 7.3): a window
// signal, a closed window or a return to the app never credits anything and
// never decides "paid". The status poll is the only thing that moves the
// flow to paid or failed.
//
// Idempotency (FE-379): one attempt, one key (api/attemptKeys.ts). A press
// whose answer was lost keeps its key, so the retry is the same invoice; an
// invoice that was issued (or a press the backend refused) ends the attempt,
// and the next press is a new write.
// =============================================================================

import { computed, onScopeDispose, ref, type ComputedRef, type Ref } from 'vue'
import { createAttemptKeys } from '@/api/attemptKeys'
import { ApiResponseError } from '@/api/client'
import {
  createTopup,
  getTopupInvoice,
  type TopupInvoice,
  type TopupInvoiceStatus,
} from '@/api/payments'
import { useBalanceStore } from '@/stores/balance'
import { pageOrigin } from '@/utils/velpay'

/** Where a top-up stands (see the file header). */
export type TopupPhase = 'form' | 'window' | 'waiting' | 'paid' | 'failed' | 'unconfirmed'

/** Gap between status reads while the payment window is open. */
const POLL_WINDOW_MS = 2000
/** Gap between status reads once the window is closed. */
const POLL_WAITING_MS = 3000
/** Status reads after the window closes before the outcome is called unconfirmed (about 90 s). */
const WAITING_POLLS = 30
/** Reads in a row that report a failed attempt before it is believed (a stale code must not beat "paid"). */
const FAILURE_CONFIRMATIONS = 2
/** Failed status reads in a row before the poll gives up (a lost connection). */
const MAX_POLL_FAILURES = 5

/** What a top-up flow shows and does. */
export interface TopupFlow {
  /** Where the top-up stands. */
  phase: Ref<TopupPhase>
  /** The issued invoice; null in `form`. */
  invoice: Ref<TopupInvoice | null>
  /** The last status the backend gave; null until the first read. */
  status: Ref<TopupInvoiceStatus | null>
  /** The velpay code of a failure (`declined`, `expired`, ...); null unless `failed`. */
  failureCode: Ref<string | null>
  /** The invoice is being issued: the button is locked. */
  starting: Ref<boolean>
  /** The failed invoice can still be paid: its window may be shown again. */
  canReopen: ComputedRef<boolean>
  /** Issue an invoice for the amount and open the window. Rejects with the backend's refusal. */
  start: (amountCents: number) => Promise<void>
  /** The window was closed: keep waiting for the outcome without it. */
  windowClosed: () => void
  /** Show the window of the same, still unpaid invoice again. */
  reopen: () => void
  /** Leave the outcome (or the wait) and go back to the form. */
  reset: () => void
}

/**
 * The state machine of one top-up screen. Polls the invoice at the backend,
 * stops with the scope that owns it (an unmounted screen polls nothing).
 */
export function useTopupFlow(): TopupFlow {
  const balance = useBalanceStore()
  const attempts = createAttemptKeys()

  const phase = ref<TopupPhase>('form')
  const invoice = ref<TopupInvoice | null>(null)
  const status = ref<TopupInvoiceStatus | null>(null)
  const failureCode = ref<string | null>(null)
  const starting = ref(false)

  let timer: ReturnType<typeof setTimeout> | null = null
  /** Bumped by every restart and stop: a read that finishes under an older number is dropped. */
  let generation = 0
  let disposed = false
  let readFailures = 0
  let waitingPolls = 0
  let failureReads = 0

  const canReopen = computed(() => phase.value === 'failed' && status.value?.status === 'issued')

  function stopPolling(): void {
    generation += 1
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  function schedule(gen: number, delayMs: number): void {
    timer = setTimeout(() => void poll(gen), delayMs)
  }

  function failWith(code: string): void {
    stopPolling()
    failureCode.value = code
    phase.value = 'failed'
  }

  /** Whether the backend's answer ended the flow. */
  function settleOutcome(next: TopupInvoiceStatus): boolean {
    if (next.status === 'paid') {
      stopPolling()
      phase.value = 'paid'
      void balance.refresh()
      return true
    }
    if (next.status === 'expired') {
      failWith(next.last_code ?? 'expired')
      return true
    }
    if (next.status === 'refused') {
      failWith(next.last_code ?? 'unknown')
      return true
    }
    // Issued. An unpaid invoice whose last attempt failed is a failure only
    // once the window is closed and the code has held for a few reads: the
    // code of an earlier attempt must not hide a payment about to land.
    if (phase.value === 'waiting' && next.last_code !== null) {
      failureReads += 1
      if (failureReads >= FAILURE_CONFIRMATIONS) {
        failWith(next.last_code)
        return true
      }
    } else {
      failureReads = 0
    }
    return false
  }

  /** The poll ran out of road: say what is known and claim nothing more. */
  function giveUp(): void {
    stopPolling()
    const code = status.value?.last_code ?? null
    if (code !== null) failWith(code)
    else phase.value = 'unconfirmed'
  }

  async function poll(gen: number): Promise<void> {
    const current = invoice.value
    if (current === null || gen !== generation || disposed) return
    try {
      const next = await getTopupInvoice(current.invoice_id)
      if (gen !== generation || disposed) return
      readFailures = 0
      status.value = next
      if (settleOutcome(next)) return
    } catch (e) {
      if (gen !== generation || disposed) return
      if (e instanceof ApiResponseError && e.status === 404) {
        failWith('topup_invoice_not_found')
        return
      }
      readFailures += 1
      if (readFailures >= MAX_POLL_FAILURES) {
        giveUp()
        return
      }
    }
    if (phase.value === 'waiting') {
      waitingPolls += 1
      if (waitingPolls >= WAITING_POLLS) {
        giveUp()
        return
      }
    }
    schedule(gen, phase.value === 'waiting' ? POLL_WAITING_MS : POLL_WINDOW_MS)
  }

  function showWindow(): void {
    readFailures = 0
    failureReads = 0
    phase.value = 'window'
    stopPolling()
    schedule(generation, POLL_WINDOW_MS)
  }

  async function start(amountCents: number): Promise<void> {
    if (starting.value || phase.value !== 'form') return
    starting.value = true
    try {
      const issued = await createTopup(amountCents, attempts.keyFor(String(amountCents)))
      attempts.settle()
      if (disposed) return
      // A page that is not https is never shown. The invoice stays issued
      // (it expires on its own); the person sees the plain failure.
      if (pageOrigin(issued.url) === null) throw new Error('The payment page address is not https')
      invoice.value = issued
      status.value = null
      failureCode.value = null
      showWindow()
    } catch (e) {
      attempts.settle(e)
      throw e
    } finally {
      starting.value = false
    }
  }

  function windowClosed(): void {
    if (phase.value !== 'window') return
    phase.value = 'waiting'
    waitingPolls = 0
    failureReads = 0
    stopPolling()
    // Ask at once: the page closes itself right after a payment.
    void poll(generation)
  }

  function reopen(): void {
    if (!canReopen.value) return
    failureCode.value = null
    showWindow()
  }

  function reset(): void {
    stopPolling()
    invoice.value = null
    status.value = null
    failureCode.value = null
    phase.value = 'form'
  }

  onScopeDispose(() => {
    disposed = true
    stopPolling()
  })

  return {
    phase,
    invoice,
    status,
    failureCode,
    starting,
    canReopen,
    start,
    windowClosed,
    reopen,
    reset,
  }
}
