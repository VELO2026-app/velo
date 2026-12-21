<!--
  VELO Frontend -- ReportDetail (FE-262, slice 2)

  One complaint open in the console: what it is about, who sent it (the API
  names no one -- the ids are shown; names appear where the answer carries
  them, api/adminModeration.ts), its text, and the decision. A pending
  complaint takes one decision text: the resolve button
  (i18n:console.moderation.resolve) needs it, the dismiss button
  (i18n:adminScreens.adminReportDetail.reject) takes it as an optional
  reason. A decided complaint shows the verdict, its date and its note. A
  master or practice target links to its admin screen (the mobile one until
  the console has its own).

  Mount it with `:key="report.id"` so the text starts empty for each complaint.
  A verdict emits `decided` with the complaint's id; the list around it drops
  the complaint at once (the verdict also invalidates every complaints list
  and the moderation badge).
-->

<template>
  <ConsoleCard class="report-detail" data-testid="report-detail">
    <header class="report-detail__head">
      <div class="report-detail__heading">
        <h2 class="report-detail__title">{{ reportTitle(report) }}</h2>
        <p class="report-detail__sub">
          {{
            t('console.moderation.submitted', {
              date: formatDateTime(report.created_at),
              id: report.id.slice(0, 8),
            })
          }}
        </p>
      </div>
      <ConsoleBadge :tone="reportStatusVariant(report.status)">
        {{ reportStatusLabel(report.status) }}
      </ConsoleBadge>
    </header>

    <div class="report-detail__parties">
      <section class="report-detail__party">
        <span class="report-detail__caption">{{ t('console.moderation.reporter') }}</span>
        <span
          :class="report.reporter_name ? 'report-detail__name' : 'report-detail__mono'"
          data-testid="report-reporter"
          >{{ report.reporter_name || report.reporter_id.slice(0, 8) }}</span
        >
      </section>
      <section class="report-detail__party">
        <span class="report-detail__caption">{{ t('console.moderation.target') }}</span>
        <span class="report-detail__target">
          {{ reportTargetLabel(report.target_type) }}
          <button
            v-if="targetRoute"
            type="button"
            class="report-detail__link"
            :class="report.target_name ? 'report-detail__name' : 'report-detail__mono'"
            data-testid="report-target"
            @click="router.push(targetRoute)"
          >
            {{ report.target_name || report.target_id.slice(0, 8) }}
          </button>
          <span
            v-else
            :class="report.target_name ? 'report-detail__name' : 'report-detail__mono'"
            data-testid="report-target"
            >{{ report.target_name || report.target_id.slice(0, 8) }}</span
          >
        </span>
      </section>
    </div>

    <section class="report-detail__text">
      <h3 class="report-detail__caption">
        {{ t('adminScreens.adminReportDetail.reportTextLabel') }}
      </h3>
      <p class="report-detail__reason" data-testid="report-reason">{{ decodedReason }}</p>
    </section>

    <template v-if="report.status === 'pending' && canManage">
      <VTextarea
        v-model="note"
        :label="t('console.moderation.decision')"
        :placeholder="t('adminScreens.adminReportDetail.resolutionPlaceholder')"
        :rows="4"
        :error="noteError"
      />
      <p class="report-detail__hint">{{ t('console.moderation.decisionHint') }}</p>
      <div class="report-detail__actions">
        <VButton :loading="resolving" :disabled="busy" @click="onResolve">
          {{ t('console.moderation.resolve') }}
        </VButton>
        <VButton variant="secondary" :loading="dismissing" :disabled="busy" @click="onDismiss">
          {{ t('adminScreens.adminReportDetail.reject') }}
        </VButton>
      </div>
    </template>

    <section
      v-else-if="report.status !== 'pending'"
      class="report-detail__verdict"
      data-testid="report-verdict"
    >
      <p v-if="report.resolved_at" class="report-detail__sub">
        {{ t('adminScreens.adminReportDetail.processed') }}:
        {{ formatDateTime(report.resolved_at) }}
      </p>
      <template v-if="report.resolution_note">
        <h3 class="report-detail__caption">{{ t('adminScreens.adminReportDetail.note') }}</h3>
        <p class="report-detail__reason">{{ report.resolution_note }}</p>
      </template>
    </section>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useRouter, type RouteLocationRaw } from 'vue-router'
import { VButton, VTextarea } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import { reportTitle } from '@/components/console/requests/reportTitle'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { dismissReport, resolveReport } from '@/api/admin'
import type { NamedReport } from '@/api/adminModeration'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { decodeReportReason } from '@/utils/reportReasons'
import {
  formatDateTime,
  reportStatusLabel,
  reportStatusVariant,
  reportTargetLabel,
} from '@/utils/adminHelpers'

const props = defineProps<{
  /** The complaint. */
  report: NamedReport
}>()

const emit = defineEmits<{
  /** A verdict landed (resolved or dismissed): the id of the decided complaint. */
  decided: [reportId: string]
}>()

const router = useRouter()
const toast = useToast()
// A role that only views Moderation (demo builds) reads the complaint: no verdict.
const { manages } = useConsoleAccess()
const canManage = computed(() => manages('moderation'))

const note = ref('')
const noteError = ref('')
const resolving = ref(false)
const dismissing = ref(false)
const busy = computed(() => resolving.value || dismissing.value)

// The verdicts: every complaints list, the detail and the moderation badge go
// stale (ADMIN_INVALIDATES.decideReport).
const resolve = useAdminMutation(
  'decideReport',
  (text: string) => resolveReport(props.report.id, text),
  { waitForRefetch: false },
)
const dismiss = useAdminMutation(
  'decideReport',
  (text: string | undefined) => dismissReport(props.report.id, text),
  { waitForRefetch: false },
)

/** A master or practice has an admin detail screen; a user has none yet (no admin endpoint reads one user). */
const targetRoute = computed<RouteLocationRaw | null>(() => {
  if (props.report.target_type === 'master')
    return { name: 'console-masters-detail', params: { id: props.report.target_id } }
  if (props.report.target_type === 'practice')
    return { name: 'console-practices-detail', params: { id: props.report.target_id } }
  return null
})

/** Known reason codes decode to localized labels; legacy free text renders verbatim. */
const decodedReason = computed(() => decodeReportReason(props.report.reason))

async function onResolve(): Promise<void> {
  if (busy.value) return
  noteError.value = ''
  const text = note.value.trim()
  if (!text) {
    noteError.value = t('adminScreens.adminReportDetail.resolutionNotePlaceholder')
    return
  }
  resolving.value = true
  try {
    await resolve.mutateAsync(text)
    toast.success(t('adminScreens.adminReportDetail.resolvedToast'))
    emit('decided', props.report.id)
  } catch (e) {
    toast.error(extractApiError(e, t('adminScreens.adminReportDetail.processError')))
  } finally {
    resolving.value = false
  }
}

async function onDismiss(): Promise<void> {
  if (busy.value) return
  noteError.value = ''
  dismissing.value = true
  try {
    await dismiss.mutateAsync(note.value.trim() || undefined)
    toast.success(t('adminScreens.adminReportDetail.rejectedToast'))
    emit('decided', props.report.id)
  } catch (e) {
    toast.error(extractApiError(e, t('adminScreens.adminReportDetail.processError')))
  } finally {
    dismissing.value = false
  }
}
</script>

<style scoped>
.report-detail {
  flex: 1 0 auto;
}

.report-detail__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.report-detail__heading {
  min-width: 0;
}

.report-detail__title {
  margin: 0;
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.report-detail__sub {
  margin: var(--space-1) 0 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.report-detail__parties {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--space-4);
}

@media (max-width: 1199px) {
  .report-detail__parties {
    grid-template-columns: minmax(0, 1fr);
  }
}

.report-detail__party {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--velo-radius-10);
  background: var(--velo-bg-subtle);
}

.report-detail__caption {
  margin: 0;
  font-size: var(--velo-fs-12);
  font-weight: inherit;
  color: var(--velo-text-secondary);
}

/* On the grey blocks the secondary text is under 4.5:1: the primary text color. */
.report-detail__party .report-detail__caption {
  color: var(--velo-text-primary);
}

.report-detail__target {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.report-detail__mono {
  font-family: var(--font-mono);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.report-detail__name {
  font-family: inherit;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.report-detail__link {
  padding: 0;
  border: none;
  background: none;
  color: var(--velo-primary-dark);
  text-decoration: underline;
  cursor: pointer;
}

.report-detail__text {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.report-detail__reason {
  margin: 0;
  font-size: var(--velo-fs-16);
  line-height: 1.6;
  color: var(--velo-text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.report-detail__hint {
  margin: calc(-1 * var(--space-2)) 0 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.report-detail__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.report-detail__verdict {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
</style>
