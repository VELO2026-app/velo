<!--
  VELO Frontend -- PersonalLinkPanel (FE-445, BE-368)

  The one-time link of a personal practice (practice_type `one_on_one`) and the request that came
  by it, on the screens where the master opens their practice. One card, one state at a time:

    - nobody yet and no open request -> waiting for somebody to follow the link: the link with
      Copy while this session holds it, otherwise a button that issues a new one;
    - an open request                -> who asks, with Approve and Decline. The master alone
      answers: a curator or an admin reads it;
    - an approved request            -> who it is while there is no booking; a booked person is
                                        named by the card and the participants, so no panel;
    - a draft                        -> the link comes after publication.

  Draws nothing for a practice whose addressee was picked from the students, for one that has
  started with no request to speak of, and for a reader who does not manage it (the list of
  requests answers 404).

  The server keeps only a hash of a link, cannot show it twice (queries/personalRequests.ts) and
  does not say whether one was issued at all. A new link stops the previous one, so issuing asks
  first. The one exception is a decline made on this screen: its link is known to be spent. A
  decline read from the list is not: a new link may have been sent since.

  `?link=new` on the route issues the first link at once: the create screen opens the practice
  with it.
-->

<template>
  <section v-if="view.kind !== 'hidden'" class="personal-link" data-testid="personal-link">
    <div v-if="view.kind === 'loading'" class="personal-link__loading">
      <VLoader size="sm" />
    </div>

    <template v-else-if="view.kind === 'failed'">
      <p class="personal-link__text" role="alert">
        {{ t('masterScreens.personalLink.loadFailed') }}
      </p>
      <VButton size="sm" variant="outline" data-testid="personal-link-retry" @click="retry">
        {{ t('common.retry') }}
      </VButton>
    </template>

    <p
      v-else-if="view.kind === 'draft'"
      class="personal-link__text"
      data-testid="personal-link-draft"
    >
      {{ t('masterScreens.personalLink.draft') }}
    </p>

    <template v-else-if="view.kind === 'request'">
      <h2 class="personal-link__title" data-testid="personal-link-request">
        {{ t('masterScreens.personalLink.request.title', { name: view.request.user_name }) }}
      </h2>
      <template v-if="view.answer === 'mine'">
        <p class="personal-link__text">{{ t('masterScreens.personalLink.request.hint') }}</p>
        <div class="personal-link__actions">
          <VButton
            variant="primary"
            block
            :loading="deciding === 'accept'"
            :disabled="deciding !== null"
            data-testid="personal-link-accept"
            @click="onAccept(view.request)"
          >
            {{ t('masterScreens.personalLink.request.accept') }}
          </VButton>
          <VButton
            variant="outline"
            block
            :disabled="deciding !== null"
            data-testid="personal-link-decline"
            @click="declining = view.request"
          >
            {{ t('masterScreens.personalLink.request.decline') }}
          </VButton>
        </div>
      </template>
      <p v-else class="personal-link__text" data-testid="personal-link-no-answer">
        {{
          view.answer === 'late'
            ? t('masterScreens.personalLink.request.late')
            : t('masterScreens.personalLink.request.masterOnly')
        }}
      </p>
    </template>

    <template v-else-if="view.kind === 'accepted'">
      <h2 class="personal-link__title" data-testid="personal-link-accepted">
        {{ t('masterScreens.personalLink.accepted.title', { name: view.name }) }}
      </h2>
      <p v-if="view.booked === false" class="personal-link__text">
        {{ t('masterScreens.personalLink.accepted.notBooked') }}
      </p>
    </template>

    <template v-else-if="view.kind === 'link'">
      <h2 class="personal-link__title" data-testid="personal-link-state">
        {{
          view.declinedName
            ? t('masterScreens.personalLink.link.declined', { name: view.declinedName })
            : t('masterScreens.personalLink.link.waiting')
        }}
      </h2>
      <template v-if="view.url">
        <p class="personal-link__url" data-testid="personal-link-url">{{ view.url }}</p>
        <p class="personal-link__text">{{ t('masterScreens.personalLink.link.hint') }}</p>
        <div class="personal-link__actions">
          <VButton
            variant="primary"
            block
            :loading="copying"
            data-testid="personal-link-copy"
            @click="onCopy(view.url)"
          >
            {{ t('masterScreens.personalLink.link.copy') }}
          </VButton>
          <VButton
            variant="ghost"
            size="sm"
            :disabled="issuing"
            data-testid="personal-link-reissue"
            @click="askToIssue(true)"
          >
            {{ t('masterScreens.personalLink.link.reissue') }}
          </VButton>
        </div>
      </template>
      <template v-else>
        <p class="personal-link__text">
          {{
            view.declinedName
              ? t('masterScreens.personalLink.link.declinedHint')
              : t('masterScreens.personalLink.link.notShownHint')
          }}
        </p>
        <VButton
          :variant="view.declinedName ? 'primary' : 'outline'"
          block
          :loading="issuing"
          data-testid="personal-link-issue"
          @click="onIssue(view.declinedName !== null)"
        >
          {{
            view.declinedName
              ? t('masterScreens.personalLink.link.reissue')
              : t('masterScreens.personalLink.link.issue')
          }}
        </VButton>
      </template>
    </template>

    <div v-if="refreshFailed" class="personal-link__stale" role="status">
      <span>{{ t('masterScreens.personalLink.refreshFailed') }}</span>
      <VButton size="sm" variant="ghost" @click="retry">{{ t('common.retry') }}</VButton>
    </div>
  </section>

  <VConfirmDialog
    :open="reissueOpen"
    :message="
      overShownLink
        ? t('masterScreens.personalLink.link.reissueConfirm')
        : t('masterScreens.personalLink.link.issueConfirm')
    "
    :confirm-label="
      overShownLink
        ? t('masterScreens.personalLink.link.reissueConfirmLabel')
        : t('masterScreens.personalLink.link.issue')
    "
    danger
    :loading="issuing"
    @confirm="issue"
    @cancel="reissueOpen = false"
  />

  <VConfirmDialog
    :open="declining !== null"
    :message="declineMessage"
    :confirm-label="t('masterScreens.personalLink.request.decline')"
    danger
    :loading="deciding === 'decline'"
    @confirm="onDecline"
    @cancel="declining = null"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQueryCache } from '@pinia/colada'
import { VButton, VConfirmDialog, VLoader } from '@/components/ui'
import { ApiResponseError } from '@/api/client'
import {
  acceptOneOnOneRequest,
  declineOneOnOneRequest,
  issueOneOnOneLink,
} from '@/api/oneOnOneMaster'
import { extractApiError } from '@/composables/useApiError'
import { useNow } from '@/composables/useNow'
import { useToast } from '@/composables/useToast'
import { myPracticesChanged } from '@/composables/queries/master'
import {
  forgetPersonalLink,
  heldPersonalLink,
  holdPersonalLink,
  usePersonalRequests,
  writePersonalRequest,
} from '@/composables/queries/personalRequests'
import { useQueryScopeStore } from '@/composables/queries/setup'
import { useAuthStore } from '@/stores/auth'
import { practiceShareMessage } from '@/utils/shareMessage'
import type { AttendanceResponse, OneOnOneRequestResponse, PracticeResponse } from '@/api/types'

const props = defineProps<{
  /** The personal practice. */
  practice: PracticeResponse
  /** Its participants when the screen has read them: they tell a booked person from an approved one. */
  attendance?: AttendanceResponse | null
}>()

const emit = defineEmits<{
  /** The server's state of the practice may have moved: its addressee, its participants. */
  changed: []
}>()

const route = useRoute()
const router = useRouter()
const toast = useToast()
const authStore = useAuthStore()
const queryCache = useQueryCache()
const scope = useQueryScopeStore()
const now = useNow(60_000)

const { requests, loading, failed, notManaged, refreshFailed, retry } = usePersonalRequests(
  () => props.practice.id,
)

/** Who may still ask and be answered: published and not started (the server's own rule). */
const open = computed(
  (): boolean =>
    props.practice.status === 'scheduled' && Date.parse(props.practice.scheduled_at) > now.value,
)

/** The people with a booking that stands; null while the participants are unknown. */
const bookedIds = computed((): Set<string> | null => {
  if (!props.attendance) return null
  return new Set(
    props.attendance.items.filter((i) => i.status !== 'cancelled').map((i) => i.user_id),
  )
})

/** The request approved on this screen: the practice on hand may not name its addressee yet. */
const justAccepted = ref<string | null>(null)
/** The request declined on this screen, until a new link is issued here. */
const justDeclined = ref<string | null>(null)

type View =
  | { kind: 'hidden' }
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'draft' }
  | { kind: 'request'; request: OneOnOneRequestResponse; answer: 'mine' | 'masterOnly' | 'late' }
  | { kind: 'accepted'; name: string; booked: false | null }
  | { kind: 'link'; url: string | null; declinedName: string | null }

const view = computed((): View => {
  const practice = props.practice
  const addressee = practice.addressee_user_id ?? null
  const list = requests.value
  if (list === undefined) {
    // With an addressee the card is most likely not due: no loader that would vanish.
    if (notManaged.value || addressee) return { kind: 'hidden' }
    if (failed.value) return { kind: 'failed' }
    return loading.value ? { kind: 'loading' } : { kind: 'hidden' }
  }

  const waiting = list.find((r) => r.status === 'open')
  if (waiting) {
    const mine = practice.master_id === authStore.user?.id
    return {
      kind: 'request',
      request: waiting,
      answer: !open.value ? 'late' : mine ? 'mine' : 'masterOnly',
    }
  }

  const accepted = list.find(
    (r) =>
      r.status === 'accepted' &&
      (addressee
        ? r.user_id === addressee
        : r.id === justAccepted.value || bookedIds.value?.has(r.user_id)),
  )
  if (accepted) {
    const booked = bookedIds.value ? bookedIds.value.has(accepted.user_id) : null
    // A booked person is already named by the practice card and by the participants list.
    if (booked) return { kind: 'hidden' }
    return { kind: 'accepted', name: accepted.user_name, booked }
  }

  if (addressee) return { kind: 'hidden' }
  if (practice.status === 'draft') return { kind: 'draft' }
  if (!open.value) return { kind: 'hidden' }

  const last = list[0]
  return {
    kind: 'link',
    url: heldPersonalLink(practice.id, list, scope.generation()),
    declinedName:
      last?.status === 'declined' && last.id === justDeclined.value ? last.user_name : null,
  }
})

/** A refusal that says the state on screen is no longer the server's. */
function stateMoved(e: unknown): boolean {
  return e instanceof ApiResponseError && (e.status === 404 || e.status === 409)
}

function catchUp(): void {
  void retry()
  emit('changed')
}

// -- The link --

const issuing = ref(false)
const copying = ref(false)
const reissueOpen = ref(false)
/** Whether the confirmation is about the link on screen; otherwise there may be none at all. */
const overShownLink = ref(false)

function askToIssue(overShown: boolean): void {
  overShownLink.value = overShown
  reissueOpen.value = true
}

function onIssue(spent: boolean): void {
  if (spent) void issue()
  else askToIssue(false)
}

async function issue(): Promise<void> {
  if (issuing.value) return
  issuing.value = true
  const practiceId = props.practice.id
  const generation = scope.generation()
  const known = requests.value ?? []
  try {
    const { url } = await issueOneOnOneLink(practiceId)
    holdPersonalLink(practiceId, url, known, generation)
    justDeclined.value = null
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.personalLink.link.issueFailed')))
    // A refusal leaves the previous link alive. Anything else may have issued the new one
    // on the server, and that stops the url held here.
    if (!(e instanceof ApiResponseError && e.status >= 400 && e.status < 500)) {
      forgetPersonalLink(practiceId)
    }
    if (stateMoved(e)) catchUp()
  } finally {
    issuing.value = false
    reissueOpen.value = false
  }
}

async function onCopy(url: string): Promise<void> {
  if (copying.value) return
  copying.value = true
  try {
    // FE-454: the clipboard gets a message that says what the link is. Nothing is awaited
    // before the write: WebKit allows it only inside the tap.
    await navigator.clipboard.writeText(practiceShareMessage(props.practice, url))
    toast.success(t('masterScreens.shareMessage.copied'))
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.shareMessage.copyFailed')))
  } finally {
    copying.value = false
  }
}

let firstLinkHandled = false
watch(
  view,
  (current) => {
    if (firstLinkHandled || route.query.link !== 'new') return
    // Wait for the list, and for a fresh copy of a practice still read as a draft.
    if (requests.value === undefined || current.kind === 'draft') return
    firstLinkHandled = true
    void router.replace({ query: { ...route.query, link: undefined } })
    if (current.kind === 'link' && current.url === null) void issue()
  },
  { immediate: true },
)

// -- The request --

const deciding = ref<'accept' | 'decline' | null>(null)
/** The request the decline confirmation is about; null while it is closed. */
const declining = ref<OneOnOneRequestResponse | null>(null)

const declineMessage = computed((): string => {
  const request = declining.value
  if (!request) return ''
  const message = t('masterScreens.personalLink.request.declineConfirm', {
    name: request.user_name,
  })
  if (request.held_cents <= 0) return message
  return `${message} ${t('masterScreens.personalLink.request.declineRefund')}`
})

async function onAccept(request: OneOnOneRequestResponse): Promise<void> {
  if (deciding.value) return
  deciding.value = 'accept'
  try {
    const answer = await acceptOneOnOneRequest(request.id)
    justAccepted.value = answer.request.id
    writePersonalRequest(queryCache, answer.request)
    toast.success(
      answer.awaiting_payment
        ? t('masterScreens.personalLink.request.acceptedAwaitingPayment')
        : t('masterScreens.personalLink.request.acceptedToast'),
    )
    emit('changed')
    void myPracticesChanged(queryCache)
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.personalLink.request.acceptFailed')))
    if (stateMoved(e)) catchUp()
  } finally {
    deciding.value = null
  }
}

async function onDecline(): Promise<void> {
  const request = declining.value
  if (!request || deciding.value) return
  deciding.value = 'decline'
  try {
    const answer = await declineOneOnOneRequest(request.id)
    justDeclined.value = answer.id
    writePersonalRequest(queryCache, answer)
    toast.success(t('masterScreens.personalLink.request.declinedToast'))
    emit('changed')
    void myPracticesChanged(queryCache)
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.personalLink.request.declineFailed')))
    if (stateMoved(e)) catchUp()
  } finally {
    deciding.value = null
    declining.value = null
  }
}
</script>

<style scoped>
.personal-link {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-4);
}

.personal-link__loading {
  display: flex;
  justify-content: center;
}

.personal-link__title {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: var(--velo-fw-medium);
  color: var(--velo-text-primary);
  line-height: 1.35;
  /* A name with no break wraps inside the card (FE-352). */
  overflow-wrap: anywhere;
}

.personal-link__text {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  line-height: 1.45;
}

.personal-link__url {
  margin: 0;
  padding: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-light);
  border-radius: var(--velo-radius-12);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  line-height: 1.4;
  overflow-wrap: anywhere;
  user-select: all;
}

.personal-link__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.personal-link__stale {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
