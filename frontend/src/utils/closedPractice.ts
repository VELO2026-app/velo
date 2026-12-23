// =============================================================================
// VELO Frontend -- A practice closed to the viewer (FE-447, BE-374)
// =============================================================================
//
// GET /practices/{id} refuses a person outside the practice's audience. Where
// the instance names the master (closed_practice_reveals_master) the refusal is
// a 403 with one of the two codes below, `master_id` and `master_name`.
// Everything else -- a one-on-one session, a block, a draft, a deleted practice,
// an instance that keeps the secret -- is a plain 404 and is no closed practice
// here.
// =============================================================================

import { ApiResponseError } from '@/api/client'
import { t } from '@/locales'

/** Whose practice it is, and whom it is for. */
export interface ClosedPractice {
  /** `students` -- the master's students; `group` -- some of them, or a school. */
  audience: 'students' | 'group'
  masterId: string
  masterName: string
}

const AUDIENCE_BY_CODE: Readonly<Record<string, ClosedPractice['audience']>> = {
  not_a_student: 'students',
  not_in_audience: 'group',
}

/** The closed practice a refusal tells about, or null when it names no master. */
export function closedPracticeOf(error: unknown): ClosedPractice | null {
  if (!(error instanceof ApiResponseError)) return null
  const audience = AUDIENCE_BY_CODE[error.code]
  const { master_id: masterId, master_name: masterName } = error.extra
  if (!audience || typeof masterId !== 'string' || typeof masterName !== 'string') return null
  return { audience, masterId, masterName }
}

/** Whose practice it is and how to get in, in one text. */
export function closedPracticeText({ audience, masterName }: ClosedPractice): string {
  return audience === 'students'
    ? t('user.screens.practiceClosed.students', { name: masterName })
    : t('user.screens.practiceClosed.group', { name: masterName })
}
