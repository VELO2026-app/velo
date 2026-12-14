<!--
  VELO Frontend -- WaitlistConfirmView: the spot-freed screen
  (i18n:user.screens.waitlistConfirm.leadLine; Links, 3 October)

  Route: /user/waitlist/:id (waitlist-confirm). Reached from the
  waitlist.spot_available notification -- the bell row and the Telegram
  button (confirm_waitlist__<waitlist_id>). Before this screen nothing on the
  front could confirm a freed spot.

  The entry comes from GET /waitlist/me (found by id) -- the practice and
  the confirmation deadline (the lead line,
  i18n:user.screens.waitlistConfirm.leadLine, carries the "until" date).
  The confirm CTA (i18n:user.screens.waitlistConfirm.confirm.cta) ->
  POST /waitlist/{id}/confirm -> the
  practice page. Every other state says what it is, with a way to the
  practice:
    notified, deadline ahead -> the confirm button
    notified, deadline passed -> the expired label
                                 (i18n:user.screens.waitlistConfirm.state.expired;
                                 the server
                                 expires it lazily, on the next confirm)
    expired   -> i18n:user.screens.waitlistConfirm.state.expired
    converted -> i18n:user.screens.waitlistConfirm.state.confirmed
    waiting   -> i18n:user.screens.waitlistConfirm.state.pending
    not found -> i18n:user.screens.waitlistConfirm.notFound.title (no
                 practice to link: back to the app)
  A 400 on confirm does not say which case it was (expired / spot taken /
  not notified) -- the screen re-reads the entry and shows its state; a 404
  is «not found»; anything else is the error toast, the button stays.

  FE-437: confirming charges a paid practice, so with payments on the screen
  says who pays before the press -- a package of sessions, the person's company
  or their balance (the quote of POST preview-purchase, the same decision the
  confirmation takes). A quote that never came says so; the button stays.
-->

<template>
  <div class="waitlist-confirm">
    <VHeader :title="t('user.screens.waitlistConfirm.title')" show-back @back="goBack" />

    <div v-if="loading" class="waitlist-confirm__state" role="status"><VLoader /></div>

    <VEmptyState v-else-if="loadFailed" icon="warning" :title="t('common.loadError')">
      <template #action>
        <VButton size="sm" @click="load">{{ t('common.retry') }}</VButton>
      </template>
    </VEmptyState>
    <VEmptyState
      v-else-if="!entry"
      icon="warning"
      :title="t('user.screens.waitlistConfirm.notFound.title')"
      :description="t('user.screens.waitlistConfirm.notFound.text')"
    >
      <template #action>
        <VButton size="sm" @click="goHome">{{ t('common.backHome') }}</VButton>
      </template>
    </VEmptyState>

    <template v-else>
      <VCard class="waitlist-confirm__card">
        <h2 class="waitlist-confirm__title">{{ entry.practice.title }}</h2>
        <p class="waitlist-confirm__meta">
          {{ formatFeedDateTime(entry.practice.scheduled_at, entry.practice.timezone) }}
          <template v-if="entry.practice.master_name"> · {{ entry.practice.master_name }}</template>
        </p>
      </VCard>

      <div v-if="state === 'open'" class="waitlist-confirm__body">
        <p class="waitlist-confirm__lead">
          {{ t('user.screens.waitlistConfirm.leadLine') }}
          <b>{{ formatFeedDateTime(entry.expires_at!, entry.practice.timezone) }}</b>.
        </p>
        <p v-if="payerNote" class="waitlist-confirm__lead" data-testid="waitlist-payer">
          {{ payerNote }}
        </p>
        <VButton block :loading="confirming" @click="onConfirm">{{
          t('user.screens.waitlistConfirm.confirm.cta')
        }}</VButton>
      </div>

      <div v-else class="waitlist-confirm__body">
        <p class="waitlist-confirm__lead" data-state>{{ STATE_TEXT[state] }}</p>
        <VButton block variant="secondary" @click="openPractice">{{
          t('user.screens.waitlistConfirm.openPractice')
        }}</VButton>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { historyHasBack } from '@/platform/history'
import { routeParam } from '@/router/routeParam'
import { getMyWaitlist } from '@/api/waitlist'
import { useConfirmWaitlist } from '@/composables/queries/bookings'
import { ApiResponseError } from '@/api/client'
import { previewPurchase } from '@/api/bookings'
import type { PracticeSummary, WaitlistStatus, WaitlistWithPracticeResponse } from '@/api/types'
import { isOptionEnabled } from '@/platform/instance'
import { VButton, VCard, VEmptyState, VLoader } from '@/components/ui'
import { VHeader } from '@/components/layout'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatFeedDateTime, formatMoney } from '@/utils/format'

type State = 'open' | 'expired' | 'converted' | 'waiting' | 'gone'

const STATE_TEXT: Record<Exclude<State, 'open'>, string> = {
  expired: t('user.screens.waitlistConfirm.state.expired'),
  converted: t('user.screens.waitlistConfirm.state.confirmed'),
  waiting: t('user.screens.waitlistConfirm.state.pending'),
  gone: t('user.screens.waitlistConfirm.state.unavailable'),
}

const route = useRoute()
const router = useRouter()
const toast = useToast()
const confirmSpot = useConfirmWaitlist()
const waitlistId = computed(() => routeParam(route, 'id'))

const entry = ref<WaitlistWithPracticeResponse | null>(null)
const loading = ref(true)
/** The entry could not be read: an error state with Retry, not "not found" (FE-242). */
const loadFailed = ref(false)
const confirming = ref(false)
/** Who pays the confirmation, as a sentence; '' while unknown or nothing to pay. */
const payerNote = ref('')

// The states of the statuses that need no clock; `notified` depends on expiry.
const STATE_BY_STATUS: Record<Exclude<WaitlistStatus, 'notified'>, State> = {
  expired: 'expired',
  converted: 'converted',
  waiting: 'waiting',
  left: 'gone',
  declined: 'gone',
  removed: 'gone',
}

const state = computed((): State => {
  const e = entry.value
  if (!e) return 'gone'
  if (e.status === 'notified') {
    return e.expires_at && new Date(e.expires_at).getTime() > Date.now() ? 'open' : 'expired'
  }
  // A status this build does not know reads as unavailable, with its text.
  return STATE_BY_STATUS[e.status] ?? 'gone'
})

async function load(): Promise<void> {
  loading.value = true
  loadFailed.value = false
  try {
    // Read before the await: the screen may be gone when the answer arrives.
    const id = waitlistId.value
    const page = await getMyWaitlist({ limit: 100 })
    entry.value = page.items.find((item) => item.id === id) ?? null
    if (entry.value && state.value === 'open') void readPayer(entry.value.practice)
  } catch (e) {
    entry.value = null
    loadFailed.value = true
    toast.error(extractApiError(e, t('user.screens.waitlistConfirm.toast.loadFailed')))
  } finally {
    loading.value = false
  }
}

/** Ask who would pay (FE-437). Not awaited by the screen: the confirm button
 *  does not wait for the sentence beside it. */
async function readPayer(practice: PracticeSummary): Promise<void> {
  payerNote.value = ''
  if (!isOptionEnabled('payments') || practice.is_free) return
  try {
    const quote = await previewPurchase(practice.id)
    if (quote.package_id) payerNote.value = t('user.screens.packages.booking.pays')
    else if (quote.company_school_id) {
      payerNote.value = t('user.screens.packages.booking.company')
    } else {
      payerNote.value = t('user.screens.packages.booking.balance', {
        price: formatMoney(quote.paid_cents, quote.currency),
      })
    }
  } catch {
    payerNote.value = t('user.screens.packages.booking.unchecked')
  }
}

async function onConfirm(): Promise<void> {
  if (confirming.value || !entry.value) return
  confirming.value = true
  try {
    await confirmSpot.mutateAsync({ waitlistId: waitlistId.value })
    toast.success(t('user.screens.waitlistConfirm.toast.confirmed'))
    openPractice()
  } catch (e) {
    if (e instanceof ApiResponseError && e.status === 400) {
      await load() // expired / spot taken / not notified -- the entry tells
      return
    }
    if (e instanceof ApiResponseError && e.status === 404) {
      entry.value = null
      return
    }
    toast.error(extractApiError(e, t('user.screens.waitlistConfirm.toast.confirmFailed')))
  } finally {
    confirming.value = false
  }
}

function openPractice(): void {
  if (!entry.value) return
  void router.push({ name: 'practice-detail', params: { id: entry.value.practice_id } })
}

function goHome(): void {
  void router.push({ name: 'user-dashboard' })
}

// FE-425: opened alone at a computer (router/alone.ts) the screen has
// no tab bar: with nothing behind it, "back" leads home.
function goBack(): void {
  if (router.currentRoute.value.meta.alone && !historyHasBack()) {
    void router.replace({ name: 'user-dashboard' })
  } else router.back()
}

onMounted(load)
</script>

<style scoped>
.waitlist-confirm {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4);
}
.waitlist-confirm__state {
  display: flex;
  justify-content: center;
  padding: var(--space-8) 0;
}
.waitlist-confirm__title {
  margin: 0 0 var(--space-1);
  font-size: var(--velo-fs-20);
}
.waitlist-confirm__meta {
  margin: 0;
  color: var(--velo-text-secondary);
}
.waitlist-confirm__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.waitlist-confirm__lead {
  margin: 0;
}
</style>
