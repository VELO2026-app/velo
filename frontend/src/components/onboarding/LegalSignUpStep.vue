<!--
  VELO Frontend -- LegalSignUpStep (FE-195)

  The step of a sign-up where the person accepts the legal documents: the way
  back, what is asked, the documents with their consent (LegalConsentBlock) and
  the button. Two sign-ups show it: the onboarding, as its last step
  (OnboardingView), and the sign-up by email, between the details and the code
  (EmailRegisterForm).

  The step sends nothing: `submit` comes from a press of the button, which is
  shut until the documents are accepted. After a failure the parent words it in
  `error`, the consent stays, and the button offers to try again.

  Design: Figma 5120:11021, DSGN-30.
-->

<template>
  <section class="legal-step" data-testid="legal-step">
    <div class="legal-step__bar">
      <VBackButton :disabled="saving" @click="emit('back')" />
      <span>{{ t('legal.signUp.section') }}</span>
    </div>

    <div class="legal-step__body velo-kbd-scroll">
      <!-- The button that led here is gone: the focus comes to the step. -->
      <h2 ref="titleEl" class="legal-step__title" tabindex="-1">{{ t('legal.signUp.title') }}</h2>
      <p class="legal-step__hint">
        {{ byEmail ? t('legal.signUp.hintEmail') : t('legal.signUp.hint') }}
      </p>
      <LegalConsentBlock
        v-model="accepted"
        class="legal-step__documents"
        set="user"
        :disabled="saving"
        :signed-out="byEmail"
      />
      <p v-if="error" class="legal-step__error" role="alert">{{ error }}</p>
    </div>

    <VButton
      block
      class="legal-step__action"
      :loading="saving"
      :disabled="accepted === null"
      @click="emit('submit')"
    >
      {{ error && accepted ? t('common.retry') : t('legal.signUp.continue') }}
    </VButton>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { AcceptedDocument } from '@/api/legal'
import LegalConsentBlock from '@/components/shared/LegalConsentBlock.vue'
import { VBackButton, VButton } from '@/components/ui'
import { t } from '@/locales'

const {
  saving = false,
  error = '',
  byEmail = false,
} = defineProps<{
  /** A request of the parent is in flight. */
  saving?: boolean
  /** Why the last press did not go through, as a phrase. */
  error?: string
  /** The sign-up by email: its own hint, and no account yet. */
  byEmail?: boolean
}>()

const accepted = defineModel<AcceptedDocument[] | null>({ required: true })

const emit = defineEmits<{ back: []; submit: [] }>()

const titleEl = ref<HTMLElement | null>(null)
onMounted(() => titleEl.value?.focus())
</script>

<style scoped>
.legal-step {
  display: flex;
  flex: 1;
  flex-direction: column;
  width: 100%;
  max-width: var(--velo-content-width);
  min-height: 0;
  margin: 0 auto;
  color: var(--velo-text-primary);
  font-family: var(--font-body);
  text-align: left;
}

.legal-step__bar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--space-3);
  margin-top: var(--velo-gap-6);
  font-size: var(--velo-fs-16);
}

/* ROOT-LOCK: the documents scroll, the way back and the button stay. */
.legal-step__body {
  flex: 1;
  min-height: 0;
  margin-top: var(--space-5);
  padding: var(--velo-size-40) 0 var(--space-5);
  overflow-y: auto;
}

.legal-step__title {
  margin: 0;
  font-size: var(--velo-fs-32);
  font-weight: var(--velo-fw-body);
  line-height: 1.2;
}

.legal-step__title:focus {
  outline: none;
}

.legal-step__hint {
  margin: var(--space-3) 0 0;
  font-size: var(--velo-fs-18);
  line-height: 1.5;
}

.legal-step__documents {
  margin-top: var(--space-5);
}

.legal-step__error {
  margin: var(--velo-gap-10) 0 0;
  color: var(--velo-error);
  font-size: var(--velo-fs-14);
  line-height: 1.5;
}

.legal-step__action {
  flex-shrink: 0;
  margin-bottom: var(--velo-gap-21);
}
</style>
