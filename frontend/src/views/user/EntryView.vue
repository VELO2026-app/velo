<!--
  VELO Frontend -- EntryView (Diary redesign, Variant B; screens 56-59)

  Full-screen view / edit / delete for a single diary entry (note / dream),
  opened by tapping an editable card in the diary feed
  (DiaryFeedView.onTap -> route user-diary-entry with the entry id).

  Data flow:
    - the entry itself (title, content, mood, practice_id) comes from
      diaryEntryQuery(id) -> GET /diary/{id} (Colada, composables/queries/
      diary.ts: a held copy shows at once and is asked again on open);
    - the optional practice header (screen 56) is built from a separate
      practiceDetailQuery -> GET /practices/{practice_id} when the entry is
      linked to one (best-effort: a failure drops the header); entries
      with no practice link render without the header (screen 57). No
      verification checkmark anywhere: it is hidden product-wide (owner
      2026-10-03), and PracticeResponse carries no verified flag.

  Modes:
    view  -- header (back control, title i18n:user.screens.entry.titleFallback,
             "⋯" menu), optional practice header, date, title, full content.
    menu  -- the "⋯" popover: pencil (edit) + trash (delete).
    edit  -- editable title + autogrow textarea + save (i18n:ui.save); the
             content field also takes voice dictation (FE-94): mic disc
             beside it, transcript APPENDS to the body
             (TEXTAREA_VOICE_INPUT kill-switch), a live take freezes the save
             control and leaving the editor discards the take.
    delete-> soft-delete, navigate back to the feed; the feed shows a
             deleted-entry undo bar (deleted text
             i18n:user.screens.diaryFeed.toast.deleted; handled in
             DiaryFeedView via the ?deleted query param).

  The relationships feature ("relationship found" cards, screens 53-55) is an
  AI feature outside the MVP and is deliberately NOT rendered here.
-->

<template>
  <div class="entry">
    <!-- Header -->
    <header class="entry__header">
      <VBackButton :aria-label="t('ui.back')" @click="goBack" />
      <h1 class="entry__title-bar">{{ t('user.screens.entry.titleFallback') }}</h1>

      <!-- "..." menu (view mode only): edit + delete. -->
      <VMenu v-if="mode === 'view'">
        <template #default="{ close }">
          <VMenuItem
            :icon="IconPen"
            :ariaLabel="t('ui.edit')"
            @click="
              () => {
                startEdit()
                close()
              }
            "
          />
          <VMenuItem
            :icon="IconTrash"
            :ariaLabel="t('ui.delete')"
            danger
            @click="
              () => {
                onDelete()
                close()
              }
            "
          />
        </template>
      </VMenu>
    </header>

    <!-- Body -->
    <div class="entry__body">
      <!-- Loading -->
      <div v-if="loading" class="entry__state">
        <VLoader size="lg" />
      </div>

      <!-- Error -->
      <VEmptyState
        v-else-if="loadError"
        icon="warning"
        :title="t('user.screens.entry.loadFailed')"
        :description="loadError"
      >
        <template #action>
          <VButton variant="primary" @click="reload">{{ t('common.retry') }}</VButton>
        </template>
      </VEmptyState>

      <template v-else-if="entry">
        <!-- Optional practice header (screen 56). Omitted when the entry has
             no practice link (screen 57). -->
        <PracticeListCard
          v-if="practice"
          :practice="practice"
          :when="practiceTime"
          :duration="practiceDuration"
          :clickable="false"
          :heading-level="2"
        />

        <!-- The entry card -->
        <VCard class="entry__card">
          <p class="entry__date">{{ entryDate }}</p>

          <!-- View mode -->
          <template v-if="mode === 'view'">
            <h2 v-if="entry.title" class="entry__heading">{{ entry.title }}</h2>
            <p class="entry__content">{{ entry.content }}</p>
            <p v-if="contextLine" class="entry__context">{{ contextLine }}</p>
          </template>

          <!-- Edit mode -->
          <template v-else>
            <input
              v-model="editTitle"
              class="entry__edit-title"
              type="text"
              :placeholder="t('user.screens.entry.titlePlaceholder')"
              :aria-label="t('user.screens.entry.titleAria')"
              :maxlength="MAX_TITLE_LEN"
              :disabled="saving"
            />
            <!-- [FE-94, voice step 2] The content field grows by voice: mic
                 disc beside the field (append, not the composer's
                 empty-field-only replace), and while a take owns the field --
                 the permission prompt included -- the recording panel stands
                 in for the textarea. The disc rides the field's growing
                 bottom edge (flex-end). -->
            <div class="entry__edit-row">
              <textarea
                v-show="!voiceActive"
                ref="editEl"
                v-model="editContent"
                class="entry__edit-content"
                :aria-label="t('user.screens.entry.textAria')"
                rows="3"
                :maxlength="MAX_CONTENT_LEN"
                :disabled="saving"
                @input="autogrow"
              />
              <VoiceRecordingPanel
                v-if="voicePanelVisible"
                :state="voicePhase"
                :elapsed-sec="voiceElapsed"
                @cancel="onVoiceCancel"
                @stop="onVoiceStop"
              />
              <VoiceMicButton
                v-if="TEXTAREA_VOICE_INPUT && !saving && !voiceActive"
                @click="onMicTap"
              />
            </div>
          </template>
        </VCard>
      </template>
    </div>

    <!-- Save bar (edit mode). A live voice take freezes it alongside the
         field it owns (FE-94): saving mid-take would omit the transcript the
         person is still dictating. -->
    <div v-if="mode === 'edit'" class="entry__save-bar">
      <VButton
        variant="primary"
        size="lg"
        block
        :disabled="!canSave || saving || voiceActive"
        :loading="saving"
        @click="onSave"
      >
        {{ t('ui.save') }}
      </VButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { optionalRouteParam } from '@/router/routeParam'
import { useQuery } from '@pinia/colada'
import {
  VLoader,
  VEmptyState,
  VButton,
  VBackButton,
  VMenu,
  VMenuItem,
  VCard,
} from '@/components/ui'
import PracticeListCard from '@/components/shared/PracticeListCard.vue'
import { IconPen } from '@/components/icons'
// IconTrash is not re-exported from the icons barrel; import the component
// file directly (same pattern as other ad-hoc icon imports in the project).
import { IconTrash } from '@/components/icons'
import { useDiaryStore } from '@/stores/diary'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import { extractApiError } from '@/composables/useApiError'
import { isGoneError } from '@/api/client'
import { diaryEntryQuery } from '@/composables/queries/diary'
import { practiceDetailQuery } from '@/composables/queries/practices'
import { screenQueryState } from '@/composables/queries/screenState'
import { appendTranscript, useVoiceFieldInput } from '@/composables/useVoiceFieldInput'
import { TEXTAREA_VOICE_INPUT } from '@/utils/constants'
import VoiceRecordingPanel from '@/components/shared/VoiceRecordingPanel.vue'
import VoiceMicButton from '@/components/shared/VoiceMicButton.vue'
import { formatFeedDateTime, formatDuration, formatTime } from '@/utils/format'
import type { PracticeResponse } from '@/api/types'

const MAX_TITLE_LEN = 200
const MAX_CONTENT_LEN = 10000

const route = useRoute()
const router = useRouter()
const diaryStore = useDiaryStore()
const authStore = useAuthStore()
const toast = useToast()

const tz = computed(() => authStore.user?.timezone ?? 'UTC')

const entryId = computed(() => optionalRouteParam(route, 'id') ?? '')

// -- load --------------------------------------------------------------------

const entryQuery = useQuery(() => diaryEntryQuery(entryId.value))
const { loading, failed } = screenQueryState(entryQuery)
// The entry is gone (deleted elsewhere) or not ours: a copy held from an
// earlier open must not stay on screen as if editable -- nor reachable by
// the menu (edit / delete would only meet the same 404). Read once the
// request settled -- a refetch keeps the previous error on the entry.
const gone = computed(() => {
  const error = entryQuery.error.value
  return entryQuery.asyncStatus.value === 'idle' && isGoneError(error)
})
const entry = computed(() => (gone.value ? null : (entryQuery.data.value ?? null)))
const loadError = computed(() =>
  failed.value || gone.value
    ? extractApiError(entryQuery.error.value, t('storeErrors.diary.entryNotFound'))
    : null,
)

async function reload(): Promise<void> {
  await entryQuery.refetch()
}

// -- mode (view / edit) ------------------------------------------------------

const mode = ref<'view' | 'edit'>('view')

// The route reused for another entry: an edit of the previous one must not
// be saved into it.
watch(entryId, () => {
  mode.value = 'view'
})
// Found gone while editing (the refetch of an open answered 404): leave the
// editor, the error rung takes the screen.
watch(gone, (isGone) => {
  if (isGone) mode.value = 'view'
})

// -- practice header (optional) ---------------------------------------------

const linkedPracticeId = computed(() => entry.value?.practice_id ?? null)
const practiceQuery = useQuery(() => ({
  ...practiceDetailQuery(linkedPracticeId.value ?? ''),
  enabled: linkedPracticeId.value !== null,
  // Best-effort header: a practice that answered 403/404 is not asked again
  // on every return to the app.
  refetchOnWindowFocus: false,
}))
// Best-effort: a missing/forbidden practice degrades to the no-header layout
// (screen 57).
const practice = computed<PracticeResponse | null>(() =>
  linkedPracticeId.value !== null ? (practiceQuery.data.value ?? null) : null,
)

const practiceTime = computed(() =>
  practice.value ? formatTime(practice.value.scheduled_at, tz.value) : '',
)
const practiceDuration = computed(() =>
  practice.value ? formatDuration(practice.value.duration_minutes) : '',
)

// Muted context line linking the note to its practice (if any).
const contextLine = computed(() => {
  if (!practice.value) return ''
  const name = practice.value.master_name ?? t('user.screens.entry.shared.form.hostFallback')
  return t('user.screens.entry.relatedLine', { title: practice.value.title, name })
})

// -- entry date line ---------------------------------------------------------

const entryDate = computed(() =>
  entry.value ? formatFeedDateTime(entry.value.created_at, tz.value) : '',
)

// -- edit --------------------------------------------------------------------

const editTitle = ref('')
const editContent = ref('')
const saving = ref(false)
const deleting = ref(false)
const editEl = ref<HTMLTextAreaElement | null>(null)

const canSave = computed(() => editContent.value.trim().length > 0)

// -- voice input (FE-94, step 2): dictation APPENDS to the entry body --------

const {
  voiceActive,
  voicePhase,
  voicePanelVisible,
  voiceElapsed,
  micTap: onMicTap,
  stop: onVoiceStop,
  cancel: onVoiceCancel,
} = useVoiceFieldInput({
  blurField: () => editEl.value?.blur(),
  onTranscript: (text) => {
    editContent.value = appendTranscript(editContent.value, text, MAX_CONTENT_LEN)
  },
})

function autogrow(): void {
  // A voice take owns the field for its whole span (the permission prompt
  // included) and the textarea is display:none for it -- scrollHeight is a
  // hard 0 and a resize now would bake a garbage height in.
  if (voiceActive.value) return
  const el = editEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

// A take's end is the first honest moment to measure a field that may have
// just grown by a transcript while hidden behind the panel (v-model updates
// fire no input event, so nothing else would re-grow it).
watch(voiceActive, (active) => {
  if (!active) void nextTick(autogrow)
})

// Leaving the editor mid-take discards the take: the panel lives inside the
// edit template, and an orphaned recording would keep the mic and stopwatch
// with no surface left to stop them on.
watch(mode, (m) => {
  if (m === 'view') onVoiceCancel()
})

async function startEdit(): Promise<void> {
  // A held copy is on screen while the open's own request runs: edit what it
  // answers, not the copy (a newer version saved elsewhere would be undone).
  const id = entryId.value
  if (entryQuery.asyncStatus.value === 'loading') await entryQuery.refresh()
  // The route moved to another entry meanwhile: that one's own open decides.
  if (entryId.value !== id || !entry.value) return
  editTitle.value = entry.value.title ?? ''
  editContent.value = entry.value.content
  mode.value = 'edit'
  await nextTick()
  autogrow()
}

async function onSave(): Promise<void> {
  // voiceActive: a live take owns the field -- the disabled attribute only
  // lands on the next render, so this guard is what stops a same-frame tap.
  if (!entry.value || !canSave.value || saving.value || voiceActive.value) return
  saving.value = true
  const trimmedTitle = entryEditTitleTrimmed()
  const result = await diaryStore.updateEntry(entry.value.id, {
    content: editContent.value.trim(),
    title: trimmedTitle || null,
    // Clear the title server-side when emptied (was set before, now blank).
    clear_title: !trimmedTitle,
  })
  saving.value = false
  if (result.ok) {
    mode.value = 'view'
  } else {
    toast.error(result.error)
  }
}

function entryEditTitleTrimmed(): string {
  return editTitle.value.trim()
}

// -- delete (soft) + undo handoff to the feed --------------------------------

// `deleting` mirrors onSave's `saving` guard twenty lines up. VMenuItem has no
// `disabled` prop, and the menu's own close() only takes effect on the next
// render -- so two taps in one frame both reach here, and this ref is the ONLY
// thing between them and two DELETEs. Not reset on success: we navigate away,
// and staying latched keeps the handoff from firing twice mid-navigation.
async function onDelete(): Promise<void> {
  if (!entry.value || deleting.value) return
  deleting.value = true
  const id = entry.value.id
  const result = await diaryStore.deleteEntry(id)
  if (!result.ok) {
    deleting.value = false
    toast.error(result.error)
    return
  }
  // Hand the undo affordance to the feed: it shows the undo bar (deleted
  // text i18n:user.screens.diaryFeed.toast.deleted, cancel button
  // i18n:user.screens.diaryFeed.cancel) and calls diaryStore.restoreEntry on tap.
  void router.replace({ name: 'user-diary', query: { deleted: id } })
}

// -- navigation --------------------------------------------------------------

function goBack(): void {
  if (mode.value === 'edit') {
    mode.value = 'view'
    return
  }
  void router.push({ name: 'user-diary' })
}
</script>

<style scoped>
/* Three-row layout mirroring DiaryFeedView: fixed header, scrolling body,
   optional fixed save bar. Tokens only (variables.css). */
.entry {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

/* -- Header -- */
.entry__header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-5) var(--space-8) var(--space-3);
}

/* Title left-aligned next to the back button; flex:1 pushes the "..." menu right. */
.entry__title-bar {
  flex: 1;
  text-align: left;
  font-family: var(--font-heading);
  font-size: var(--velo-fs-18);
  letter-spacing: 0.36px;
  color: var(--velo-text-primary);
}

/* -- Body (scrolls) -- */
.entry__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: 0 var(--space-8) var(--space-4);
}

.entry__state {
  display: flex;
  justify-content: center;
  padding: var(--space-10) 0;
}

/* (Practice header is now rendered by the shared PracticeListCard.) */

/* -- Entry card -- */
.entry__card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.entry__date {
  font-size: var(--velo-fs-12);
  letter-spacing: 0.2475px;
  /* The secondary text token, not the primary at 60%: that was under 4.5:1 on white (FE-244). */
  color: var(--velo-text-secondary);
}

.entry__heading {
  font-family: var(--font-heading);
  font-size: var(--velo-fs-16);
  letter-spacing: 0.32px;
  color: var(--velo-text-primary);
}

.entry__content {
  font-size: var(--velo-fs-16);
  line-height: 1.5;
  color: var(--velo-text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* Muted context line linking the note to its practice. */
.entry__context {
  font-size: var(--velo-fs-12);
  letter-spacing: 0.2475px;
  color: var(--velo-text-secondary);
}

/* -- Edit fields -- */
.entry__edit-title {
  border: none;
  border-bottom: 1px solid var(--velo-border-light);
  background: transparent;
  padding: var(--space-1) 0;
  font-family: var(--font-heading);
  font-size: var(--velo-fs-16);
  letter-spacing: 0.32px;
  color: var(--velo-text-primary);
  outline: none;
  transition: border-color var(--transition-fast);
}

/* [FE-25] Readable placeholder token. Was --velo-text-primary + opacity 0.5
   (2.15:1) -- same contract as every other field in the app now. */
.entry__edit-title::placeholder {
  color: var(--velo-text-placeholder);
}

/* PROMPT №679: already has a border-bottom at rest -- focus strengthens the
   SAME border, no new element, reuses the existing focus token. */
.entry__edit-title:focus {
  border-bottom-width: 2px;
  border-bottom-color: var(--velo-border-input-focus);
  padding-bottom: calc(var(--space-1) - var(--space-hairline));
}

/* [FE-94] The content field's row: textarea (flex:1) + the mic disc at its
   growing bottom edge; a live take swaps the textarea for the recording
   panel inside the same band. The 44px floor holds the band through the
   permission-prompt phase too, before the panel mounts -- the row never
   collapses under the user mid-take. */
.entry__edit-row {
  display: flex;
  align-items: flex-end;
  gap: var(--space-2);
  min-height: var(--velo-size-44);
}

.entry__edit-content {
  flex: 1;
  min-width: 0;
  border: none;
  border-bottom: 1px solid transparent;
  background: transparent;
  resize: none;
  font-family: var(--font-body);
  /* [VV-PAN 2026-09-07] 16px, not the 15px --text-sm: iOS magnifies the page
     on any focused field below 16px, and that reads as a viewport shrink
     (the keyboard detector now guards on scale, but the magnifying itself is
     still disorienting). The title field above is already --text-16. */
  font-size: var(--velo-fs-16);
  line-height: 1.5;
  color: var(--velo-text-primary);
  outline: none;
  overflow-y: hidden;
  transition: border-color var(--transition-fast);
}

/* PROMPT №679: fully borderless at rest (unlike the title above) -- a
   border-bottom appears ONLY on focus, as previewed and approved. */
.entry__edit-content:focus {
  border-bottom-color: var(--velo-border-input-focus);
}

/* -- Save bar -- */
.entry__save-bar {
  flex-shrink: 0;
  padding: var(--space-3) var(--space-8) var(--space-4);
}
</style>
