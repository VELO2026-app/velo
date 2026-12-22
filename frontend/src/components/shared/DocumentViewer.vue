<!--
  VELO Frontend -- DocumentViewer (FE-405, FE-406)

  The scan of an education document on the whole screen: a counter and a
  close button on top, the white sheet with the picture or the PDF's pages,
  the dots of a carousel below. A sideways swipe, the arrow keys and the dots
  turn to the next document of the list. One viewer for the three who open a
  scan: the master, a client and an admin; each hands its own `load`.

  v-model: the id of the document shown, null while the viewer is closed. A
  document that left the list under the viewer closes it.

  The bytes are asked for on every turn and dropped on the next one: they are
  a person's papers, and the server forbids keeping them (no-store).

  A dialog of the kit (VModal) gives the focus, the inert page, Escape and the
  host's Back; the sheet covers its box, so the tap area is the viewer's own.
-->

<template>
  <VModal :open="current !== null" :show-close="false" :close-on-overlay="false" @close="close">
    <div
      v-if="current"
      class="doc-viewer ph-no-capture"
      data-testid="document-viewer"
      @pointerdown="swipe.onPointerdown"
      @pointerup="swipe.onPointerup"
      @pointercancel="swipe.onPointercancel"
      @pointerleave="swipe.onPointerleave"
    >
      <div class="doc-viewer__bar">
        <span class="doc-viewer__count" aria-live="polite">{{
          `${index + 1} / ${documents.length}`
        }}</span>
        <button type="button" class="doc-viewer__close" @click="close">{{ t('ui.close') }}</button>
      </div>

      <div class="doc-viewer__sheet">
        <div v-if="stage === 'loading'" class="doc-viewer__state"><VLoader size="lg" /></div>
        <div v-else-if="stage !== 'shown'" class="doc-viewer__state">
          <LoadErrorState v-if="stage === 'failed'" @retry="show(current)" />
          <VEmptyState
            v-else
            icon="warning"
            :title="
              stage === 'gone' ? t('education.viewer.gone') : t('education.viewer.unreadable')
            "
          />
        </div>
        <PdfPages
          v-else-if="pdf"
          :file="pdf"
          :title="current.title"
          @failed="stage = 'unreadable'"
        />
        <img
          v-else
          class="doc-viewer__image"
          :src="imageUrl"
          :alt="current.title"
          draggable="false"
          @error="stage = 'unreadable'"
        />
      </div>

      <VPaginationDots
        v-if="documents.length > 1"
        class="doc-viewer__dots"
        :total="documents.length"
        :active="index"
        interactive
        :label="t('education.viewer.slides')"
        @select="turnTo"
      />
    </div>
  </VModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { VEmptyState, VLoader, VModal, VPaginationDots } from '@/components/ui'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import PdfPages from '@/components/shared/PdfPages.vue'
import { isGoneError } from '@/api/client'
import type { PublicMasterDocument } from '@/api/types'
import { useHorizontalSwipe } from '@/composables/useHorizontalSwipe'
import { t } from '@/locales'
import { offDocumentEvent, onDocumentEvent } from '@/platform/dom'
import { openPdf, PdfUnreadableError, type PdfFile } from '@/platform/pdf'

/** What the viewer needs of a document, whoever's answer it came in. */
type ViewedDocument = Pick<PublicMasterDocument, 'id' | 'title' | 'content_type'>

const props = defineProps<{
  /** The documents to turn through, in the list's order. */
  documents: readonly ViewedDocument[]
  /** Read the file of one of them. */
  load: (id: string) => Promise<Blob>
}>()

const viewing = defineModel<string | null>({ required: true })

const index = computed(() => props.documents.findIndex((doc) => doc.id === viewing.value))
const current = computed(() => props.documents[index.value] ?? null)

const stage = ref<'loading' | 'shown' | 'failed' | 'gone' | 'unreadable'>('loading')
const imageUrl = ref('')
const pdf = shallowRef<PdfFile | null>(null)
// Counts the turns: an answer that comes after the next turn is thrown away.
let turn = 0

function drop(): void {
  turn += 1
  if (imageUrl.value) URL.revokeObjectURL(imageUrl.value)
  imageUrl.value = ''
  pdf.value?.close()
  pdf.value = null
}

async function show(doc: ViewedDocument): Promise<void> {
  drop()
  const mine = turn
  stage.value = 'loading'
  try {
    const blob = await props.load(doc.id)
    if (mine !== turn) return
    if (doc.content_type === 'application/pdf') {
      const opened = await openPdf(blob)
      if (mine !== turn) {
        opened.close()
        return
      }
      pdf.value = opened
    } else {
      imageUrl.value = URL.createObjectURL(blob)
    }
    stage.value = 'shown'
  } catch (e) {
    if (mine !== turn) return
    if (e instanceof PdfUnreadableError) stage.value = 'unreadable'
    else stage.value = isGoneError(e) ? 'gone' : 'failed'
  }
}

// By id: a refetched list brings the same document as another object.
watch(
  () => current.value?.id,
  () => {
    if (current.value) void show(current.value)
    else {
      drop()
      viewing.value = null
    }
  },
  { immediate: true },
)

function close(): void {
  viewing.value = null
}

function turnTo(next: number): void {
  const doc = props.documents[next]
  if (doc) viewing.value = doc.id
}

const swipe = useHorizontalSwipe({
  onSwipe: (direction) => turnTo(index.value + (direction === 'next' ? 1 : -1)),
})

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.defaultPrevented) return
  if (event.key === 'ArrowRight') turnTo(index.value + 1)
  else if (event.key === 'ArrowLeft') turnTo(index.value - 1)
}

const open = computed(() => current.value !== null)
watch(
  open,
  (isOpen) => {
    if (isOpen) onDocumentEvent('keydown', onKeydown)
    else offDocumentEvent('keydown', onKeydown)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  offDocumentEvent('keydown', onKeydown)
  drop()
})
</script>

<style scoped>
/* Fixed to the dialog's overlay, which is the whole screen. */
.doc-viewer {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  box-sizing: border-box;
  padding: calc(var(--velo-content-safe-top, 0px) + var(--space-5)) var(--space-5)
    calc(var(--velo-safe-bottom) + var(--space-5));
  background: var(--velo-primary);
  color: var(--velo-white);
}

/* The browser keeps the vertical scroll, a sideways move turns the documents.
   Said on the sheet too: it scrolls, and what a finger may do on a scroll
   container is not taken from the elements around it. */
.doc-viewer,
.doc-viewer__sheet {
  touch-action: pan-y;
}

.doc-viewer__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  font-size: var(--velo-fs-14);
}

.doc-viewer__close {
  min-width: var(--velo-size-44);
  min-height: var(--velo-size-44);
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: end;
  cursor: pointer;
}

.doc-viewer__close:focus-visible {
  outline: 2px solid var(--velo-white);
  outline-offset: 2px;
}

.doc-viewer__sheet {
  flex: 1 1 auto;
  width: 100%;
  max-width: 820px;
  min-height: 0;
  overflow-y: auto;
  border-radius: var(--velo-radius-8);
  background: var(--velo-bg-card-solid);
}

.doc-viewer__state {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
}

.doc-viewer__image {
  display: block;
  width: 100%;
  user-select: none;
}

/* The kit draws the dots in the brand's text colour; on the primary they are white. */
.doc-viewer__dots {
  --velo-text-primary: var(--velo-white);
  --velo-glass-blue-700-60: var(--velo-glass-white-70);
  --velo-primary: var(--velo-white);

  flex-shrink: 0;
  min-height: 13px;
}
</style>
