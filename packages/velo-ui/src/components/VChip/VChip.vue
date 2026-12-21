<!--
  @velo/ui -- VChip Component (Phase B4.3; migrated FE-117 batch A)

  Glass pill chip. Two roles:
    - static tag (default): non-interactive label (e.g. master methods).
    - selectable (clickable + active): filter chips inside modals.

  Sizes: sm (default, compact tag) | md (roomier, filter chips).

  Usage:
    <VChip>Meditation</VChip>
    <VChip size="md" clickable :active="on" @click="toggle">Notes</VChip>

  Optional `existing` (T24-35, PROMPT №634): a second, DARKER selected state
  meaning "already a member of this" -- distinct from `active` ("selected
  right now, about to be added"). The owner's own example: a student
  already in four groups, and nothing on screen said so. Colour derived
  from the existing scale (--velo-primary-dark, the same token VButton's
  own primary hover already uses) -- not a new colour. Takes precedence
  over `active` when both are true (a chip already-in is not "newly
  selected", it is its own state). Default false = byte-identical to
  every pre-existing caller.
-->

<template>
  <component
    :is="clickable ? 'button' : 'span'"
    :type="clickable ? 'button' : undefined"
    class="v-chip"
    :class="{
      'v-chip--md': size === 'md',
      'v-chip--clickable': clickable,
      'v-chip--active': active && !existing,
      'v-chip--existing': existing,
    }"
    :data-velo-size="size"
    :data-velo-clickable="clickable || undefined"
    :data-velo-active="(active && !existing) || undefined"
    :data-velo-existing="existing || undefined"
    :aria-pressed="clickable ? ariaPressed : undefined"
    @click="clickable && $emit('click', $event)"
  >
    <slot />
  </component>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: 'sm' | 'md'
    active?: boolean
    clickable?: boolean
    /** "Already a member" darker state (T24-35) -- see the file header. */
    existing?: boolean
    /**
     * Optional aria-pressed for single/multi-select chips rendered as buttons
     * (FE-70): a `clickable` chip is a <button>, and toggle semantics belong
     * on the control itself -- screen readers announce "pressed"/"not pressed"
     * instead of a bare "button". Undefined = attribute omitted (every
     * existing caller is byte-identical).
     */
    ariaPressed?: boolean | undefined
  }>(),
  {
    size: 'sm',
    active: false,
    clickable: false,
    existing: false,
    ariaPressed: undefined,
  },
)

defineEmits<{
  click: [event: MouseEvent]
}>()
</script>

<style scoped>
.v-chip {
  display: inline-flex;
  align-items: center;
  padding: var(--space-1) var(--space-3);
  background: var(--velo-glass-blue-15);
  border: 1px solid var(--velo-glass-border);
  border-radius: var(--radius-full);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-primary);
  white-space: nowrap;
}

.v-chip--md {
  padding: var(--space-2) var(--space-4);
}

.v-chip--clickable {
  /* A button, so a 44px tap target (FE-249); the label stays centered. */
  min-height: var(--velo-size-44);
  min-width: var(--velo-size-44);
  justify-content: center;
  /* Selectable (filter) chips read as muted until active: the secondary text
     tone for the light-blue tint, 4.5:1 on gold (FE-244). */
  color: var(--velo-text-on-tint-secondary);
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

.v-chip--clickable:hover {
  opacity: 0.85;
}

.v-chip--active {
  background: var(--velo-primary);
  border-color: var(--velo-primary);
  color: var(--velo-white);
}

/* T24-35 (PROMPT №634): darker "already a member" state -- --velo-primary-dark,
   the existing hover-state token for --velo-primary (VButton), not a new
   colour. Deliberately not just a heavier active: this chip did not become
   selected because of THIS interaction, it already was true before the
   sheet opened. */
.v-chip--existing {
  background: var(--velo-primary-dark);
  border-color: var(--velo-primary-dark);
  color: var(--velo-white);
}
</style>
