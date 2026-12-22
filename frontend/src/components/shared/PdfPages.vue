<!--
  VELO Frontend -- PdfPages (FE-405)

  The pages of an opened PDF, one under another. A page is drawn when it comes
  near the screen and its canvas is freed when it leaves: a diploma with its
  supplement is a dozen of pages, and a phone cannot hold them all at once.
-->

<template>
  <div ref="root" class="pdf-pages">
    <canvas
      v-for="page in file.pages"
      :key="page"
      :data-page="page"
      class="pdf-pages__page"
      role="img"
      :aria-label="`${title}, ${page} / ${file.pages}`"
      :style="{ aspectRatio: String(1 / file.ratio) }"
    />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { PdfFile } from '@/platform/pdf'

const props = defineProps<{
  /** The opened document; the parent opens and closes it. */
  file: PdfFile
  /** What the document is called, for assistive technology. */
  title: string
}>()

const emit = defineEmits<{
  /** A page could not be drawn. */
  failed: []
}>()

const root = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
const near = new Set<HTMLCanvasElement>()
const drawing = new Set<HTMLCanvasElement>()
const drawn = new Set<HTMLCanvasElement>()

async function draw(canvas: HTMLCanvasElement): Promise<void> {
  if (drawing.has(canvas) || drawn.has(canvas)) return
  drawing.add(canvas)
  try {
    await props.file.draw(Number(canvas.dataset.page), canvas, canvas.clientWidth)
    drawn.add(canvas)
    // A page of another shape than the first takes its own.
    canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`
  } catch {
    // Not heard once unmounted: closing the file rejects the pages still being drawn.
    emit('failed')
  } finally {
    drawing.delete(canvas)
  }
  if (!near.has(canvas)) free(canvas)
}

function free(canvas: HTMLCanvasElement): void {
  if (!drawn.delete(canvas)) return
  canvas.width = 0
  canvas.height = 0
}

onMounted(() => {
  observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const canvas = target as HTMLCanvasElement
        if (isIntersecting) {
          near.add(canvas)
          void draw(canvas)
        } else {
          near.delete(canvas)
          free(canvas)
        }
      }
    },
    { rootMargin: '50% 0px' },
  )
  for (const canvas of root.value?.children ?? []) observer.observe(canvas)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})
</script>

<style scoped>
.pdf-pages {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.pdf-pages__page {
  display: block;
  width: 100%;
}
</style>
