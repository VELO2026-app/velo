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
//               `failureCode` names the velpay code. An invoice that is
//               still `issued` stays payable: its window may be shown again,
//               and the poll goes on, slowly, because a payment of another
//               attempt may still be on its way to the backend.
//   unconfirmed the backend has not answered "paid" within the waiting
//               budget. The money may still arrive; nothing is claimed.
//
// THE OUTCOME COMES ONLY FROM THE BACKEND (contract 3.5, 7.3): a window
// signal, a closed window or a return to the app never credits anything and
// never decides "paid". The status poll is the only thing that moves the
// flow to paid or failed.
//
// THE CODE OF AN EARLIER ATTEMPT IS NOT AN ANSWER (contract 5.2, 5.3): after
// `invoice.attempt_failed` the invoice can still be paid another way, and the
// backend knows only facts, so while the invoice is `issued` the `last_code`
// of the failed attempt stays in its answer until `paid` arrives (the
// agent's callback and the backend's feed reader both run late). A person
// whose second card went through must not be told "declined" and handed a
// second invoice: the failure screen of an `issued` invoice keeps asking and
// turns to "paid" when the fact arrives.
//
// THE WINDOW IS NEVER CLOSED BY OUR OWN TROUBLE: a backend of ours that does
// not answer while the window is open (a restart, a lost connection) only
// slows the poll. The page of the agent (a card form, 3-D Secure) is under
// the person's hands, and velpay works whatever our backend does. The budget
// of failed reads applies after the window is closed.
//
// A SCREEN OPENED ANEW (FE-561) takes up the wait of an invoice issued
// earlier with `resume`: it only reads the status, nothing is issued. An
// unconfirmed outcome, and a failed attempt of an invoice that is still
// unpaid, are asked about again with `recheck`.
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
/** The longest gap between reads while the window is open: failed reads stretch the gap up to it. */
const POLL_WINDOW_MAX_MS = 10000
/** Gap between status reads once the window is closed. */
const POLL_WAITING_MS = 3000
/** Status reads after the window closes before the outcome is called unconfirmed (about 90 s). */
const WAITING_POLLS = 30
/** Gap between status reads on the failure screen of an invoice that is still unpaid. */
const POLL_LATE_MS = 5000
/** Reads on that screen before the poll rests (about 3 min: past the backend feed reader's pauses). */
const LATE_POLLS = 36
/** Reads in a row that report a failed attempt before it is shown (a stale code must not beat "paid"). */
const FAILURE_CONFIRMATIONS = 2
/** Failed status reads in a row after the window is closed before the poll gives up (a lost connection). */
const MAX_POLL_FAILURES = 5

/** What a top-up flow shows and does. */
export interface TopupFlow {
  /** Where the top-up stands. */
  phase: Ref<TopupPhase>
  /** The invoice issued by this screen; null in `form` and after `resume`. */
  invoice: Ref<TopupInvoice | null>
  /** The last status the backend gave; null until the first read. */
  status: Ref<TopupInvoiceStatus | null>
  /** The velpay code of a failure (`declined`, `expired`, ...); null unless `failed`. */
  failureCode: Ref<string | null>
  /** The invoice is being issued: the button is locked. */
  starting: Ref<boolean>
  /** The failed invoice can still be paid: its window may be shown again. */
  canReopen: ComputedRef<boolean>
  /**
   * Issue an invoice for the amount and open the window. Rejects with the
   * backend's refusal. `onIssued` runs before the outcome is asked about.
   */
  start: (amountCents: number, onIssued?: (invoice: TopupInvoice) => void) => Promise<void>
  /** Wait for the outcome of an invoice issued earlier, without its window (FE-561). */
  resume: (invoiceId: string) => void
  /** Ask again about an unconfirmed outcome, or a failed attempt of an unpaid invoice (FE-561). */
  recheck: () => void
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
  /** The invoice the status reads ask about; null in `form`. */
  let pendingId: string | null = null
  let disposed = false
  let readFailures = 0
  let waitingPolls = 0
  let latePolls = 0
  let failureReads = 0

  // A resumed invoice has no page address here: its window cannot be shown.
  const canReopen = computed(
    () => phase.value === 'failed' && status.value?.status === 'issued' && invoice.value !== null,
  )

  function stopPolling(): void {
    generation += 1
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  function schedule(gen: number, delayMs: number): void {
    timer = setTimeout(() => void poll(gen), delayMs)
  }

  /**
   * Show the failure. `payable`: the invoice is still `issued`, so an attempt
   * the backend has not heard of yet may still turn it to paid -- keep asking,
   * slowly, and let "paid" replace the screen when it comes.
   */
  function failWith(code: string, payable = false): void {
    stopPolling()
    failureCode.value = code
    phase.value = 'failed'
    if (payable) {
      latePolls = 0
      readFailures = 0
      schedule(generation, POLL_LATE_MS)
    }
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
      // The code of the last attempt is not why the invoice ended: its time ran out.
      failWith('expired')
      return true
    }
    if (next.status === 'refused') {
      failWith(next.last_code ?? 'unknown')
      return true
    }
    // Issued. An unpaid invoice whose last attempt failed is shown as a
    // failure only once the window is closed and the code has held for a few
    // reads -- and even then not as final (failWith keeps asking): the code
    // of an earlier attempt must not hide a payment about to land.
    if (phase.value === 'waiting' && next.last_code !== null) {
      failureReads += 1
      if (failureReads >= FAILURE_CONFIRMATIONS) {
        failWith(next.last_code, true)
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
    if (code !== null) failWith(code, status.value?.status === 'issued')
    else phase.value = 'unconfirmed'
  }

  async function poll(gen: number): Promise<void> {
    const id = pendingId
    if (id === null || gen !== generation || disposed) return
    try {
      const next = await getTopupInvoice(id)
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
      // Only the waiting screen (and the failure screen's late poll) gives up
      // on a backend that does not answer; under an open window the poll just
      // slows down (see the file header).
      if (readFailures >= MAX_POLL_FAILURES && phase.value === 'waiting') {
        giveUp()
        return
      }
      if (readFailures >= MAX_POLL_FAILURES && phase.value === 'failed') {
        stopPolling()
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
    if (phase.value === 'failed') {
      latePolls += 1
      if (latePolls >= LATE_POLLS) {
        stopPolling()
        return
      }
    }
    schedule(gen, nextDelay())
  }

  /** The gap before the next read, by where the flow stands. */
  function nextDelay(): number {
    if (phase.value === 'waiting') return POLL_WAITING_MS
    if (phase.value === 'failed') return POLL_LATE_MS
    return Math.min(POLL_WINDOW_MS * (1 + readFailures), POLL_WINDOW_MAX_MS)
  }

  function showWindow(): void {
    readFailures = 0
    failureReads = 0
    phase.value = 'window'
    stopPolling()
    schedule(generation, POLL_WINDOW_MS)
  }

  /** The window is closed (or was never shown): wait for the outcome at the backend, asking at once. */
  function beginWaiting(): void {
    phase.value = 'waiting'
    waitingPolls = 0
    failureReads = 0
    readFailures = 0
    stopPolling()
    // Ask at once: the page closes itself right after a payment.
    void poll(generation)
  }

  async function start(
    amountCents: number,
    onIssued?: (invoice: TopupInvoice) => void,
  ): Promise<void> {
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
      pendingId = issued.invoice_id
      status.value = null
      failureCode.value = null
      onIssued?.(issued)
      // The same key gives the same invoice in whatever state it is in now (a
      // retry after a lost answer): only an unpaid one has a page to show.
      // Any other state is asked at the backend, which decides the outcome.
      if (issued.status === 'issued') showWindow()
      else beginWaiting()
    } catch (e) {
      attempts.settle(e)
      throw e
    } finally {
      starting.value = false
    }
  }

  function windowClosed(): void {
    if (phase.value !== 'window') return
    beginWaiting()
  }

  function resume(invoiceId: string): void {
    if (starting.value || phase.value !== 'form') return
    pendingId = invoiceId
    beginWaiting()
  }

  function recheck(): void {
    const unpaid = phase.value === 'failed' && status.value?.status === 'issued'
    if (phase.value !== 'unconfirmed' && !unpaid) return
    failureCode.value = null
    beginWaiting()
  }

  function reopen(): void {
    if (!canReopen.value) return
    failureCode.value = null
    showWindow()
  }

  function reset(): void {
    stopPolling()
    pendingId = null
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
    resume,
    recheck,
    windowClosed,
    reopen,
    reset,
  }
}
