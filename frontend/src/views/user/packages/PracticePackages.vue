<!--
  VELO Frontend -- PracticePackages (FE-437)

  The packages block of a paid practice page: what the person already has for
  this master at this price, and the purchase of a new one.

  A package pays paid sessions of its master at its price (BE-307), so only
  such packages are listed. The purchase is offered where the server takes it:
  a scheduled or live practice that has not started, never one's own, and not
  where a company pays the client's booking (FE-459, useSelfPays). The rest of
  the refusals -- and a company that started paying since the page asked --
  are the server's to tell, in the window. Instances without the payments
  option have neither (the routes answer 404).

  A failed read is an error with Retry, never an empty block that reads as "no
  packages" and invites a second purchase (FE-242); a failed refresh over a
  held answer says the block may be out of date.
-->

<template>
  <div
    v-if="offered && (failed || refreshFailed || mine.length > 0 || offerable || open)"
    class="practice-packages"
  >
    <!-- `open` above: an answer that hides the offer must not take the open window with it. -->
    <VCard
      v-if="failed || refreshFailed"
      class="practice-packages__failed"
      padding="none"
      data-testid="practice-packages-failed"
    >
      <span>
        {{
          failed ? t('user.screens.packages.loadFailed') : t('user.screens.packages.refreshFailed')
        }}
      </span>
      <VButton size="sm" variant="secondary" @click="retry">{{ t('common.retry') }}</VButton>
    </VCard>

    <VCard
      v-for="item in mine"
      :key="item.id"
      class="practice-packages__mine"
      padding="none"
      data-testid="practice-package"
    >
      <span>
        {{
          t('user.screens.packages.practice.mine', {
            left: item.sessions_left,
            bought: item.sessions_bought,
          })
        }}
      </span>
      <span v-if="item.sessions_booked > 0" class="practice-packages__booked">
        {{ t('user.screens.packages.practice.booked', { booked: item.sessions_booked }) }}
      </span>
    </VCard>

    <VButton
      v-if="offerable"
      variant="secondary"
      size="lg"
      block
      data-testid="practice-buy-package"
      @click="open = true"
    >
      {{ t('user.screens.packages.practice.buy') }}
    </VButton>

    <PackagePurchaseModal
      :practice="practice"
      :open="open"
      @close="open = false"
      @bought="open = false"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { VButton, VCard } from '@/components/ui'
import type { PracticeResponse } from '@/api/types'
import { useMyPackages, useSelfPays } from '@/composables/queries/packages'
import { useNow } from '@/composables/useNow'
import { t } from '@/locales'
import { isOptionEnabled } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'
import PackagePurchaseModal from '@/views/user/packages/PackagePurchaseModal.vue'

const props = defineProps<{ practice: PracticeResponse }>()

const authStore = useAuthStore()
const now = useNow(60_000)
const open = ref(false)

const paymentsOn = isOptionEnabled('payments')
/** Whether packages concern this practice at all: a paid one of somebody else. */
const offered = computed(
  () =>
    paymentsOn &&
    !props.practice.is_free &&
    props.practice.price_cents > 0 &&
    props.practice.master_id !== authStore.user?.id,
)

const { packages, failed, refreshFailed, retry } = useMyPackages(() => offered.value)

const mine = computed(() =>
  packages.value.filter(
    (p) =>
      p.status === 'active' &&
      p.sessions_left > 0 &&
      p.master_id === props.practice.master_id &&
      p.price_cents === props.practice.price_cents,
  ),
)

/** The server sells from a practice that can still be booked. */
const buyable = computed(
  () =>
    (props.practice.status === 'scheduled' || props.practice.status === 'live') &&
    new Date(props.practice.scheduled_at).getTime() > now.value,
)

const selfPays = useSelfPays(
  () => props.practice.id,
  () => offered.value && buyable.value,
)
const offerable = computed(() => buyable.value && selfPays.value)
</script>

<style scoped>
.practice-packages {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.practice-packages__mine {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3) var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
}

.practice-packages__failed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.practice-packages__booked {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
