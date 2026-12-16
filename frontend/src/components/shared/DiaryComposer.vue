<!--
  VELO Frontend -- DiaryComposer (Diary redesign)

  Thin per-consumer wrapper over the shared `Composer.vue` (PROMPT №740,
  track 2 -- the extraction that also serves ChatThreadScreen). This file
  keeps DiaryComposer's OWN public contract byte-identical (props: entryType;
  emits: created, composingChange) so DiaryFeedView needs no changes at all --
  it supplies diary's three consumer-specific things the shared component
  does not know about: which store persists an entry (`send`), which
  localStorage key holds the draft (`draftKey`), and the collapsed-preview
  opt-in (`showDraftPreview`, diary-only, pre-dates this extraction).

  [FE-42 resolved] The REAL voice recorder has landed (voice input MVP): this
  wrapper now passes `:voice-input="COMPOSER_VOICE_INPUT"` like the chat
  screen, so the diary composer carries the functional mic too. The flag is
  the kill-switch -- false hides the mic everywhere with no call-site edits.

  Visual/behavioural changes from before this extraction (owner-approved via
  .tmp/composer-unification.html): the send button now sits INSIDE the
  bordered field instead of beside it (B38); the field is solid white in
  every state instead of a translucent rail that frosts on focus (B50).
  The autogrow cap went flat (--velo-textarea-autogrow-max, 240px) in track 2
  and is VIEWPORT-AWARE AGAIN as of track 3 (PROMPT №741) via
  `useComposerGrowCap` -- same formula, same constants, same numbers as
  before this extraction (see that file). Everything else (draft persistence,
  the collapsed preview, the composingChange contract, the send/failure/
  in-flight guards) is unchanged in shape, now living in the shared component.
-->

<template>
  <Composer
    ref="composerRef"
    :placeholder="placeholder"
    :max-length="MAX_LEN"
    :send="handleSend"
    :draft-key="draftKey"
    :grow-cap="growCap"
    :voice-input="COMPOSER_VOICE_INPUT"
    :inline-mic="inlineMic"
    show-draft-preview
    @sent="emit('created')"
    @composing-change="onComposingChange"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import Composer, { type ComposerSendResult } from './Composer.vue'
import { useDiaryStore } from '@/stores/diary'
import { diaryDraftKey } from '@/composables/diaryDeviceMemory'
import { useComposerGrowCap } from '@/composables/useComposerGrowCap'
import { COMPOSER_VOICE_INPUT } from '@/utils/constants'
import { useLayoutMode } from '@/composables/useLayoutMode'

const MAX_LEN = 10000

// FE-303: the alt layout nests the mic inside the pill (the skin's `layouts.diary` picks it).
const inlineMic = useLayoutMode('diary') === 'alt'

const props = withDefaults(
  defineProps<{
    /** Target diary entry type, decided by the parent from the active filter. */
    entryType?: 'note' | 'dream'
  }>(),
  { entryType: 'note' },
)

const emit = defineEmits<{
  created: []
  /** Field focused / blurred -- the parent toggles its dim scrim. */
  composingChange: [composing: boolean]
}>()

const diaryStore = useDiaryStore()

const placeholder = computed(() =>
  props.entryType === 'dream' ? t('composer.dreamPlaceholder') : t('composer.notePlaceholder'),
)

// (b): one localStorage draft per target and per account (FE-473); null while
// nobody is signed in, and the composer then keeps no draft.
const draftKey = computed(() => diaryDraftKey(props.entryType))

// PROMPT №741: mirrors what composingChange used to drive locally before the
// extraction -- this wrapper needs its OWN copy of `composing` to feed
// useComposerGrowCap, independent of the shared Composer's internal one.
const composing = ref(false)
const growCap = useComposerGrowCap(composing)

function onComposingChange(value: boolean): void {
  composing.value = value
  emit('composingChange', value)
}

// (a): the shared component owns nothing about persistence -- this is the
// whole reason `send` is a prop.
// Optimistic (owner decision): the store shows the entry in the thread at
// once as "sending" and settles it in place; Composer clears the field on
// hand-over and puts the text back on a failure.
async function handleSend(content: string): Promise<ComposerSendResult> {
  const result = await diaryStore.sendEntry({
    content,
    entry_type: props.entryType,
  })
  return { ok: result.ok, error: result.error }
}

// FE-70: proxy the shared Composer's focus() so DiaryFeedView can enter write
// mode on arrival (the dashboard's add-entry tap -> /user/diary?compose=note).
const composerRef = ref<InstanceType<typeof Composer> | null>(null)

function focus(): void {
  composerRef.value?.focus()
}

/** A failed entry's retry from the thread went through: drop the restored
 * text from the field if it is still exactly that. */
function discardDraft(content: string): void {
  composerRef.value?.discardDraft(content)
}

defineExpose({ focus, discardDraft })
</script>
