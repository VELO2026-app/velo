<!--
  VELO Frontend -- PracticeReviewsPanel (FE-370)

  The "reviews" tab of a finished practice: who rated it, the mood of the
  rating, when, and the comment if one was left; paged. The screen owns the
  request and the page.

  Only a demo build mounts it today (api/adminPracticeExtras.ts).
-->

<template>
  <ConsoleCard
    :title="t('console.practices.detail.reviews.title')"
    flush
    data-demo="demo-practice:reviews"
    data-testid="practice-reviews"
  >
    <ConsoleLoading v-if="loading" data-testid="reviews-loading" />
    <VEmptyState
      v-else-if="error"
      icon="warning"
      :title="t('console.practices.detail.reviews.loadFailed')"
      :description="error"
    >
      <VButton size="sm" variant="outline" @click="emit('retry')">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <template v-else-if="reviews">
      <p v-if="reviews.total === 0" class="reviews__empty" data-testid="reviews-empty">
        {{ t('console.practices.detail.reviews.empty') }}
      </p>
      <template v-else>
        <ul class="reviews">
          <li
            v-for="review in reviews.items"
            :key="`${review.user_id}-${review.created_at}`"
            class="reviews__item"
            data-testid="review"
          >
            <div class="reviews__head">
              <PersonCell
                class="reviews__who"
                :name="review.reviewer_name"
                :url="review.avatar_url"
              />
              <span class="reviews__mood">
                <component :is="MOOD_SCALE_ICON[review.rating]" :size="24" aria-hidden="true" />
                {{ MOOD_SCALE_LABELS[review.rating] }}
              </span>
              <time class="reviews__when" :datetime="review.created_at">{{
                formatWhen(review.created_at, timezone)
              }}</time>
            </div>
            <p v-if="review.comment" class="reviews__comment">{{ review.comment }}</p>
          </li>
        </ul>
        <ConsolePager
          :page="page"
          :page-size="pageSize"
          :total="reviews.total"
          :shown="reviews.items.length"
          @update:page="(next) => emit('update:page', next)"
        />
      </template>
    </template>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import type { PaginatedReviewsResponse } from '@/api/types'
import { formatWhen } from '@/utils/console/date'
import { MOOD_SCALE_LABELS } from '@/utils/moodScale'
import { MOOD_SCALE_ICON } from '@/utils/ratingIcons'

defineProps<{
  /** The page of reviews on screen, or null while there is none. */
  reviews: PaginatedReviewsResponse | null
  loading: boolean
  /** Why the page could not be read; null -- it did not fail. */
  error: string | null
  /** The page shown, 1-based. */
  page: number
  pageSize: number
  /** The practice's time zone, for the time of a review. */
  timezone: string
}>()

const emit = defineEmits<{
  'update:page': [page: number]
  retry: []
}>()
</script>

<style scoped>
.reviews {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0 var(--space-4);
  list-style: none;
}

.reviews__item {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--velo-border-light);
}

.reviews__item:last-child {
  border-bottom: 0;
}

.reviews__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.reviews__who {
  flex: 1 1 200px;
}

.reviews__mood {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.reviews__when {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.reviews__comment {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.reviews__empty {
  margin: 0;
  padding: var(--space-5) var(--space-4);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
