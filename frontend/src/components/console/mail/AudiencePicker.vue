<!--
  VELO Frontend -- AudiencePicker (FE-367, demo build)

  "To whom" of an announcement: the four audiences, the company or the
  direction for the two that need one, and the line saying how many get it.
  The state and the requests are useAnnouncementAudience's.
-->

<template>
  <div class="audience">
    <span class="audience__caption">{{ t('console.mail.audience.label') }}</span>
    <VSegment
      compact
      :model-value="state.audience.value"
      :options="options"
      :aria-label="t('console.mail.audience.label')"
      @update:model-value="pick"
    />

    <VSelect
      v-if="state.audience.value === 'company'"
      flush
      :model-value="state.companyId.value"
      :aria-label="t('console.mail.extras.company')"
      :placeholder="t('console.mail.extras.companyPlaceholder')"
      :options="state.companies.value"
      :error="state.error.value"
      :disabled="disabled"
      @update:model-value="state.pickCompany"
    />
    <VSelect
      v-else-if="state.audience.value === 'direction'"
      flush
      :model-value="state.directionId.value"
      :aria-label="t('console.mail.extras.direction')"
      :placeholder="t('console.mail.extras.directionPlaceholder')"
      :options="state.directions.value"
      :error="state.error.value"
      :disabled="disabled"
      @update:model-value="state.pickDirection"
    />
    <VFieldError v-else :message="state.error.value" />

    <p v-if="state.listFailed.value" class="audience__line" role="alert">
      {{ t('console.mail.extras.listFailed') }}
      <VButton type="button" variant="ghost" size="sm" @click="state.retryList">
        {{ t('console.mail.extras.retry') }}
      </VButton>
    </p>
    <p v-else class="audience__line" data-testid="announcement-reach" aria-live="polite">
      {{ state.reachText.value }}
      <VButton
        v-if="state.reachFailed.value"
        type="button"
        variant="ghost"
        size="sm"
        @click="state.retryReach"
      >
        {{ t('console.mail.extras.retry') }}
      </VButton>
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'
import { VButton, VFieldError, VSegment, VSelect } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import {
  AUDIENCES,
  type AnnouncementAudienceState,
} from '@/components/console/mail/useAnnouncementAudience'

const props = defineProps<{
  state: AnnouncementAudienceState
  /** A request is in flight: the pick is held still. */
  disabled: boolean
}>()

const options = computed<SegmentOption[]>(() =>
  AUDIENCES.map((value) => ({
    value,
    label:
      value === 'all' || value === 'masters'
        ? t(`console.mail.audience.${value}`)
        : t(`console.mail.extras.audience.${value}`),
  })),
)

function pick(value: string): void {
  // A request in flight holds the pick still.
  if (!props.disabled) props.state.pick(value)
}
</script>

<style scoped>
.audience {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
}

/* Four audiences in a card 435 px wide inside: tighter sides keep them on one
   line, and a longer wording wraps the pill instead of leaving the card. */
.audience :deep(.v-segment) {
  flex-wrap: wrap;
  max-width: 100%;
}

.audience :deep(.v-segment--compact .v-segment__item) {
  padding-inline: var(--space-2);
}

/* The select spans the card; the segment keeps its own width. */
.audience :deep(.v-select) {
  align-self: stretch;
}

.audience__caption {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.audience__line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
