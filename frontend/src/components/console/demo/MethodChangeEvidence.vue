<!--
  VELO Frontend -- MethodChangeEvidence (FE-271)

  What a master said and attached to a method-change request: the comment and
  the file. The file is a link only when it has an https address. Nothing is
  drawn for a request with neither. Demo builds only (api/adminModeration.ts,
  BE-258).
-->

<template>
  <section v-if="item.comment || item.attachment" class="evidence" data-testid="method-evidence">
    <div class="evidence__head">
      <h3 v-if="item.comment" class="evidence__caption">{{ t('console.moderation.comment') }}</h3>
      <ConsoleBadge tone="warning" data-testid="evidence-demo-badge">
        {{ t('console.finance.demo.badge') }}
      </ConsoleBadge>
    </div>
    <p v-if="item.comment" class="evidence__comment">{{ item.comment }}</p>
    <p v-if="item.attachment" class="evidence__file" data-testid="method-attachment">
      <span class="evidence__caption">{{ t('console.moderation.attachment') }}</span>
      <a
        v-if="item.attachment.url?.startsWith('https://')"
        class="evidence__name"
        :href="item.attachment.url"
        target="_blank"
        rel="noopener noreferrer"
        >{{ item.attachment.file_name }}</a
      >
      <span v-else class="evidence__name">{{ item.attachment.file_name }}</span>
      <span class="evidence__size">{{ sizeText(item.attachment.size_bytes) }}</span>
    </p>
  </section>
</template>

<script setup lang="ts">
import { t, getLocale } from '@/locales'
import type { MethodChangeWithEvidence } from '@/api/adminModeration'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'

defineProps<{
  /** The request. */
  item: MethodChangeWithEvidence
}>()

const BYTES_PER_MB = 1_048_576

function sizeText(bytes: number): string {
  const size = (bytes / BYTES_PER_MB).toLocaleString(getLocale(), { maximumFractionDigits: 1 })
  return t('console.moderation.attachmentSize', { size })
}
</script>

<style scoped>
.evidence {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.evidence__head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.evidence__caption {
  margin: 0;
  font-size: var(--velo-fs-12);
  font-weight: inherit;
  color: var(--velo-text-secondary);
}

.evidence__comment {
  margin: 0;
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.evidence__file {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2);
  margin: 0;
}

.evidence__name {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.evidence__size {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
