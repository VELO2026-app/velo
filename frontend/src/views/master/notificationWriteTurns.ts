// =============================================================================
// VELO Frontend -- one write of a notification category at a time (FE-528)
// =============================================================================
//
// Two writes of one category sent together can be taken, or answered, in either
// order, and then the server or the screen keeps the older press. Each write
// waits for the one before it. The turns live in the module, so they hold when
// the screen is left and opened again, and they end with the session: a write
// still waiting must not go out under the next account.

import { onSessionEnd } from '@/platform/session'

/** The last turn of each category; none of them rejects. */
const turns = new Map<string, Promise<unknown>>()
/** Grows with every session end. */
let session = 0

onSessionEnd(() => {
  session += 1
  turns.clear()
})

/** Settles once every write queued so far has; a write queued later is not waited for. */
export function queuedWritesSettled(): Promise<unknown> {
  return Promise.all(turns.values())
}

/**
 * Run `write` once the earlier writes of `category` have settled.
 *
 * @returns Settles as `write` does; resolves without running it when the
 *   session ended while it was waiting.
 */
export function writeInTurn(category: string, write: () => Promise<unknown>): Promise<unknown> {
  const startedIn = session
  const turn = (turns.get(category) ?? Promise.resolve()).then(() =>
    startedIn === session ? write() : undefined,
  )
  turns.set(
    category,
    turn.catch(() => undefined),
  )
  return turn
}
