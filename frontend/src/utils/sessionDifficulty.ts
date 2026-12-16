// =============================================================================
// VELO Frontend -- whether a practice's difficulty is shown (FE-476)
// =============================================================================

import type { PracticeDifficulty } from '@/api/types'
import { layoutModeOf } from '@/platform/layout'

/**
 * Kill-switch of the difficulty in the `alt` layout of the diary, i.e. on Goodo
 * (FE-476: sessions with a psychologist have no difficulty, and the dots read as
 * a carousel pager). TRUE draws it there again. The classic layout (gold, the
 * core) always draws it.
 */
export const ALT_SESSION_DIFFICULTY: boolean = false

/**
 * What a create sends while the form has no difficulty field: the backend
 * requires the value and does not serve its allowed list, this is its first one
 * (`practice_allowed_difficulties`).
 */
export const HIDDEN_FIELD_DIFFICULTY: PracticeDifficulty = 'beginner'

/** Whether this build shows the difficulty: on cards, in the filter and in the create form. */
export function isDifficultyShown(): boolean {
  return ALT_SESSION_DIFFICULTY || layoutModeOf('diary') !== 'alt'
}
