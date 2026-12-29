import type { MeetMusic } from '@/composables/useMeetMusic'
import { t } from '@/locales'

/** What is wrong with the music, in words; null: nothing. */
export function musicTrouble({ problem, silent }: MeetMusic): string | null {
  if (problem.value) return t(`user.screens.meetCall.music.problem.${problem.value}`)
  return silent.value ? t('user.screens.meetCall.music.silent') : null
}
