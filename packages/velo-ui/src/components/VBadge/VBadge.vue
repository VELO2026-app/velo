<!--
  @velo/ui -- VBadge Component (Phase F2.1; migrated FE-117 batch A)

  Pill-shaped status badge. Matches mockup .badge styles.

  Usage:
    <VBadge variant="success">Confirmed</VBadge>
    <VBadge variant="warning">Pending</VBadge>
    <VBadge variant="error">Canceled</VBadge>
    <VBadge variant="info">New</VBadge>
    <VBadge variant="blue">Free</VBadge>
    <VBadge variant="muted">Did not happen</VBadge>

  `blue` is the calm price/free tone (blue-100 / primary), shared by the
  practice-card free (i18n:common.free) / price badges so they no longer
  hand-roll their own span. `muted` is the low-key blue-grey tone
  (glass-blue-15 / text-on-tint-secondary) for non-alarming "didn't happen" states
  (no_show, a did-not-happen label); VELO has no pure grey, so it reuses
  existing DS tokens rather than a new colour. Same 4×10 / radius-badge
  shape as every other variant.

  NOTE: `info` is a duplicate of `success` (same teal) — prefer `success`/`blue`;
  `info` is kept only for backward compatibility.
-->

<template>
  <span class="v-badge" :class="`v-badge--${variant}`" :data-velo-variant="variant">
    <slot />
  </span>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    variant?: 'success' | 'warning' | 'error' | 'info' | 'blue' | 'muted'
  }>(),
  {
    variant: 'info',
  },
)
</script>

<style scoped>
.v-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  /* The vertical step is the skin's (FE-376): with a shorter line (Goodo,
     --velo-lh-control) the skin keeps the badge's height here. */
  padding: var(--velo-badge-padding-y) var(--velo-gap-11);
  font-size: var(--velo-fs-14);
  /* The badge role's weight (FE-298): 400 in the core, a skin may raise it. */
  font-weight: var(--velo-fw-label);
  /* No fallback on purpose (FE-376): unset in the core, so the declaration
     drops and the badge keeps its parent's line height; Goodo sets 1.111. */
  line-height: var(--velo-lh-control);
  border-radius: var(--velo-radius-badge);
  white-space: nowrap;
}

.v-badge--success {
  background: var(--velo-glass-teal-30);
  color: var(--velo-teal-600);
}

.v-badge--warning {
  background: var(--velo-glass-peach-40);
  color: var(--velo-peach-700);
}

/* Text on the pink fill is the dark pink of the danger text (FE-245): pink-300
   on pink-100 is under 4.5:1. */
.v-badge--error {
  background: var(--velo-pink-100);
  color: var(--velo-danger-text);
}

.v-badge--info {
  background: var(--velo-glass-teal-30);
  color: var(--velo-teal-600);
}

/* Blue -- calm price / "free" tone (matches VTag blue colours) */
.v-badge--blue {
  background: var(--velo-blue-100);
  /* The darker primary on the light-blue fill (FE-252): the primary is under 4.5:1 there. */
  color: var(--velo-primary-dark);
}

/* Muted -- low-key blue-grey for non-alarming "didn't happen" (no_show).
   Reuses existing DS tokens (no pure-grey in the palette). */
.v-badge--muted {
  background: var(--velo-glass-blue-15);
  /* The secondary text tone for this tint, 4.5:1 on gold (FE-244). */
  color: var(--velo-text-on-tint-secondary);
}
</style>
