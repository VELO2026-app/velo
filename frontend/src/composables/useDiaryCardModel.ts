// VELO Frontend -- useDiaryCardModel
//
// Single source of truth for deriving the presentational model of one
// DiaryFeedItem (form, titles, preview, icons, practice/banner fields, mood/
// rating zones). Consumed by BOTH card renderers so the kind->title/icon/label
// logic lives in ONE place:
//   - DiaryFeedCard  (flat list / full scale)
//   - DiaryThreadCard (compact map / thread scale)
//
// Icon COMPONENT resolution lives here (not in utils/displayHelpers) following
// the project pattern: kind|mood|rating -> .vue glyph maps sit next to the
// components, mirroring DIRECTION_ICON in displayHelpers.
//
// Inputs are getters so callers pass `() => props.item` and stay reactive.

import { computed, type ComputedRef, type Component } from 'vue'
import i18n from '@/locales'
import { IconPen, IconDreamBook, IconDiaryBook, IconMessages } from '@/components/icons'
import {
  FEED_KIND_TITLE,
  OUTCOME_LABEL,
  EXTERNAL_ACTIVITY_LABEL,
  EXTERNAL_ACTIVITY_ICON,
  practiceIconFor,
} from '@/utils/displayHelpers'
import { EXTERNAL_ACTIVITY_MOOD_HIDDEN } from '@/utils/constants'
import { MOOD_SCALE_DEFAULT_SCORE, moodKeyFromScore, moodLabelFromScore } from '@/utils/moodScale'
import { MOOD_SCALE_ICON } from '@/utils/ratingIcons'
import { formatTime, formatDate, formatDayMonth, formatDuration } from '@/utils/format'
import type { DiaryFeedItem, DiaryEventKind, ExternalActivityType } from '@/api/types'

const BANNER_KINDS: DiaryEventKind[] = [
  'booking_confirmed',
  'booking_cancelled_by_user',
  'practice_rescheduled',
  'practice_cancelled_by_master',
]

/** The explicit visual forms of the thread cards (DiaryThreadCard and DiaryThreadCardAlt). */
export type ThreadForm =
  'banner' | 'checkin' | 'feedback' | 'practice' | 'entry' | 'activity' | 'fallback'

// Explicit kind -> visual form. Anything unrecognized (incl. thread_started, which the backend
// feed excludes server-side) lands on the inert fallback instead of masquerading as a known card.
const FORM_BY_KIND: Record<DiaryEventKind, ThreadForm> = {
  booking_confirmed: 'banner',
  booking_cancelled_by_user: 'banner',
  practice_rescheduled: 'banner',
  practice_cancelled_by_master: 'banner',
  checkin: 'checkin',
  feedback: 'feedback',
  practice_outcome: 'practice',
  note: 'entry',
  dream: 'entry',
  external_activity: 'activity',
  thread_started: 'fallback',
}
// The feed's kind is an open string at runtime (the union is a rendering-layer narrowing), so the
// lookup is typed open: an unknown kind gives `undefined`.
const formByKind: Readonly<Partial<Record<string, ThreadForm>>> = FORM_BY_KIND

/** Presentational model of one diary feed card: form, titles, preview, icons, practice and banner fields. */
export interface DiaryCardModel {
  kind: ComputedRef<DiaryEventKind>
  form: ComputedRef<'banner' | 'practice' | 'standard'>
  /** Bare kind label, resolved via `display.feedKind.*` ("Check-in", "Feedback", ...). */
  baseTitle: ComputedRef<string>
  /** Display title with mood/rating suffix for check-in/feedback. */
  title: ComputedRef<string>
  /** Standard-card content preview (note/dream content or comment). */
  preview: ComputedRef<string | null>
  dateLine: ComputedRef<string>
  /** Mood face / rating glyph / pen / dream-book for standard cards. */
  standardIcon: ComputedRef<Component>
  standardIconSize: ComputedRef<number>
  /** Practice direction glyph. */
  directionIcon: ComputedRef<Component>
  bannerTone: ComputedRef<'teal' | 'neutral'>
  bannerSubtitle: ComputedRef<string | null>
  practiceTitle: ComputedRef<string>
  masterName: ComputedRef<string>
  masterAvatarUrl: ComputedRef<string | null>
  /** The master's verified mark, frozen in the snapshot at the event (practice cards). */
  masterVerified: ComputedRef<boolean>
  practiceTime: ComputedRef<string>
  practiceDuration: ComputedRef<string>
  outcomeStatus: ComputedRef<string>
  outcomeLabel: ComputedRef<string>
  /** Rating label alone (`score -> zone label`; the thread bubble's no-comment fallback). */
  ratingLabel: ComputedRef<string>
  /** Mood label alone (`score -> zone label`; the check-in bubble's no-comment fallback). */
  moodLabel: ComputedRef<string>
  /** Day and month of the event ("15.02"), in the user's timezone. */
  dayMonthLine: ComputedRef<string>
  /** note / dream are editable (open the entry screen). */
  editable: ComputedRef<boolean>
  /** The thread card's visual form, resolved from the kind. */
  threadForm: ComputedRef<ThreadForm>
  /** First line of a booking banner: the confirmed-booking title, else the kind's own title. */
  bannerLine1: ComputedRef<string>
  /** Second line of a booking banner: the bracketed reference line, else the semantic subtitle. */
  bannerLine2: ComputedRef<string | null>
  /** Second line of a check-in or feedback bubble: the comment, else the mood or rating label. */
  bubblePreview: ComputedRef<string>
  /** The practice outcome is `attended` (the outcome tag carries a check). */
  outcomeAttended: ComputedRef<boolean>
  /** The payload of a card tap: the item and whether it opens the entry screen. */
  tapPayload: ComputedRef<{ item: DiaryFeedItem; editable: boolean }>
}

/** Derive the shared presentational card model of one DiaryFeedItem for both card renderers (inputs are getters, to stay reactive). */
export function useDiaryCardModel(
  getItem: () => DiaryFeedItem,
  getTimezone: () => string | undefined,
): DiaryCardModel {
  const item = computed(getItem)
  const tz = computed(() => getTimezone() ?? 'UTC')
  const kind = computed(() => item.value.kind as DiaryEventKind)

  const form = computed<'banner' | 'practice' | 'standard'>(() => {
    if (BANNER_KINDS.includes(kind.value)) return 'banner'
    if (kind.value === 'practice_outcome') return 'practice'
    return 'standard'
  })

  // -- snapshot accessors (open dict -- read defensively) --
  const snap = computed<Record<string, unknown>>(() => item.value.snapshot ?? {})
  function snapStr(key: string): string | null {
    const v = snap.value[key]
    return typeof v === 'string' && v.length > 0 ? v : null
  }
  function snapNum(key: string): number | null {
    const v = snap.value[key]
    return typeof v === 'number' ? v : null
  }

  // external_activity: the snapshot's activity_type narrowed to the closed
  // union (an unknown value degrades to null -> empty caption + fallback
  // glyph, never a raw key on the card).
  const activityType = computed<ExternalActivityType | null>(() => {
    if (kind.value !== 'external_activity') return null
    const raw = snapStr('activity_type')
    return raw !== null && raw in EXTERNAL_ACTIVITY_LABEL ? (raw as ExternalActivityType) : null
  })

  const baseTitle = computed(() => {
    if (kind.value === 'external_activity') {
      // The caption IS the activity: dictionary label by type, the user's own
      // name for custom (verbatim, no dictionary), like practice_outcome
      // reads its title from the snapshot.
      if (activityType.value === 'custom') {
        return snapStr('custom_activity_name') ?? i18n.global.t('methodPicker.custom')
      }
      return activityType.value !== null ? EXTERNAL_ACTIVITY_LABEL[activityType.value] : ''
    }
    return FEED_KIND_TITLE[kind.value] ?? ''
  })

  const title = computed(() => {
    const base = baseTitle.value
    if (kind.value === 'checkin') {
      const mood = snapNum('mood')
      return mood !== null ? `${base}: ${moodLabelFromScore(mood)}`.trim() : base
    }
    if (kind.value === 'feedback') {
      const rating = snapNum('rating')
      // The unified scale names BOTH kinds with the same five labels --
      // a saved rating is never re-labelled a different emotion (tz §1).
      return rating !== null ? `${base}: ${moodLabelFromScore(rating)}`.trim() : base
    }
    if (kind.value === 'external_activity') {
      // The mood is the NUMBER 1..10 (FE-70 ruling: in the app, unlike the
      // Telegram notifications' basket) -- a zone label would blur three
      // different scores into one caption. WHILE the create form's mood block
      // is hidden (EXTERNAL_ACTIVITY_MOOD_HIDDEN) every event carries the
      // neutral centre (6) -- a fabricated score must not read as the
      // person's answer, so the suffix stays off until the flag flips.
      const mood = snapNum('mood')
      if (mood === null || EXTERNAL_ACTIVITY_MOOD_HIDDEN) return base
      return `${base} · ${mood}/10`
    }
    return base
  })

  const preview = computed(() => {
    // thread_started's snapshot ({thread_id, master_id, master_name}) carries
    // none of the *_preview/comment fields, so the generic lookup below
    // returned null and the card rendered as a bare title. The useful second
    // line here is WHO the conversation is with -- the only consumer of
    // master_name for this kind.
    if (kind.value === 'thread_started') return snapStr('master_name')
    if (kind.value === 'external_activity') return snapStr('thoughts_preview')
    return snapStr('content_preview') ?? snapStr('comment_preview') ?? snapStr('comment')
  })

  const bannerTone = computed<'teal' | 'neutral'>(() =>
    kind.value === 'booking_confirmed' ? 'teal' : 'neutral',
  )
  const bannerSubtitle = computed(() => {
    if (kind.value === 'booking_confirmed' || kind.value === 'practice_cancelled_by_master') {
      return snapStr('practice_title')
    }
    if (kind.value === 'practice_rescheduled') {
      const oldAt = snapStr('old_scheduled_at')
      const newAt = snapStr('new_scheduled_at') ?? snapStr('scheduled_at')
      if (oldAt && newAt) {
        return `${formatDate(oldAt, tz.value)} – ${formatDate(newAt, tz.value)}`
      }
      return snapStr('practice_title')
    }
    return snapStr('practice_title')
  })

  const practiceTitle = computed(
    () => snapStr('practice_title') ?? i18n.global.t('practice.placeholderAlt'),
  )
  const masterName = computed(() => snapStr('master_name') ?? '')
  const masterAvatarUrl = computed(() => snapStr('master_avatar_url'))
  // `master_verified` is written by the backend's practice snapshot (projections.py);
  // anything but a literal true reads as "not verified".
  const masterVerified = computed(() => snap.value['master_verified'] === true)
  // Practice card shows time + duration (not the full date — the day is in the
  // timeline's day separator). Duration comes from the snapshot (backend).
  const practiceTime = computed(() => {
    const at = snapStr('scheduled_at')
    return at ? formatTime(at, tz.value) : ''
  })
  const practiceDuration = computed(() => {
    const d = snapNum('duration_minutes')
    return d ? formatDuration(d) : ''
  })
  const outcomeStatus = computed(() => snapStr('outcome_status') ?? 'attended')
  const outcomeLabel = computed(() => OUTCOME_LABEL[outcomeStatus.value] ?? '')

  const directionIcon = computed<Component>(() =>
    practiceIconFor({
      direction: snapStr('direction'),
      title: snapStr('practice_title'),
    }),
  )

  const standardIcon = computed<Component>(() => {
    switch (kind.value) {
      case 'checkin':
        return MOOD_SCALE_ICON[moodKeyFromScore(snapNum('mood') ?? MOOD_SCALE_DEFAULT_SCORE)]
      case 'feedback':
        // The same five faces as the check-in -- one scale everywhere (tz §1).
        return MOOD_SCALE_ICON[moodKeyFromScore(snapNum('rating') ?? MOOD_SCALE_DEFAULT_SCORE)]
      case 'note':
        return IconDiaryBook
      case 'dream':
        return IconDreamBook
      case 'thread_started':
        return IconMessages
      case 'external_activity':
        // One owner artwork for every activity type -- the label carries the
        // type (dictionary label or the custom name).
        return EXTERNAL_ACTIVITY_ICON
      case 'booking_confirmed':
      case 'booking_cancelled_by_user':
      case 'practice_rescheduled':
      case 'practice_cancelled_by_master':
      case 'practice_outcome':
        return IconPen
    }
  })
  // All standard glyphs render at 32 inside a 40px container (DiaryFeedCard),
  // leaving breathing room so the mood face no longer looks cramped.
  const standardIconSize = computed(() => 32)

  const ratingLabel = computed(() => {
    const rating = snapNum('rating')
    return rating !== null ? moodLabelFromScore(rating) : ''
  })

  const moodLabel = computed(() => {
    const mood = snapNum('mood')
    return mood !== null ? moodLabelFromScore(mood) : ''
  })

  // Time only ("23:07"): the day + weekday live in the timeline's day
  // separator, so the per-card line stays minimal (operator feedback, item 3).
  const dateLine = computed(() => formatTime(item.value.occurred_at, tz.value))

  const dayMonthLine = computed(() => formatDayMonth(item.value.occurred_at, tz.value))

  const editable = computed(() => kind.value === 'note' || kind.value === 'dream')

  const threadForm = computed<ThreadForm>(() => formByKind[kind.value] ?? 'fallback')

  // The confirmed-booking reference copy: the title line (i18n:diary.bannerConfirmedTitle) plus the
  // bracketed reference line (i18n:diary.bannerConfirmedRef); the master part drops out cleanly
  // (i18n:diary.bannerConfirmedRefNoMaster) when the snapshot has no name. The other banner kinds
  // keep their semantic title and subtitle. Two keys, because the design styles line 2 differently
  // and other locales assemble the title and master pair their own way.
  const bannerLine1 = computed(() =>
    kind.value === 'booking_confirmed'
      ? i18n.global.t('diary.bannerConfirmedTitle')
      : baseTitle.value,
  )
  const bannerLine2 = computed(() => {
    if (kind.value !== 'booking_confirmed') return bannerSubtitle.value
    return masterName.value
      ? i18n.global.t('diary.bannerConfirmedRef', {
          title: practiceTitle.value,
          master: masterName.value,
        })
      : i18n.global.t('diary.bannerConfirmedRefNoMaster', { title: practiceTitle.value })
  })

  // Line 2 of a bubble is the user's comment preview; the mood or rating LABEL is only the
  // no-comment fallback, never a heading suffix.
  const bubblePreview = computed(() => {
    if (preview.value) return preview.value
    return threadForm.value === 'checkin' ? moodLabel.value : ratingLabel.value
  })

  const outcomeAttended = computed(() => outcomeStatus.value === 'attended')

  const tapPayload = computed(() => ({ item: item.value, editable: editable.value }))

  return {
    kind,
    form,
    baseTitle,
    title,
    preview,
    dateLine,
    standardIcon,
    standardIconSize,
    directionIcon,
    bannerTone,
    bannerSubtitle,
    practiceTitle,
    masterName,
    masterAvatarUrl,
    masterVerified,
    practiceTime,
    practiceDuration,
    outcomeStatus,
    outcomeLabel,
    ratingLabel,
    moodLabel,
    dayMonthLine,
    editable,
    threadForm,
    bannerLine1,
    bannerLine2,
    bubblePreview,
    outcomeAttended,
    tapPayload,
  }
}
