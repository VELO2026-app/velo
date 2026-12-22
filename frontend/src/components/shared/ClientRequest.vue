<!--
  VELO Frontend -- ClientRequest (FE-483)

  What a client comes with, on the psychologist's screens: the topics he picked and his
  own words. The server fills `request` only where the instance setting
  (master_sees_client_request) allows it and the client has booked with this master at
  least once (BE-390), so a null draws nothing; the topics are only the shown ones, in the
  list's order. Personal data: the block carries `ph-no-capture` (no recording, no
  autocapture), and no attribute holds the text.

  `labelled` puts the title (i18n:masterScreens.clientRequest.title) before the topics, for
  a participant's row; the client's card gives the block a section title of its own.
-->

<template>
  <div
    v-if="hasClientRequest(request)"
    class="client-request ph-no-capture"
    data-testid="client-request"
  >
    <!-- The title leads the first line: the topics, or the own words when there are none. -->
    <p v-if="labelled || topicsLine" class="client-request__topics">
      <span v-if="labelled" class="client-request__label">{{ labelText }}</span>
      <template v-if="topicsLine">{{ topicsLine }}</template>
      <span v-else class="client-request__text">{{ request?.text }}</span>
    </p>
    <p v-if="textBelow" class="client-request__text">{{ request?.text }}</p>
  </div>
</template>

<script lang="ts">
import type { ClientRequest } from '@/api/types'

/** Whether a request has anything to show: a shown topic or the client's own words. */
export function hasClientRequest(request: ClientRequest | null | undefined): boolean {
  return !!request && (request.topics.length > 0 || !!request.text)
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'

const props = withDefaults(
  defineProps<{
    /** The participant's or the client's request; null or absent -- no block. */
    request?: ClientRequest | null | undefined
    /** Put the title before the topics (a row has no section title). */
    labelled?: boolean
  }>(),
  { request: null, labelled: true },
)

// The title and its colon, a space after it, so a screen reader and a copy keep the two apart.
const labelText = computed((): string => `${t('masterScreens.clientRequest.title')}: `)

// The own words take a line of their own under the topics, or alone under a section title.
const textBelow = computed(
  (): boolean => !!props.request?.text && (!!topicsLine.value || !props.labelled),
)

const topicsLine = computed((): string =>
  (props.request?.topics ?? []).map((topic) => topic.label).join(', '),
)
</script>

<style scoped>
.client-request {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
  max-width: 100%;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  line-height: 1.4;
  color: var(--velo-text-primary);
  /* The client's own words have no length the screen can count on (up to 1000 characters,
     a long word included): they wrap instead of panning the screen (FE-352). */
  overflow-wrap: anywhere;
}

.client-request__topics,
.client-request__text {
  margin: 0;
}

.client-request__label {
  color: var(--velo-text-secondary);
}

.client-request__text {
  /* The client's line breaks stay; the template's own whitespace does not reach the text. */
  white-space: pre-line;
  color: var(--velo-text-secondary);
}
</style>
