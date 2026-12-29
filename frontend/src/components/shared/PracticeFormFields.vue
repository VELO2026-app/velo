<!--
  VELO Frontend -- PracticeFormFields (FE-451; the markup of CreatePracticeView)

  The fields of a new practice, from the title to the description: basics,
  schedule, recurrence, participants, audience, payment, description. Both
  create screens draw them: the master's own (CreatePracticeView) and the
  admin's form for a master (console). The model is usePracticeCreateFields;
  who the practice is for, the send and the exit stay with the screen.

  The sections are siblings of the screen's own (a fragment), so the screen's
  column spaces them the same.

  Slots: `audience` (the audience picker: its groups and schools are the
  screen's), `addressee` (who a personal practice is for; drawn instead of
  `audience`), `schedule-extra` (a row under the duration).

  `personalOffered` adds the personal format (FE-444). A personal practice has
  no recurrence, no places field and no audience to choose.
-->

<template>
  <!-- ================================================================
       Basics (Q2=A: 3 fields — direction / style / difficulty;
       practice_type is not shown, it is derived from the recurrence
       toggle)
       ================================================================ -->
  <div class="create-practice__section">
    <h2 class="velo-section-title">
      {{ t('masterScreens.createPractice.sections.basics') }}<span class="cp-req">*</span>
    </h2>

    <VInput
      v-model="form.title"
      :maxlength="PRACTICE_TITLE_MAX_CHARS"
      :placeholder="t('masterScreens.createPractice.titlePlaceholder')"
      :error="errors.title"
    />

    <!-- Direction = discipline, style = its practice style, both from the
         server catalog, filtered to the confirmed methods. -->
    <PracticeTaxonomyFields
      v-model:direction="form.direction"
      v-model:style="form.style"
      :direction-name="t('masterScreens.createPractice.fields.direction')"
      :style-name="t('masterScreens.createPractice.stylePlaceholder')"
      :direction-options="directionOptions"
      :style-options="styleOptions"
      :direction-error="errors.direction || refusals.direction"
      :style-error="refusals.style"
      :direction-hint="directionHint"
      :style-hint="styleHint"
      :loading="catalogLoading"
      :failed="pickersFailed"
      @direction-picked="onDirectionChange"
      @style-picked="onStyleChange"
      @retry="emit('retryPickers')"
    />

    <!-- The service kind (BE-318): the instance's own list; no list, no field. -->
    <PracticeServiceKindField
      v-model="form.service_kind"
      :name="t('masterScreens.createPractice.fields.serviceKind')"
      :state="serviceKindState"
      :options="serviceKindOptions"
      :error="errors.service_kind || serviceKindRefusal"
      :hint="serviceKindHint"
      @picked="onServiceKindPicked"
      @retry="reloadServiceKinds"
    />

    <!-- Difficulty = difficulty (local masculine-gender labels, Q1=B). -->
    <VSelect
      v-if="difficultyShown"
      v-model="form.difficulty"
      :placeholder="t('masterScreens.createPractice.fields.difficulty')"
      :options="DIFFICULTY_OPTIONS_CREATE"
      :error="errors.difficulty"
    />
  </div>

  <!-- ================================================================
       Schedule
       ================================================================ -->
  <div class="create-practice__section">
    <h2 class="velo-section-title">
      {{ t('masterScreens.createPractice.sections.schedule') }}<span class="cp-req">*</span>
    </h2>

    <!-- Date (i18n:ui.pickerDate) and time (i18n:ui.pickerTime, 24h):
         the field name is the in-field placeholder. -->
    <PracticeSchedulePicker
      v-model="form.date"
      kind="date"
      :placeholder="t('ui.pickerDate')"
      :error="errors.date"
      error-id="err-date"
    />
    <PracticeSchedulePicker
      v-model="form.time"
      kind="time"
      :placeholder="t('ui.pickerTime')"
      :error="errors.time"
      error-id="err-time"
    />

    <VSelect
      v-model="form.duration_minutes"
      :placeholder="t('masterScreens.createPractice.fields.duration')"
      :options="durationChoices"
      :error="errors.duration_minutes"
    />
    <!-- Timezone removed: taken from the master's profile (form.timezone),
         the schedule is set in the master's own timezone (operator
         2026-06-18). The admin's form has no such zone to take and asks for
         one in this slot. -->
    <slot name="schedule-extra" />
  </div>

  <div v-if="personalOffered" class="create-practice__section" data-testid="personal-format">
    <h2 class="velo-section-title">{{ t('masterScreens.personal.format') }}</h2>

    <div>
      <VCard class="create-practice__repeat" padding="none">
        <VCheckbox v-model="form.is_personal" :label="t('masterScreens.personal.toggle')" />
        <p class="create-practice__format-hint">{{ t('masterScreens.personal.hint') }}</p>
      </VCard>
    </div>
  </div>

  <!-- ================================================================
       Recurrence (Q1=A: the full section — period + weekdays + finish
       + count. Only the series/live checkbox gate is REAL; period/days/
       end-condition/count are captured-only (no backend yet), see
       master-ds-zod-roadmap. Required seals — Q2=V: on the recurrence
       fields while the recurring toggle (i18n:masterScreens.createPractice.recurring.toggle)
       is on.)
       ================================================================ -->
  <div v-if="!form.is_personal" class="create-practice__section">
    <h2 class="velo-section-title">
      {{ t('masterScreens.createPractice.sections.recurrence') }}
    </h2>

    <div>
      <VCard class="create-practice__repeat" padding="none">
        <VCheckbox
          v-model="form.is_recurring"
          :label="t('masterScreens.createPractice.recurring.toggle')"
        />
      </VCard>
    </div>

    <template v-if="form.is_recurring">
      <!-- Repeat period (always selected → no required seal). -->
      <div class="create-practice__seal-row">
        <VCard class="create-practice__repeat create-practice__grow" padding="none">
          <div class="create-practice__repeat-title">
            {{ t('masterScreens.createPractice.labels.repeat') }}
          </div>
          <VRadioGroup v-model="form.recurrence" :options="RECURRENCE_OPTIONS" />
        </VCard>
      </div>

      <!-- Weekdays — ONLY for weekly/biweekly. The every-day (daily)
           option uses no weekdays, so the picker is not rendered at all
           (operator NP-10). Validation already lets daily through. -->
      <template v-if="form.recurrence !== 'daily'">
        <div class="create-practice__seal-row">
          <div class="create-practice__days create-practice__grow">
            <VDayPicker
              v-model="form.recurrence_days"
              :aria-label="t('masterScreens.createPractice.recurring.daysAria')"
            />
          </div>
        </div>
        <VFieldError id="err-days" :message="errors.recurrence_days" />
      </template>

      <!-- Finish -->
      <div class="create-practice__seal-row">
        <VCard class="create-practice__repeat create-practice__grow" padding="none">
          <div class="create-practice__repeat-title">
            {{ t('masterScreens.createPractice.labels.finish') }}
          </div>
          <VRadioGroup v-model="form.recurrence_end" :options="RECURRENCE_END_OPTIONS" />

          <!-- Pick a date: the series end date (#10), never before the
               start date (today while no start is picked). -->
          <PracticeSchedulePicker
            v-if="form.recurrence_end === 'until_date'"
            v-model="form.recurrence_end_date"
            kind="date"
            class="create-practice__end-control"
            outlined
            :min="form.date"
            :placeholder="t('masterScreens.createPractice.pickers.endDate')"
            :title="t('masterScreens.createPractice.fields.endDate')"
            :error="errors.recurrence_end_date"
            error-id="err-end-date"
          />

          <!-- After N repeats: manual count input (#11). -->
          <input
            v-else-if="form.recurrence_end === 'after_count'"
            :value="form.recurrence_count ?? ''"
            type="text"
            v-bind="inputKindAttrs('numeric')"
            class="create-practice__end-control create-practice__count-input"
            :placeholder="t('masterScreens.createPractice.fields.repeatCount')"
            :aria-label="t('masterScreens.createPractice.fields.repeatCount')"
            :aria-invalid="!!errors.recurrence_count || undefined"
            :aria-describedby="errors.recurrence_count ? 'err-count' : undefined"
            @input="onRepeatCount"
            @focus="onFieldFocus"
          />
        </VCard>
      </div>
      <!-- The count's (0px-closed) VFieldError row; the end date's is the
           picker's own (owner TZ 2026-11-01). -->
      <VFieldError id="err-count" :message="errors.recurrence_count" />
    </template>
  </div>

  <!-- ================================================================
       Participants (optional → no seal; the field name is the placeholder)
       ================================================================ -->
  <div v-if="!form.is_personal" class="create-practice__section">
    <h2 class="velo-section-title">
      {{ t('masterScreens.createPractice.sections.participants') }}
    </h2>

    <div>
      <VInput
        :model-value="form.max_participants_raw"
        kind="numeric"
        data-testid="practice-places"
        :placeholder="t('masterScreens.createPractice.fields.maxParticipants')"
        :error="errors.max_participants"
        @update:model-value="onPlaces"
      />
    </div>
  </div>

  <!-- ================================================================
       Audience (P5, PROMPT №594; FE-24: the shared
       PracticeAudiencePicker -- kinds radio + target chips for BOTH
       targeted kinds): student groups and schools. No SVG mock exists --
       MINIMAL DS-language design.
       ================================================================ -->
  <div v-if="form.is_personal" class="create-practice__section">
    <h2 class="velo-section-title">
      {{ t('masterScreens.personal.forWhom') }}<span class="cp-req">*</span>
    </h2>

    <div>
      <VCard class="create-practice__repeat" padding="none">
        <slot name="addressee" />
      </VCard>
    </div>
  </div>
  <div v-else class="create-practice__section">
    <h2 class="velo-section-title">
      {{ t('masterScreens.createPractice.fields.audience') }}
    </h2>

    <div>
      <VCard class="create-practice__repeat" padding="none">
        <slot name="audience" />
      </VCard>
    </div>
  </div>

  <!-- ================================================================
       Payment: free or paid (back by the owner, 10.12 -- FE-420; it was
       removed on 2026-06-18). The price is required for a paid practice,
       hence the star then.
       ================================================================ -->
  <div class="create-practice__section">
    <h2 class="velo-section-title">
      {{ t('masterScreens.createPractice.sections.payment')
      }}<span v-if="!form.is_free" class="cp-req">*</span>
    </h2>

    <PracticePaymentFields
      v-model:is-free="form.is_free"
      v-model:price="form.price_raw"
      :name="t('masterScreens.createPractice.sections.payment')"
      :paid-offered="paidOffered"
      :error="errors.price"
    />
  </div>

  <!-- ================================================================
       Description (textarea + 2 single-line ones; optional → no seal)
       ================================================================ -->
  <div class="create-practice__section create-practice__section--desc">
    <h2 class="velo-section-title">
      {{ t('masterScreens.createPractice.fields.description') }}
    </h2>

    <div>
      <VTextarea
        v-model="form.description"
        :placeholder="aboutPlaceholder ?? t('masterScreens.createPractice.fields.about')"
        :rows="4"
        :error="errors.description"
        autogrow
      />
    </div>

    <!-- 1-row start (rows=1) = the VInput height these were before; auto-grow
         past one line per the create-screen SVG (operator Q1=A). -->
    <div>
      <VTextarea
        v-model="form.contraindications"
        :placeholder="t('masterScreens.createPractice.fields.contraindications')"
        :rows="1"
        :error="errors.contraindications"
        autogrow
      />
    </div>

    <div>
      <VTextarea
        v-model="form.what_to_prepare"
        :placeholder="t('masterScreens.createPractice.fields.whatToBring')"
        :rows="1"
        :error="errors.what_to_prepare"
        autogrow
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { isDifficultyShown } from '@/utils/sessionDifficulty'
import { t } from '@/locales'
import {
  VCard,
  VCheckbox,
  VDayPicker,
  VFieldError,
  VInput,
  VRadioGroup,
  VSelect,
  VTextarea,
  inputKindAttrs,
} from '@/components/ui'
import PracticePaymentFields from '@/components/shared/PracticePaymentFields.vue'
import PracticeSchedulePicker from '@/components/shared/PracticeSchedulePicker.vue'
import PracticeServiceKindField from '@/components/shared/PracticeServiceKindField.vue'
import PracticeTaxonomyFields from '@/components/shared/PracticeTaxonomyFields.vue'
import { useKeyboardFieldScroll } from '@/composables/useKeyboardFieldScroll'
import type { PracticeCreateFields } from '@/composables/usePracticeCreateFields'
import { PRACTICE_TITLE_MAX_CHARS } from '@/composables/usePracticeForm'
import { countDraft } from '@/utils/inputRules'

const props = defineProps<{
  /** The model (usePracticeCreateFields). Read once: the screen keeps it. */
  fields: PracticeCreateFields
  /** A read the pickers wait for failed: they offer Retry (`retryPickers`). */
  pickersFailed: boolean
  /** The description placeholder, when the reader is not the practice's master. */
  aboutPlaceholder?: string
  /** The personal format is on offer: the master's own practice, outside a school. */
  personalOffered?: boolean
}>()

const emit = defineEmits<{ retryPickers: [] }>()

const { form, errors, paidOffered, durationChoices } = props.fields
const {
  directionOptions,
  styleOptions,
  directionHint,
  styleHint,
  refusals,
  catalogLoading,
  onDirectionChange,
  onStyleChange,
} = props.fields.taxonomy
const {
  state: serviceKindState,
  options: serviceKindOptions,
  hint: serviceKindHint,
  refusal: serviceKindRefusal,
  reload: reloadServiceKinds,
  onPicked: onServiceKindPicked,
} = props.fields.serviceKind

// Lift the focused field above the soft keyboard once it settles (shared M5
// composable — replaces the bespoke 300ms scrollFieldIntoView, K3).
const { onFieldFocus } = useKeyboardFieldScroll()

function onPlaces(typed: string): void {
  form.max_participants_raw = countDraft(typed, form.max_participants_raw)
}

// A native input, not VInput: what the model refuses is put back by hand.
function onRepeatCount(event: Event): void {
  const el = event.target as HTMLInputElement
  const next = countDraft(el.value, String(form.recurrence_count ?? ''))
  form.recurrence_count = next === '' ? null : Number(next)
  el.value = next
}

// -- Recurrence period options. The on/off toggle drives
// practice_type (series/live); when on, period/days/end build a RecurrenceSpec
// sent to the series engine (E3). --
const RECURRENCE_OPTIONS = [
  { label: t('masterScreens.createPractice.recurrence.daily'), value: 'daily' },
  { label: t('masterScreens.createPractice.recurrence.weekly'), value: 'weekly' },
  { label: t('masterScreens.createPractice.recurrence.biweekly'), value: 'biweekly' },
]

// Series end condition: never / until_date / after_count → RecurrenceSpec.end.
const RECURRENCE_END_OPTIONS = [
  { label: t('masterScreens.createPractice.recurrence.never'), value: 'never' },
  { label: t('masterScreens.createPractice.picker.date'), value: 'until_date' },
  { label: t('masterScreens.createPractice.recurrence.afterCount'), value: 'after_count' },
]

// Difficulty — local masculine-gender labels agreeing with the word "level"
// (Q1=B); the global DIFFICULTY_LABEL (feminine, agreeing with "practice")
// stays untouched.
const difficultyShown = isDifficultyShown()

const DIFFICULTY_OPTIONS_CREATE = [
  { value: 'beginner', label: t('masterScreens.createPractice.difficulty.beginner') },
  { value: 'medium', label: t('masterScreens.createPractice.difficulty.medium') },
  { value: 'high', label: t('masterScreens.createPractice.difficulty.high') },
]
</script>

<style scoped src="./practiceFormSections.css"></style>
