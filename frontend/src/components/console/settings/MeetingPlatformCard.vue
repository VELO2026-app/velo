<!--
  VELO Frontend -- MeetingPlatformCard (FE-448)

  The platform new meetings are made on (BE-372), at the top of the "instance"
  tab: Jitsi or Zoom, switched at once. When meetings are scheduled on the
  other platform the admin is asked first whether they go too
  (MeetingPlatformModal.vue); with none scheduled there is nothing to ask. The
  server decides which it is: a change sent without a scope while some are
  scheduled (they appeared after the last read) comes back as a question.

  A failed change may still have been written (a lost answer), and one answered
  200 may have done nothing (the platform was switched before it): the card
  reads the state again after a failure and tells success only when the state is
  what was chosen (choiceApplied). Otherwise it says where new meetings are made
  and promises nothing about the scheduled ones.

  Only the platforms whose option is on can be chosen. The server's list is
  "Jitsi, then Zoom" from the chosen start on, so with Jitsi off the start
  "meet" means Zoom, and with Zoom off the start "zoom" means no meeting at
  all: the card says what really happens. With one platform in use there is no
  switch; with none on there is no card. A role that only views the settings
  reads the platform.

  The scheduled meetings move in the background after the answer: while some
  are left the card counts them and reads the state again every few seconds.
-->

<template>
  <ConsoleCard
    v-if="platforms.length > 0"
    :title="t('console.settings.platform.title')"
    data-testid="meeting-platform"
  >
    <ConsoleLoading v-if="loading" />

    <VEmptyState
      v-else-if="error"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="error"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <div v-else-if="state" class="platform">
      <div class="platform__text">
        <p class="platform__hint">{{ t('console.settings.platform.hint') }}</p>
        <p v-if="current === null" class="platform__hint" data-testid="platform-none">
          {{ t('console.settings.platform.none') }}
        </p>
        <p
          v-if="state.transferring > 0"
          class="platform__hint"
          role="status"
          data-testid="platform-moving"
        >
          {{ t('console.settings.platform.moving', { n: state.transferring }) }}
        </p>
      </div>
      <VSegment
        v-if="canManage && switchable"
        compact
        class="platform__switch"
        :model-value="shown"
        :options="options"
        :aria-label="t('console.settings.platform.title')"
        :aria-busy="sending !== null"
        data-testid="platform-switch"
        @update:model-value="pick"
      />
      <span v-else-if="current" class="platform__value" data-testid="platform-value">{{
        name(current)
      }}</span>
    </div>

    <MeetingPlatformModal
      :open="asking"
      :platform="name(question.start)"
      :count="question.count"
      :sending="sending"
      @choose="(scope: MeetingPlatformScope) => send(question.start, scope)"
      @close="asking = false"
    />
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VEmptyState, VSegment } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import MeetingPlatformModal from '@/components/console/settings/MeetingPlatformModal.vue'
import {
  choiceApplied,
  MEETING_PLATFORMS,
  platformInUse,
  scheduledElsewhere,
  type MeetingPlatform,
  type MeetingPlatformScope,
  type MeetingPlatformSending,
} from '@/components/console/settings/meetingPlatform'
import { ApiResponseError } from '@/api/client'
import { changeMeetingPlatform } from '@/api/adminSettings'
import type { MeetingPlatformChange, MeetingPlatformState } from '@/api/types'
import {
  adminFigures,
  adminMeetingPlatformQuery,
  useAdminMutation,
  writeMeetingPlatform,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { isOptionEnabled } from '@/platform/instance'

/** How often the state is read again while meetings are being moved. */
const MOVING_POLL_MS = 5000
/** Reads in a row without a meeting moved before the card stops asking. */
const MOVING_POLL_LIMIT = 24

defineProps<{
  /** The role may change the settings; another reads them. */
  canManage: boolean
}>()

const toast = useToast()
const queryCache = useQueryCache()

// Read at setup: the instance config is fixed for the life of the page.
const platforms = MEETING_PLATFORMS.filter((platform) => isOptionEnabled(platform))

const query = useQuery(() => ({ ...adminMeetingPlatformQuery(), enabled: platforms.length > 0 }))
const {
  data: state,
  loading,
  error,
  retry,
} = adminFigures(query, (e) => toast.error(extractApiError(e, t('common.loadError'))))

/** Where a new meeting is made now; null when the start leaves no platform. */
const current = computed(() => (state.value ? platformInUse(state.value.start, platforms) : null))
const switchable = computed(() => platforms.some((platform) => platform !== current.value))

/** The product's name of a platform. */
function name(platform: MeetingPlatform): string {
  return platform === 'meet'
    ? t('console.settings.platform.meet')
    : t('console.settings.platform.zoom')
}
const options = platforms.map((platform) => ({ value: platform, label: name(platform) }))

const sending = ref<MeetingPlatformSending>(null)
/** The platform of a change in flight: the switch shows it at once. */
const pending = ref<MeetingPlatform | null>(null)
const shown = computed(() => pending.value ?? current.value ?? '')

const asking = ref(false)
/** What the dialog asks about; kept while it fades out. */
const question = ref<{ start: MeetingPlatform; count: number }>({ start: 'meet', count: 0 })

function ask(start: MeetingPlatform, count: number): void {
  question.value = { start, count }
  asking.value = true
}

function pick(value: string): void {
  const start = platforms.find((platform) => platform === value)
  if (!start || !state.value || start === current.value) return
  const count = scheduledElsewhere(state.value, start)
  if (count > 0) ask(start, count)
  else void send(start)
}

const { mutateAsync } = useAdminMutation(
  'changeMeetingPlatform',
  (change: MeetingPlatformChange) => changeMeetingPlatform(change),
  { write: (answer) => writeMeetingPlatform(queryCache, answer), waitForRefetch: false },
)

/** How many meetings a refusal for want of a scope counts; null for another error. */
function scopeWanted(e: unknown): number | null {
  if (!(e instanceof ApiResponseError) || e.code !== 'scope_required') return null
  return typeof e.extra.scheduled === 'number' ? e.extra.scheduled : null
}

/** Tell where the new meetings are made: a success only when all that was chosen is so. */
function tell(
  now: MeetingPlatformState,
  start: MeetingPlatform,
  scope: MeetingPlatformScope | undefined,
): void {
  asking.value = false
  const text = t('console.settings.platform.saved', { platform: name(start) })
  if (choiceApplied(now, start, scope)) toast.success(text)
  else toast.info(text)
}

async function send(start: MeetingPlatform, scope?: MeetingPlatformScope): Promise<void> {
  if (sending.value !== null) return
  sending.value = scope ?? 'asked'
  if (!scope) pending.value = start
  try {
    tell(await mutateAsync(scope ? { start, scope } : { start }), start, scope)
  } catch (e) {
    const count = scopeWanted(e)
    if (count !== null) {
      ask(start, count)
      return
    }
    await query.refetch()
    if (state.value?.start === start) tell(state.value, start, scope)
    else toast.error(extractApiError(e, t('console.settings.platform.failed')))
  } finally {
    sending.value = null
    pending.value = null
    restartPolling()
  }
}

// -- The meetings still being moved ---------------------------------------------
const moving = computed(() => state.value?.transferring ?? 0)
let timer: ReturnType<typeof setTimeout> | undefined
let polls = 0
let left = false

// A loop, not a watch of the answer: an unchanged answer keeps its reference
// (queries/setup.ts, structural sharing) and would wake no watcher.
function schedulePoll(): void {
  clearTimeout(timer)
  if (left || moving.value === 0 || polls >= MOVING_POLL_LIMIT) return
  timer = setTimeout(() => {
    polls += 1
    void query.refetch().then(schedulePoll)
  }, MOVING_POLL_MS)
}

function restartPolling(): void {
  polls = 0
  schedulePoll()
}

// One that moved, or a change sent (send), starts the count again: only a stuck
// move is given up on.
watch(moving, restartPolling, { immediate: true })
onScopeDispose(() => {
  left = true
  clearTimeout(timer)
})
</script>

<style scoped>
.platform {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.platform__text {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.platform__hint {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.platform__switch {
  flex-shrink: 0;
}

.platform__value {
  flex-shrink: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}
</style>
