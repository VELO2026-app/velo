<!--
  VELO Frontend -- PersonCell (FE-262)

  The "who" cell of a console table row: an avatar, the name and muted lines
  under it (an address, an id, a role), then the default slot. Used by the
  masters, users and schools tables and the psychologist's participants.
-->

<template>
  <div class="person-cell">
    <VAvatar :name="name" :url="url ?? undefined" size="sm" />
    <div class="person-cell__text">
      <span class="person-cell__name">{{ name }}</span>
      <span v-for="line in lines" :key="line" class="person-cell__sub">{{ line }}</span>
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { VAvatar } from '@/components/ui'

const props = defineProps<{
  /** The person's name. */
  name: string
  /** Avatar image; none -- the initials. */
  url?: string | null | undefined
  /** The muted line, or lines, under the name. */
  sub?: string | readonly string[] | undefined
}>()

const lines = computed<readonly string[]>(() => {
  if (props.sub === undefined) return []
  return typeof props.sub === 'string' ? (props.sub ? [props.sub] : []) : props.sub
})
</script>

<style scoped>
.person-cell {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.person-cell__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.person-cell__name {
  overflow: hidden;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* An address is what tells the account apart: it wraps instead of being cut. */
.person-cell__sub {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}
</style>
