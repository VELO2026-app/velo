<!--
  VELO Frontend -- MyPackagesSection (FE-437)

  The client's packages with sessions left, on the profile screen: the master,
  how many sessions are left of how many bought, how many of them are booked,
  the price of one. A tap opens the master's public page, where the sessions
  are booked. A package with nothing left is history and is not listed; one an
  admin returned stays while it still has booked sessions.

  The section is drawn only when there is something to say: nothing for a
  person who never bought a package. A failed read is an error with Retry,
  never an empty list that looks like "no packages" (FE-242), and a failed
  refresh over a held list says it may be out of date. Instances without the
  payments option have no section and ask nothing.
-->

<template>
  <section
    v-if="failed || refreshFailed || items.length > 0"
    class="my-packages"
    data-testid="my-packages"
  >
    <h2 class="my-packages__title">{{ t('user.screens.packages.profile.title') }}</h2>

    <VCard v-if="failed || refreshFailed" class="my-packages__failed" padding="none">
      <span>
        {{
          failed ? t('user.screens.packages.loadFailed') : t('user.screens.packages.refreshFailed')
        }}
      </span>
      <VButton size="sm" @click="retry">{{ t('common.retry') }}</VButton>
    </VCard>

    <button
      v-for="item in items"
      :key="item.id"
      type="button"
      class="my-packages__card"
      data-testid="my-package"
      @click="openMaster(item.master_id)"
    >
      <span class="my-packages__master">
        <PackageMasterName
          :master-id="item.master_id"
          :fallback="t('user.screens.packages.profile.master')"
        />
        <VBadge v-if="item.status === 'refunded'" variant="info">
          {{ t('user.screens.packages.profile.refunded') }}
        </VBadge>
      </span>
      <span class="my-packages__left">
        {{
          t('user.screens.packages.profile.left', {
            left: item.sessions_left,
            bought: item.sessions_bought,
          })
        }}
      </span>
      <span class="my-packages__meta">
        {{
          t('user.screens.packages.profile.price', {
            price: formatMoney(item.price_cents, item.currency),
          })
        }}
        <template v-if="item.sessions_booked > 0">
          · {{ t('user.screens.packages.profile.booked', { booked: item.sessions_booked }) }}
        </template>
      </span>
    </button>
  </section>
</template>

<script setup lang="ts">
import { computed, onActivated } from 'vue'
import { useRouter } from 'vue-router'
import { VBadge, VButton, VCard } from '@/components/ui'
import PackageMasterName from '@/views/user/packages/PackageMasterName.vue'
import { useMyPackages } from '@/composables/queries/packages'
import { t } from '@/locales'
import { isOptionEnabled } from '@/platform/instance'
import { formatMoney } from '@/utils/format'

const router = useRouter()
const paymentsOn = isOptionEnabled('payments')

const { packages, failed, refreshFailed, retry } = useMyPackages(() => paymentsOn)
const items = computed(() => packages.value.filter((p) => p.sessions_left > 0))

// The profile is a tab root kept alive: a return asks again (the first
// activation is the mount itself), as the stats beside it do.
let activations = 0
onActivated(() => {
  if (activations++ > 0 && paymentsOn) void retry()
})

function openMaster(id: string): void {
  void router.push({ name: 'user-master-public', params: { id } })
}
</script>

<style scoped>
.my-packages {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.my-packages__title {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
}

.my-packages__card,
.my-packages__failed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  width: 100%;
  padding: var(--space-3) var(--space-4);
  border: 0;
  border-radius: var(--radius-md);
  background: var(--velo-bg-card-solid);
  font-family: var(--font-body);
  color: var(--velo-text-primary);
  text-align: left;
}

.my-packages__card {
  cursor: pointer;
}

.my-packages__master {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  width: 100%;
  font-size: var(--velo-fs-16);
}

.my-packages__left {
  font-size: var(--velo-fs-20);
}

.my-packages__meta {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
