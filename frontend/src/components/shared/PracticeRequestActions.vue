<!--
  VELO Frontend -- PracticeRequestActions (FE-446)

  The actions of the practice screen for a person who came by the one-time link
  of a one-on-one session: the book button (it sends a request, the master
  decides) and what stands there instead once the request is sent. Which stage
  it is comes from composables/queries/oneOnOne; this component only draws it.

  No mock exists: the price row's card and the kit's buttons.
-->

<template>
  <VButton
    v-if="stage === 'loading' || stage === 'settling'"
    data-testid="request-book"
    variant="primary"
    size="lg"
    block
    loading
    disabled
  >
    {{ t('user.screens.practiceRequest.cta') }}
  </VButton>

  <VButton
    v-else-if="stage === 'available'"
    data-testid="request-book"
    variant="primary"
    size="lg"
    block
    @click="emit('book')"
  >
    {{ t('user.screens.practiceRequest.cta') }}
  </VButton>

  <template v-else-if="stage === 'failed' || stage === 'unsettled'">
    <p class="request-note">
      {{
        stage === 'failed'
          ? t('user.screens.practiceRequest.failed')
          : t('user.screens.practiceRequest.unsettled')
      }}
    </p>
    <VButton variant="secondary" size="lg" block @click="emit('retry')">
      {{ t('common.retry') }}
    </VButton>
  </template>

  <template v-else-if="stage === 'waiting' || stage === 'late'">
    <VCard class="request-state" padding="none" role="status">
      <template v-if="stage === 'waiting'">
        <p class="request-state__title">{{ t('user.screens.practiceRequest.waiting.title') }}</p>
        <p class="request-state__text">
          {{ t('user.screens.practiceRequest.waiting.text', { name: masterName }) }}
        </p>
        <p v-if="held" class="request-state__text">
          {{ t('user.screens.practiceRequest.waiting.refund') }}
        </p>
      </template>
      <template v-else>
        <p class="request-state__title">{{ t('user.screens.practiceRequest.expired.title') }}</p>
        <p class="request-state__text">{{ t('user.screens.practiceRequest.expired.text') }}</p>
      </template>
    </VCard>
    <p v-if="refreshFailed" class="request-note">
      {{ t('user.screens.practiceRequest.refreshFailed') }}
    </p>
  </template>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VButton, VCard } from '@/components/ui'
import type { RequestStage } from '@/composables/queries/oneOnOne'

defineProps<{
  stage: RequestStage
  /** Who decides on the request, as the waiting text names them. */
  masterName: string
  /** Money is held for the open request. */
  held: boolean
  /** The last read of the request failed: the stage may be out of date. */
  refreshFailed: boolean
}>()

const emit = defineEmits<{
  book: []
  retry: []
}>()
</script>

<style scoped>
.request-state {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  text-align: center;
  /* A name with no break wraps inside the card (FE-352). */
  overflow-wrap: anywhere;
}

.request-state__title {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
}

.request-state__text {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  line-height: 1.5;
  color: var(--velo-text-secondary);
}

.request-note {
  margin: 0;
  text-align: center;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
