// =============================================================================
// VELO Frontend -- the person's sessions API (BE-275)
// =============================================================================
//
// Backend endpoints (app/modules/auth/router.py, open to every signed-in
// account whatever the instance option login_email says):
//   GET    /api/v1/auth/sessions               -- the person's live sessions,
//                                                 most recently used first
//   DELETE /api/v1/auth/sessions/{id}          -- close one; 204. The current
//                                                 one too, which is then a
//                                                 logout. An id that is not
//                                                 one of the person's live
//                                                 sessions is one 404, code
//                                                 session_not_found
//   POST   /api/v1/auth/sessions/close-others  -- close every one but the
//                                                 current; { closed: n }
//
// The session id is the server's public name of a session (a cut hash of the
// token); the token itself never comes back, not even to its holder.
// =============================================================================

import { api } from '@/api/client'
import type { SessionItem, SessionsClosedResponse } from '@/api/types'
import { path, raw } from '@/api/path'

const BASE = '/api/v1/auth/sessions'

/** The person's live sessions, the most recently used first; the one this request came with is `current`. */
export function listSessions(): Promise<SessionItem[]> {
  return api.get<SessionItem[]>(BASE)
}

/** Close one of the person's own sessions; 404 `session_not_found` when it is already gone. */
export function closeSession(sessionId: string): Promise<void> {
  return api.delete(path`${raw(BASE)}/${sessionId}`)
}

/** Close every session of the person except the current one. */
export function closeOtherSessions(): Promise<SessionsClosedResponse> {
  return api.post<SessionsClosedResponse>(`${BASE}/close-others`)
}
