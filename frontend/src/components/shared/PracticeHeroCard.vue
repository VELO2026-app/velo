<!--
  VELO Frontend -- PracticeHeroCard (shared)

  Hero card used at the top of practice/booking detail screens
  (Figma 15 / 18 / dashboard / Calendar frame 4):
    - Practice icon in a teal circle -- chosen by `direction` (taxonomy);
      falls back to a default glyph when direction is absent/unknown.
    - Title
    - Meta row: date, duration, optional participants
    - Optional difficulty dots (label i18n:shared.heroCard.difficulty + dots) --
      shown only when
      difficultyDots > 0 (Calendar frame 4). Word level is intentionally
      NOT shown (matches the mockup: label + dots only).
    - Optional #badge slot (e.g. the paid badge
      i18n:user.screens.userDashboard.paidBadge, "LIVE" -- screen 15)

  Props cover all cases:
    - Catalog (frame 4, not booked):  participants shown, difficulty dots, no badge
    - Booked (15):                    no participants, paid badge
                                      (i18n:user.screens.userDashboard.paidBadge) via slot
    - Booking detail (18):            no participants, no badge

  The outer margin is left to the parent -- this is just the card.
-->

<template>
  <div class="hero-card" :class="{ 'hero-card--form': variant === 'form' }">
    <div class="hero-card__icon">
      <component :is="iconComponent" :size="46" />
    </div>
    <h1 class="hero-card__title" :class="{ 'hero-card__title--base': titleSize === 'base' }">
      {{ title }}
    </h1>
    <div class="hero-card__meta">
      <!-- #meta overrides the built-in icon row (form variant: Check-in / Feedback). -->
      <slot name="meta">
        <span class="hero-card__meta-item"> <IconCalendar :size="14" /> {{ date }} </span>
        <!-- duration optional: master review heads omit it (date + participants only). -->
        <span v-if="duration" class="hero-card__meta-item">
          <IconClock :size="14" /> {{ duration }}
        </span>
        <span v-if="participants" class="hero-card__meta-item">
          <IconGroup :size="14" /> {{ participants }}
        </span>
        <span v-if="recurrence" class="hero-card__meta-item">
          <IconRepeat :size="14" /> {{ recurrence }}
        </span>
        <slot name="badge" />
      </slot>
    </div>

    <!-- Difficulty dots (Calendar frame 4): label + dots only, no word level. -->
    <div v-if="difficultyShown && difficultyDots > 0" class="hero-card__difficulty">
      <span class="hero-card__difficulty-label">{{ t('shared.heroCard.difficulty') }}</span>
      <span
        class="hero-card__difficulty-dots"
        :role="difficultyLabel ? 'img' : undefined"
        :aria-label="difficultyLabel || undefined"
      >
        <span
          v-for="n in 3"
          :key="n"
          class="hero-card__difficulty-dot"
          :class="{ 'hero-card__difficulty-dot--on': n <= difficultyDots }"
        />
      </span>
    </div>

    <!-- Additive optional row below meta/difficulty (e.g. master detail's rating-
         distribution badges). Default-empty -> existing consumers render unchanged. -->
    <div v-if="$slots.extra" class="hero-card__extra"><slot name="extra" /></div>
  </div>
</template>

<script setup lang="ts">
import { isDifficultyShown } from '@/utils/sessionDifficulty'
import { t } from '@/locales'
import { computed } from 'vue'
import { IconCalendar, IconClock, IconGroup, IconRepeat } from '@/components/icons'
import { DIRECTION_ICON, DIRECTION_ICON_FALLBACK } from '@/utils/displayHelpers'

// tz-i18n 2.2b: difficulty label via shared.heroCard.*.

const difficultyShown = isDifficultyShown()

const props = withDefaults(
  defineProps<{
    title: string
    /** Layout variant. 'hero' (default) — detail screens. 'form' — the
     *  practice-header of Check-in / Feedback: smaller title, meta supplied
     *  via the #meta slot. */
    variant?: 'hero' | 'form'
    /** Title size in the hero variant. 'lg' (default) keeps every existing
     *  consumer unchanged; 'base' is the master-head canon (Reviews shrinks). */
    titleSize?: 'lg' | 'base'
    /** Built-in meta items. Used only when the #meta slot is NOT passed (hero variant). */
    date?: string
    duration?: string
    /** Optional "N / M" participants string. Omit to hide (booked / detail). */
    participants?: string | null
    /** Optional recurrence label (e.g. a weekday list, i18n:display.recurrenceDaily,
     *  i18n:practice.regular). Omit to hide. */
    recurrence?: string | null
    /** Content direction (catalog value) -- one with its own artwork picks
     *  the dedicated hero glyph; anything else falls back to default. */
    direction?: string | null | undefined
    /** Filled-dot count for difficulty (0 hides the block). */
    difficultyDots?: number
    /** Human difficulty label -- used for aria only (not rendered as text). */
    difficultyLabel?: string
  }>(),
  {
    variant: 'hero',
    titleSize: 'lg',
    date: '',
    duration: '',
    participants: null,
    recurrence: null,
    direction: null,
    difficultyDots: 0,
    difficultyLabel: '',
  },
)

// Icon by direction with a safe fallback. Unknown / absent direction (e.g.
// booked & booking-detail screens that don't pass it, or a freshly added
// backend direction without its own icon) renders the fallback glyph.
const iconComponent = computed(
  () => (props.direction && DIRECTION_ICON[props.direction]) || DIRECTION_ICON_FALLBACK,
)
</script>

<style scoped>
.hero-card {
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-5) var(--space-4);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--space-2);
}

.hero-card__icon {
  width: var(--velo-size-46);
  height: var(--velo-size-46);
  display: flex;
  align-items: center;
  justify-content: center;
  /* The icon itself carries the circle outline (IconMeditation.vue) — no teal backdrop. */
  color: var(--velo-text-primary);
  margin-bottom: var(--space-1);
}

.hero-card__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
}

/* Master-head canon (additive opt-in via titleSize="base"). */
.hero-card__title--base {
  font-size: var(--velo-fs-18);
}

/* Optional below-meta row (master detail rating badges). */
.hero-card__extra {
  display: flex;
  justify-content: center;
}

.hero-card__meta {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: var(--space-3);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.hero-card__meta-item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}

.hero-card__difficulty {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-1);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.hero-card__difficulty-dots {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}

.hero-card__difficulty-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-full);
  background: var(--velo-glass-blue-15);
}

.hero-card__difficulty-dot--on {
  background: var(--velo-primary);
}

/* ===== Form variant — practice-header in Check-in / Feedback (F-3) =====
 * Was 19px (padding-top) + 5px (icon margin). Snapped to the scale on
 * 2026-10-31: 18 + 6 — the sum stays the same (24px), so the title does not
 * shift and the icon moves up 1px. */
.hero-card--form {
  padding: var(--velo-inset-row) var(--space-4) var(--space-5);
  gap: 0;
}

.hero-card--form .hero-card__icon {
  margin-bottom: var(--velo-gap-6);
}

.hero-card--form .hero-card__title {
  font-size: var(--velo-fs-18);
  margin-bottom: var(--space-4);
}

/* Meta — one centered row: master · date/status centered with a fixed gap
 * (instead of the two 1fr halves that left a hole in the middle).
 * The cells themselves (#meta slot) are styled in FormShell
 * (:slotted .form-shell__practice-meta-cell). */
.hero-card--form .hero-card__meta {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-5);
  width: 100%;
}
</style>
