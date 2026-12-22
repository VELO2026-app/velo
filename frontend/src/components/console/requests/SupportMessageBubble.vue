<!--
  VELO Frontend -- SupportMessageBubble (FE-100, delivery B)

  One message of a support feed as an admin reads it, with its translation
  (BE-166, support/translation.py::admin_feed). Used by the ticket card for
  both the ticket's feed and the person's read-only history.

  THE PERSON'S MESSAGE (`fromPerson`): `body` is the translation into the
  support language when `ready`, the original otherwise.
    ready                     -> show-original / show-translation toggle
                                 (i18n:adminScreens.adminSupportDetail.translation.showOriginal /
                                 i18n:adminScreens.adminSupportDetail.translation.showTranslation):
                                 the original is shown ONLY on demand;
    preparing / not_requested -> translating mark
                                 (i18n:adminScreens.adminSupportDetail.translation.translating;
                                 the original is shown);
    impossible                -> failure mark
                                 (i18n:adminScreens.adminSupportDetail.translation.failed;
                                 the original is shown);
    quota                     -> quota mark (BE-409: over the person's day's quota,
                                 not translated;
                                 i18n:adminScreens.adminSupportDetail.translation.quota;
                                 the original is shown), and the translate button
                                 (i18n:adminScreens.adminSupportDetail.translation.translate)
                                 -- the same retry, the admin's own spending. The
                                 words of both live only in the brands' texts/ui
                                 (src/locales/brand-keys.json): with no texts
                                 package the keys' paths show (ruling 26);
    not_needed / no block     -> nothing.
  A REPLY of support to a person of another language: `body` is the reply as
  written; the block says what became of its translation for the person.
    preparing / not_requested -> i18n:adminScreens.adminSupportDetail.translation.translating;
    impossible                -> i18n:adminScreens.adminSupportDetail.translation.undelivered --
                                 the person cannot read it;
    ready / not_needed / null -> nothing.
  ANY other message with `retryable: true` (the job failed in transport)
  offers the retry button (i18n:common.retry) -- any admin may ask again
  (owner ruling FE-100). A declined
  translation is `impossible` with `retryable: false`: final, no button.

  The six states are a closed set: comms' five (VariantState) and velo's
  `quota` (BE-409), which only a person's message carries -- there is no
  "unknown state" branch.
-->

<template>
  <div class="bubble-row" :class="{ 'bubble-row--mine': mine }">
    <div class="bubble" :class="{ 'bubble--mine': mine }">
      <div class="bubble__body">{{ shownText }}</div>

      <div v-if="mark" class="bubble__mark" :class="`bubble__mark--${mark}`">
        {{ markLabel }}
      </div>

      <div v-if="canToggle || canRetry" class="bubble__actions">
        <button v-if="canToggle" type="button" class="bubble__link" @click="emit('toggle')">
          {{
            showOriginal
              ? t('adminScreens.adminSupportDetail.translation.showTranslation')
              : t('adminScreens.adminSupportDetail.translation.showOriginal')
          }}
        </button>
        <button
          v-if="canRetry"
          type="button"
          class="bubble__link"
          :disabled="retrying"
          @click="emit('retry')"
        >
          {{
            state === 'quota'
              ? t('adminScreens.adminSupportDetail.translation.translate')
              : t('common.retry')
          }}
        </button>
      </div>

      <div class="bubble__time">{{ time }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import type { SupportMessage } from '@/api/support'
import { isOptionEnabled } from '@/platform/instance'

const props = defineProps<{
  message: SupportMessage
  /** Written by the person the ticket is about (not by support). */
  fromPerson: boolean
  /** Written by the viewing admin -- right-aligned. */
  mine: boolean
  showOriginal: boolean
  retrying: boolean
  time: string
  /** The reader acts on nothing: a failed translation is not asked again. */
  readonly?: boolean
}>()

const emit = defineEmits<{
  toggle: []
  retry: []
}>()

type Mark = 'translating' | 'failed' | 'undelivered' | 'quota'

/** FE-163 (PM-22 p.11): llm off: messages read in the language they were
 *  written in; no translation toggle, state mark or retry. */
const translationOn = isOptionEnabled('llm')

const state = computed(() => (translationOn ? (props.message.translation?.state ?? null) : null))

const mark = computed<Mark | null>(() => {
  if (state.value === 'preparing' || state.value === 'not_requested') return 'translating'
  if (state.value === 'impossible') return props.fromPerson ? 'failed' : 'undelivered'
  if (state.value === 'quota') return 'quota'
  return null
})

const markLabel = computed<string>(() => {
  if (mark.value === 'translating')
    return t('adminScreens.adminSupportDetail.translation.translating')
  if (mark.value === 'failed') return t('adminScreens.adminSupportDetail.translation.failed')
  if (mark.value === 'quota') return t('adminScreens.adminSupportDetail.translation.quota')
  return t('adminScreens.adminSupportDetail.translation.undelivered')
})

/** Only a person's translated message has an original to show. */
const canToggle = computed<boolean>(() => props.fromPerson && state.value === 'ready')
const canRetry = computed<boolean>(
  () => !props.readonly && translationOn && props.message.translation?.retryable === true,
)

const shownText = computed<string>(() =>
  !translationOn || (canToggle.value && props.showOriginal)
    ? props.message.original
    : props.message.body,
)
</script>

<style scoped>
.bubble-row {
  display: flex;
  justify-content: flex-start;
}

.bubble-row--mine {
  justify-content: flex-end;
}

.bubble {
  max-width: 78%;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.bubble--mine {
  background: var(--velo-primary);
  color: var(--velo-white);
}

.bubble__body {
  white-space: pre-wrap;
  font-size: var(--velo-fs-16);
}

.bubble__mark {
  margin-top: var(--space-1);
  font-size: var(--velo-fs-14);
  opacity: 0.75;
}

.bubble__mark--failed,
.bubble__mark--undelivered {
  opacity: 1;
  color: var(--velo-danger-text);
}

.bubble--mine .bubble__mark--failed,
.bubble--mine .bubble__mark--undelivered {
  color: var(--velo-white);
  font-weight: var(--velo-fw-bold);
}

.bubble__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-top: var(--space-1);
}

.bubble__link {
  padding: 0;
  background: none;
  border: none;
  color: inherit;
  font-size: var(--velo-fs-14);
  text-decoration: underline;
  cursor: pointer;
}

.bubble__link:disabled {
  opacity: 0.5;
  cursor: default;
}

.bubble__time {
  margin-top: var(--space-1);
  font-size: var(--velo-fs-14);
  opacity: 0.6;
  text-align: right;
}
</style>
