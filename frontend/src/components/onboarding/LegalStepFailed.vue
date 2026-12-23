<!--
  VELO Frontend -- LegalStepFailed (FE-195)

  What stands in the place of the documents step while its code did not come:
  the way back and a retry. OnboardingView gives it to the lazy LegalSignUpStep
  as its error component, so it gets the step's own listeners (`back`) and one
  more (`retry`). It is in the startup bundle: hence no LoadErrorState, whose
  VEmptyState brings its pictures along (11 kB gzip).

  A lost chunk reloads the page first (platform/chunk-reload.ts); this is met
  when that reload is spent.
-->

<template>
  <section class="legal-failed">
    <VBackButton @click="emit('back')" />
    <div class="legal-failed__state" role="alert" data-testid="screen-error">
      <p class="legal-failed__title">{{ t('common.loadError') }}</p>
      <VButton size="sm" @click="emit('retry')">{{ t('common.retry') }}</VButton>
    </div>
  </section>
</template>

<script setup lang="ts">
import { VBackButton, VButton } from '@/components/ui'
import { t } from '@/locales'

// The step's props come too: they are not this screen's attributes.
defineOptions({ inheritAttrs: false })

const emit = defineEmits<{ back: []; retry: [] }>()
</script>

<style scoped>
.legal-failed {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: flex-start;
  width: 100%;
  max-width: var(--velo-content-width);
  margin: 0 auto;
  padding-top: var(--velo-gap-6);
}

.legal-failed__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  align-self: stretch;
  gap: var(--space-3);
  margin: auto 0;
}

.legal-failed__title {
  margin: 0;
  color: var(--velo-text-primary);
  font-size: var(--velo-fs-18);
}
</style>
