<!--
  VELO Frontend -- LegalDocumentViewer (FE-194)

  A legal document of the brand on the whole screen, over the form it was
  opened from: its title, version and date stand still, the text scrolls under
  them. Reading is not accepting: the viewer only closes, and the form keeps
  its fields and its place. The sign-up (FE-195) and the master's application
  (FE-196) open it from their lists. The scans of a master's papers have a
  viewer of their own (DocumentViewer).

  v-model: the id of the document shown, null while the viewer is closed. The
  title, the version and the text come from the brand's index and its files
  (composables/queries/legal.ts): the caller's list reads the same index entry,
  so it names the same version.

  A dialog of the kit (VModal) gives the focus, the inert page, Escape and the
  host's Back; this block covers its box.

  The block of a failed read is the design's own (its icon, its size), hence not
  LoadErrorState.

  A version below 1.0 is a draft (the brand's rule, texts/README.md there): the
  text carries a mark that it is a sample.

  Design: Figma 5120:11023, DSGN-30.

  Usage:
    <LegalDocumentViewer v-model="readingId" :updated="isNewVersion" />
-->

<template>
  <VModal :open="viewing !== null" :show-close="false" :close-on-overlay="false" @close="close">
    <div
      class="legal-viewer"
      data-testid="legal-viewer"
      :style="{ '--legal-safe-top': contentSafeTopCss }"
    >
      <div class="legal-viewer__bar">
        <span>{{ t('legal.viewer.label') }}</span>
        <button
          type="button"
          class="legal-viewer__close"
          :aria-label="t('ui.close')"
          @click="close"
        >
          <IconClose :size="24" />
        </button>
      </div>

      <header v-if="current" class="legal-viewer__head">
        <h1 :id="titleId" class="legal-viewer__title">{{ title }}</h1>
        <p class="legal-viewer__meta">
          {{ t('legal.viewer.meta', { version: current.version, date: effectiveFrom }) }}
        </p>
      </header>

      <!-- Focusable: the text is all there is to scroll with the keys. -->
      <div
        v-if="stage === 'shown'"
        :key="`${current?.id} ${current?.version}`"
        class="legal-viewer__sheet"
        role="region"
        tabindex="0"
        :aria-labelledby="titleId"
      >
        <span v-if="mark" class="legal-viewer__mark">{{ mark }}</span>
        <div class="legal-viewer__text"><component :is="Body" /></div>
      </div>

      <div v-else-if="stage === 'loading'" class="legal-viewer__sheet" aria-busy="true">
        <VSkeleton
          v-for="(line, i) in SKELETON"
          :key="i"
          class="legal-viewer__line"
          shape="rect"
          :width="line.width"
          :height="line.height"
        />
      </div>

      <div v-else class="legal-viewer__notice" role="alert" data-testid="screen-error">
        <span class="legal-viewer__sign">
          <component :is="stage === 'missing' ? IconList : IconRefresh" :size="24" />
        </span>
        <p class="legal-viewer__notice-title">
          {{ stage === 'missing' ? t('legal.viewer.unavailable') : t('legal.viewer.failed') }}
        </p>
        <p class="legal-viewer__notice-hint">
          {{
            stage === 'missing' ? t('legal.viewer.unavailableHint') : t('legal.viewer.failedHint')
          }}
        </p>
        <VButton size="sm" class="legal-viewer__retry" @click="retry">
          {{ t('common.retry') }}
        </VButton>
      </div>
    </div>
  </VModal>
</template>

<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { VButton, VModal, VSkeleton } from '@/components/ui'
import { IconClose, IconList, IconRefresh } from '@/components/icons'
import { useLegalDocuments, useLegalText } from '@/composables/queries/legal'
import { useSafeArea } from '@/composables/useSafeArea'
import { getLocale, t } from '@/locales'
import { platform } from '@/platform'
import { renderMarkdown } from '@/utils/markdown'

const { updated = false } = defineProps<{
  /** The person accepted an older version of this document. */
  updated?: boolean
}>()

const viewing = defineModel<string | null>({ required: true })

/** Three sections of a text: a heading and four lines each. */
const SKELETON = Array.from({ length: 3 }, () => [
  { width: '54%', height: '22px' },
  { width: '100%', height: '14px' },
  { width: '96%', height: '14px' },
  { width: '100%', height: '14px' },
  { width: '76%', height: '14px' },
]).flat()

const { contentSafeTopCss } = useSafeArea()
const titleId = useId()

const index = useLegalDocuments(() => viewing.value !== null)
const current = computed(
  () => index.documents.value?.find((doc) => doc.id === viewing.value) ?? null,
)
const text = useLegalText(() => current.value, getLocale)

const title = computed(() => current.value?.title[getLocale()] ?? '')
// DD.MM.YYYY in every language: with dots the day cannot be read as the month.
const effectiveFrom = computed(() => current.value?.effective_from.split('-').reverse().join('.'))

const mark = computed(() => {
  const draft = current.value?.version.startsWith('0.') ?? false
  if (updated) return draft ? t('legal.viewer.newVersionSample') : t('legal.viewer.newVersion')
  return draft ? t('legal.viewer.sample') : ''
})

const retrying = ref(false)
const stage = computed<'loading' | 'shown' | 'failed' | 'missing'>(() => {
  if (text.text.value !== undefined) return 'shown'
  if (retrying.value) return 'loading'
  // The index was read and does not name this document.
  if (index.documents.value && !current.value) return 'missing'
  if (text.missing.value) return 'missing'
  return index.failed.value || text.failed.value ? 'failed' : 'loading'
})

const Body = () =>
  renderMarkdown(text.text.value ?? '', {
    title: title.value,
    openLink: (url) => platform.openLink(url),
  })

async function retry(): Promise<void> {
  const again = stage.value
  retrying.value = true
  try {
    // A text that is gone means a newer index than the one held here.
    if (again === 'missing' || !current.value) await index.reload()
    if (current.value) await text.reload()
  } finally {
    retrying.value = false
  }
}

function close(): void {
  viewing.value = null
}
</script>

<style scoped>
/* Fixed to the dialog's overlay, which is the whole screen; its own paint of
   the app's photo, since #app-bg lies under the form. */
.legal-viewer {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  overflow-y: auto;
  padding: calc(var(--legal-safe-top) + var(--space-5) + var(--velo-gap-6))
    max(
      var(--velo-screen-padding),
      calc((100% - var(--velo-screen-width)) / 2 + var(--velo-screen-padding))
    )
    calc(var(--velo-safe-bottom) + var(--space-5) + var(--velo-gap-10));
  background: var(--velo-bg-start) var(--velo-app-bg-image) center / cover no-repeat;
  color: var(--velo-text-primary);
}

.legal-viewer__bar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: var(--velo-fs-16);
}

.legal-viewer__close {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: var(--velo-size-44);
  padding: 0;
  border: 0;
  border-radius: var(--radius-full);
  background: var(--velo-back-button-bg);
  color: var(--velo-back-button-fg);
  cursor: pointer;
}

.legal-viewer__head {
  flex-shrink: 0;
  margin-top: var(--space-8);
}

.legal-viewer__title {
  margin: 0;
  font-size: var(--velo-fs-28);
  font-weight: var(--velo-fw-body);
  line-height: 1.2;
  overflow-wrap: anywhere;
}

.legal-viewer__meta {
  margin: var(--velo-gap-10) 0 0;
  font-size: var(--velo-fs-14);
  line-height: 1.4;
}

/* The base keeps some lines of the text on a small screen under a long title;
   the whole viewer scrolls then. */
.legal-viewer__sheet {
  display: flex;
  flex: 1 0 240px;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-4);
  box-sizing: border-box;
  height: 0;
  margin-top: var(--space-5);
  padding: var(--space-4);
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: var(--velo-radius-12);
  background: var(--velo-bg-card-solid);
}

.legal-viewer__close:focus-visible,
.legal-viewer__sheet:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.legal-viewer__line.legal-viewer__line {
  border-radius: var(--velo-radius-4);
}

.legal-viewer__mark {
  padding: var(--velo-gap-6) var(--space-3);
  border-radius: var(--radius-full);
  background: var(--velo-blue-100);
  font-size: var(--velo-fs-14);
  line-height: 1.2;
}

/* The nodes of utils/markdown.ts carry no scope of this file. */
.legal-viewer__text {
  width: 100%;
  font-size: var(--velo-fs-16);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.legal-viewer__text :deep(*) {
  margin: 0;
}

.legal-viewer__text :deep(* + :is(p, ul, ol, blockquote, hr, h2, h3, h4, h5, h6)) {
  margin-top: var(--space-4);
}

.legal-viewer__text :deep(:is(h2, h3, h4, h5, h6)) {
  font-size: var(--velo-fs-18);
  font-weight: var(--velo-fw-heading);
  line-height: 1.2;
}

.legal-viewer__text :deep(:is(h3, h4, h5, h6)) {
  font-size: var(--velo-fs-16);
}

.legal-viewer__text :deep(:is(h2, h3, h4, h5, h6) + :is(p, ul, ol, blockquote)),
.legal-viewer__text :deep(li + li),
.legal-viewer__text :deep(li > :is(p, ul, ol)) {
  margin-top: var(--space-2);
}

.legal-viewer__text :deep(:is(ul, ol)) {
  padding-inline-start: var(--space-5);
}

.legal-viewer__text :deep(ul) {
  list-style: disc;
}

.legal-viewer__text :deep(ol) {
  list-style: decimal;
}

.legal-viewer__text :deep(blockquote) {
  padding-inline-start: var(--space-4);
  border-inline-start: 1px solid var(--velo-divider);
}

.legal-viewer__text :deep(hr) {
  border: 0;
  border-top: 1px solid var(--velo-divider);
}

.legal-viewer__text :deep(:is(strong, b)) {
  font-weight: var(--velo-fw-bold);
}

.legal-viewer__text :deep(a) {
  color: inherit;
  text-decoration: underline;
}

.legal-viewer__notice {
  display: flex;
  flex: 0 1 420px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  min-height: min-content;
  margin-top: var(--space-5);
  padding: var(--space-4);
  border-radius: var(--velo-radius-12);
  background: var(--velo-bg-card-solid);
  text-align: center;
}

.legal-viewer__sign {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  border-radius: var(--radius-full);
  background: var(--velo-blue-100);
}

.legal-viewer__notice-title {
  margin: 0;
  font-size: var(--velo-fs-18);
  font-weight: var(--velo-fw-heading);
  line-height: 1.2;
}

.legal-viewer__notice-hint {
  margin: 0;
  font-size: var(--velo-fs-14);
  line-height: 1.5;
}

.legal-viewer__retry {
  min-width: 168px;
}
</style>
