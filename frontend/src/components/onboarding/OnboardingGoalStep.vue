<!--
  VELO Frontend -- OnboardingGoalStep (FE-101, BE-390, onboarding step 5 of 5)

  The request body of the user onboarding (i18n:auth.onboarding.goals.title):
  a multi-select checkbox list of the instance's SHOWN topics (GET /topics,
  in their order, passed in by the parent) and, last, the own-variant pick
  (i18n:auth.onboarding.goals.options.custom) that reveals a free-text input.
  The shell (dots, back arrow, i18n:auth.onboarding.done) belongs to
  OnboardingView; this component only owns the picks.

  The step looks as it did with the sewn goals (FE-483, DSGN-74): only the
  list changed -- the topics come from the instance's list (ruling 77). An
  empty list leaves the own-variant pick alone. The own-variant pick is a
  state of the screen, not an answer: the wire carries the topic ids and the
  text (the parent sends the text only while the pick is on).

  Nothing is REQUIRED: the done button (i18n:auth.onboarding.done) stays
  enabled with zero picks -- the flow never traps a user who would rather
  not say. The parent decides what to send.
-->

<template>
  <div class="ob-goals">
    <h2 class="ob-goals__title">{{ t('auth.onboarding.goals.title') }}</h2>

    <div class="ob-goals__list velo-kbd-scroll">
      <VCheckbox
        v-for="topic in topics"
        :key="topic.id"
        :model-value="selected.includes(topic.id)"
        :label="topic.label"
        class="ob-goals__option"
        @update:model-value="toggle(topic.id)"
      />

      <VCheckbox
        v-model="customOn"
        :label="t('auth.onboarding.goals.options.custom')"
        class="ob-goals__option ob-goals__option--custom"
      />

      <!-- Custom-answer reveal (i18n:auth.onboarding.goals.options.custom):
           the input mounts only while the pick is
           on, so the list never reserves dead space for it. The wrapper div
           carries the class -- VInput sets inheritAttrs:false and forwards
           attrs (a class included) onto its INNER input, so a class placed
           on the component would land on the wrong element for every
           caller trying to target it. -->
      <div v-if="customOn" class="ob-goals__custom">
        <VInput
          v-model="customText"
          :placeholder="t('auth.onboarding.goals.customPlaceholder')"
          :maxlength="REQUEST_TEXT_MAX"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VCheckbox, VInput } from '@/components/ui'
import type { TopicRef } from '@/api/types'

/** The own words' bound -- the backend's, counted after the trim (BE-390). */
const REQUEST_TEXT_MAX = 1000

defineProps<{
  /** The shown topics, in the admin's order. */
  topics: readonly TopicRef[]
}>()

// v-model:selected -- the picked topic ids.
// v-model:custom-on -- the own-variant pick (a state of the screen).
// v-model:custom -- the free text behind it.
const selected = defineModel<string[]>('selected', { required: true })
const customOn = defineModel<boolean>('customOn', { required: true })
const customText = defineModel<string>('custom', { required: true })

function toggle(id: string): void {
  if (selected.value.includes(id)) {
    selected.value = selected.value.filter((s) => s !== id)
  } else {
    selected.value = [...selected.value, id]
  }
}
</script>

<style scoped>
.ob-goals {
  display: flex;
  flex-direction: column;
  width: 100%;
  gap: var(--space-5);
}

.ob-goals__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
  text-align: center;
}

.ob-goals__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: 100%;
  max-width: var(--velo-content-width);
  margin: 0 auto;
  /* The list is the tallest step of the flow: own the scroll so the title,
     dots and the done button (i18n:auth.onboarding.done) stay pinned
     (ROOT-LOCK, same as the intro body). */
  min-height: 0;
  overflow-y: auto;
  padding-bottom: var(--space-2);
}

.ob-goals__option {
  align-self: flex-start;
}

.ob-goals__custom {
  padding-left: var(--space-8);
}
</style>
