<!--
  VELO Frontend -- PracticePackages (FE-437)

  The packages block of a paid practice page: what the person already has for
  this master at this price, and the purchase of a new one.

  A package pays paid sessions of its master at its price (BE-307), so only
  such packages are listed. The purchase is offered where the server takes it:
  a scheduled or live practice that has not started, never one's own. Company
  payers and the rest of the refusals are the server's to tell, in the window.
  Instances without the payments option have neither (the routes answer 404).
-->

<template>
  <div v-if="offered && (mine.length > 0 || buyable)" class="practice-packages">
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
      v-if="buyable"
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
      @bought="onBought"
      @unsure="query.refetch()"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VCard } from '@/components/ui'
import type { PracticeResponse } from '@/api/types'
import { myPackagesQuery } from '@/composables/queries/packages'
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

const query = useQuery(() => myPackagesQuery(offered.value))

const mine = computed(() =>
  (query.data.value ?? []).filter(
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

function onBought(): void {
  open.value = false
  void query.refetch()
}

/** Re-read the packages after something else spent or returned a session. */
async function refresh(): Promise<void> {
  if (offered.value) await query.refetch()
}

defineExpose({ refresh })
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

.practice-packages__booked {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
