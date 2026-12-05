<!--
  VELO Frontend -- AttentionReviewCard (shared, FE-304)

  One review of the master's "needs attention" block of the analytics screen:
  the reviewer's avatar, their name, the mood face with its word and the
  practice's title on one line, and the review's text as a quote. Figma library
  "Analytics / Review" (Low Rating and Needs Attention are one card on
  two ratings -- the face and its word come from the rating).

  The whole card is the touch target (VCard clickable: button role, Enter and
  Space): the screen opens the reviewer's profile on `open`. The card carries no
  action of its own -- the profile offers the message (i18n:common.writeMessage).

  Usage:
    <AttentionReviewCard
      :name="item.reviewer_name"
      :avatar-url="item.avatar_url"
      :rating="item.rating"
      :practice-title="item.practice_title"
      :comment="item.comment"
      @open="goStudent(item)"
    />
-->

<template>
  <VCard class="attention-card" clickable padding="none" @click="emit('open')">
    <VAvatar :name="name" :url="avatarUrl ?? undefined" />
    <div class="attention-card__body velo-type-body">
      <div class="attention-card__head">
        <div class="attention-card__name">{{ name }}</div>
        <div class="attention-card__meta">
          <component :is="MOOD_SCALE_ICON[rating]" :size="18" aria-hidden="true" />
          <span>{{ MOOD_SCALE_LABELS[rating] }} • {{ practiceTitle }}</span>
        </div>
      </div>
      <div v-if="comment" class="attention-card__quote">«{{ comment }}»</div>
    </div>
  </VCard>
</template>

<script setup lang="ts">
import { VAvatar, VCard } from '@/components/ui'
import { MOOD_SCALE_LABELS } from '@/utils/moodScale'
import { MOOD_SCALE_ICON } from '@/utils/ratingIcons'
import type { ScoreZone } from '@/api/types'

defineProps<{
  /** The reviewer's display name. */
  name: string
  /** The reviewer's photo; without one the avatar draws the initials. */
  avatarUrl?: string | null
  /** The review's zone: picks the face and its word. */
  rating: ScoreZone
  /** The practice the review belongs to. */
  practiceTitle: string
  /** The review's text; no quote line without it. */
  comment?: string | null
}>()

const emit = defineEmits<{
  /** The card was tapped (or Enter / Space on it). */
  open: []
}>()
</script>

<style scoped>
.attention-card {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--velo-card-padding-y) var(--velo-inset-row);
}

.attention-card__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-6);
  color: var(--velo-text-primary);
}

.attention-card__head {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  /* A name with no break wraps inside the card instead of panning the screen (FE-352). */
  overflow-wrap: anywhere;
}

.attention-card__meta {
  display: flex;
  align-items: center;
  gap: var(--velo-gap-5);
}

.attention-card__meta svg {
  flex-shrink: 0;
}

.attention-card__quote {
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}
</style>
