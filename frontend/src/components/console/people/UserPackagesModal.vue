<!--
  VELO Frontend -- UserPackagesModal (FE-437)

  The web console: one person's packages of sessions (GET /admin/packages?
  user_id=) and the return of a package's unbooked sessions to their balance
  (POST /admin/packages/{id}/refund-remainder, BE-307). Opened from a row of
  the users table.

  Each package: the master, the price of one session (only for an admin who may
  see money), the counts -- bought, left, available to book, booked --, the day
  and the status: active, used up, or the remainder returned.

  MONEY. The return is irreversible, so it is confirmed first. The API answers
  no amount, and the console adds nothing up: the confirm names "N × the price
  of one session". The person books and cancels meanwhile, so the list is read
  again before the confirm opens, and the confirm speaks of the row as the list
  says it now. Booked sessions are not returned and the text says so. A press
  whose answer never came says it is unknown and re-reads the list, which shows
  what happened; the server refuses a second return (package_refunded).

  A role that only views Finance (demo builds) reads the list and returns
  nothing, and nobody is offered the return before the levels are here.
-->

<template>
  <VModal :open="open" @close="onClose">
    <h2 class="user-packages__title velo-type-title">{{ t('console.packages.title') }}</h2>
    <p class="user-packages__person">{{ name }}</p>

    <ConsoleLoading v-if="loading" />
    <div v-else-if="failed" class="user-packages__failed">
      <p role="alert">{{ t('console.packages.loadFailed') }}</p>
      <VButton size="sm" @click="query.refetch()">{{ t('common.retry') }}</VButton>
    </div>
    <p v-else-if="items.length === 0" class="user-packages__empty">
      {{ t('console.packages.empty') }}
    </p>

    <ul v-else class="user-packages__list">
      <li
        v-for="item in items"
        :key="item.id"
        class="user-packages__item"
        data-testid="package-row"
      >
        <div class="user-packages__head">
          <PackageMasterLabel
            :master-id="item.master_id"
            :fallback="t('console.packages.master')"
          />
          <ConsoleBadge :tone="statusOf(item).tone">{{ statusOf(item).text }}</ConsoleBadge>
        </div>
        <p v-if="maySeeMoney()" class="user-packages__line">
          {{ t('console.packages.price', { price: priceOf(item) }) }}
        </p>
        <p class="user-packages__line">
          {{
            t('console.packages.counts', {
              bought: item.sessions_bought,
              left: item.sessions_left,
              available: item.sessions_available,
              booked: item.sessions_booked,
            })
          }}
        </p>
        <p class="user-packages__line user-packages__line--muted">
          {{ t('console.packages.boughtAt', { date: formatDay(item.created_at) }) }}
        </p>
        <VButton
          v-if="returnable(item)"
          variant="secondary"
          size="sm"
          data-testid="package-refund"
          :loading="checkingId === item.id"
          :disabled="checkingId !== null"
          @click="askRefund(item.id)"
        >
          {{ t('console.packages.refund') }}
        </VButton>
      </li>
    </ul>
  </VModal>

  <VConfirmDialog
    :open="shown !== null"
    :title="t('console.packages.confirmTitle')"
    :message="confirmMessage"
    :confirm-label="t('console.packages.confirmLabel')"
    :loading="refunding"
    @confirm="doRefund"
    @cancel="closeConfirm"
  />
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VConfirmDialog, VModal } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import { DASH, formatDay } from '@/components/console/people/peopleTable'
import PackageMasterLabel from '@/components/console/people/PackageMasterLabel.vue'
import { ApiResponseError } from '@/api/client'
import { refundPackageRemainder } from '@/api/adminPackages'
import type { PackageResponse } from '@/api/types'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import {
  ADMIN_INVALIDATES,
  adminUserPackagesQuery,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { invalidateKeys } from '@/composables/queries/invalidation'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { t } from '@/locales'
import type { ConsoleTone } from '@/utils/console/tone'
import { formatMoney } from '@/utils/format'

const props = defineProps<{
  /** The person whose packages are shown; kept while the window closes. */
  userId: string
  name: string
  open: boolean
}>()

const emit = defineEmits<{ close: [] }>()

const toast = useToast()
const queryCache = useQueryCache()
const { manages, maySeeMoney } = useConsoleAccess()

const query = useQuery(() =>
  adminUserPackagesQuery({ userId: props.userId, enabled: props.open && props.userId !== '' }),
)
const { loading, failed } = screenQueryState(query)
const items = computed(() => query.data.value ?? [])

/** The package asked about, by id: its figures are read from the list as it is. */
const targetId = ref<string | null>(null)
/** The package whose list is being read again, before its confirm opens. */
const checkingId = ref<string | null>(null)
/** The row as it was sent: the dialog keeps its words while the return runs. */
const sent = shallowRef<PackageResponse | null>(null)
const refunding = computed(() => sent.value !== null)

/** What the confirm is about: the sent row, else the asked one while it can still be returned. */
const shown = computed(
  () =>
    sent.value ??
    items.value.find((item) => item.id === targetId.value && returnable(item)) ??
    null,
)

// A row that stopped being returnable is not asked about again when it turns
// returnable later.
watch(shown, (row) => {
  if (row === null) targetId.value = null
})

// Another person, or the window gone: a confirm left behind would return
// somebody else's package.
watch(
  () => [props.userId, props.open],
  () => {
    targetId.value = null
  },
)

onFailedRequest(
  query,
  (e) => {
    // The read before a confirm says its own failure.
    if (checkingId.value === null) {
      toast.error(extractApiError(e, t('console.packages.loadFailed')))
    }
  },
  () => props.userId,
)

function priceOf(item: PackageResponse): string {
  return formatMoney(item.price_cents, item.currency)
}

function statusOf(item: PackageResponse): { tone: ConsoleTone; text: string } {
  if (item.status === 'refunded') {
    const date = item.refunded_at ? formatDay(item.refunded_at) : DASH
    return { tone: 'muted', text: t('console.packages.refunded', { date }) }
  }
  return item.sessions_left > 0
    ? { tone: 'success', text: t('console.packages.active') }
    : { tone: 'muted', text: t('console.packages.used') }
}

/**
 * Unbooked sessions of an active package, for an admin who may move money.
 * maySeeMoney() is false while the levels are not here (demo builds), where
 * manages() alone would still say yes.
 */
function returnable(item: PackageResponse): boolean {
  return (
    item.status === 'active' && item.sessions_available > 0 && maySeeMoney() && manages('finance')
  )
}

const confirmMessage = computed(() => {
  const item = shown.value
  if (!item) return ''
  return t('console.packages.confirm', {
    amount: t('console.packages.amount', {
      count: item.sessions_available,
      price: priceOf(item),
    }),
    booked: item.sessions_booked,
  })
})

function onClose(): void {
  if (refunding.value) return
  emit('close')
}

function closeConfirm(): void {
  if (refunding.value) return
  targetId.value = null
}

/** Read the list again, then ask: the confirm names the sessions as they are now. */
async function askRefund(id: string): Promise<void> {
  if (checkingId.value !== null) return
  const userId = props.userId
  checkingId.value = id
  const state = await query.refetch()
  checkingId.value = null
  // Another person, or the window gone, while the list was on its way.
  if (userId !== props.userId || !props.open) return
  if (state.status === 'error') {
    toast.error(t('console.packages.recheckFailed'))
    return
  }
  const row = items.value.find((item) => item.id === id)
  if (row && returnable(row)) targetId.value = id
  else if (row?.status === 'refunded') toast.error(t('console.packages.refusal.package_refunded'))
  else toast.error(t('console.packages.refusal.package_empty'))
}

const refund = useAdminMutation('refundPackage', (packageId: string) =>
  refundPackageRemainder(packageId),
)

/** The words of a failed return; anything without an answer is unknown. */
function failureText(e: unknown): string {
  if (!(e instanceof ApiResponseError) || e.status >= 500) {
    return t('console.packages.unknown')
  }
  switch (e.code) {
    case 'package_empty':
      return t('console.packages.refusal.package_empty')
    case 'package_refunded':
      return t('console.packages.refusal.package_refunded')
    case 'package_not_found':
      return t('console.packages.refusal.package_not_found')
  }
  return extractApiError(e, t('console.packages.failed'))
}

async function doRefund(): Promise<void> {
  const item = shown.value
  if (!item || refunding.value) return
  sent.value = item
  try {
    await refund.mutateAsync(item.id)
    toast.success(t('console.packages.success'))
  } catch (e) {
    toast.error(failureText(e))
    // What the list says now is out of date either way.
    void invalidateKeys(queryCache, ADMIN_INVALIDATES.refundPackage)
  } finally {
    sent.value = null
    targetId.value = null
  }
}
</script>

<style scoped>
.user-packages__title {
  font-family: var(--font-body);
  color: var(--velo-text-primary);
  margin: 0 0 var(--space-1);
}

.user-packages__person {
  margin: 0 0 var(--velo-gap-15);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.user-packages__empty,
.user-packages__failed {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.user-packages__failed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
}

.user-packages__failed p {
  margin: 0;
}

.user-packages__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.user-packages__item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  padding: var(--space-3) 0;
  font-family: var(--font-body);
  color: var(--velo-text-primary);
}

.user-packages__item + .user-packages__item {
  border-top: 1px solid var(--velo-border-light);
}

.user-packages__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  width: 100%;
  font-size: var(--velo-fs-16);
}

.user-packages__line {
  margin: 0;
  font-size: var(--velo-fs-14);
}

.user-packages__line--muted {
  color: var(--velo-text-secondary);
}
</style>
