<!--
  VELO Frontend -- CompanyInviteCard (FE-456)

  A company's one invite link (BE-375) on its card: the link to copy, its QR
  code to download as a picture, and the change of the link behind a confirm.
  The company sends either to its employees and their families; the curator
  copies the same link in the app.

  Reading the link makes one when the company has none, so the card is for an
  admin who manages the schools: the view mounts it for nobody else.

  A change that failed without an answer may have happened all the same, so the
  link is read again before anything is said: another link on the server is told
  as a change, the same one as a failure. A change that finds the school
  open again (409 school_not_closed) asks for the card to be re-read.

  The code is decorative for assistive technology: the same link is written
  next to it. A link too long for the encoder has no code and no download.
-->

<template>
  <ConsoleCard :title="t('console.companies.invite.title')" data-testid="company-invite">
    <ConsoleLoading v-if="loading" />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="extractApiError(query.error.value, t('common.loadError'))"
    >
      <VButton size="sm" variant="outline" @click="query.refetch()">{{
        t('common.retry')
      }}</VButton>
    </VEmptyState>
    <template v-else-if="link">
      <div class="company-invite__body">
        <svg
          v-if="qr"
          class="company-invite__qr"
          :viewBox="`0 0 ${qr.side} ${qr.side}`"
          shape-rendering="crispEdges"
          aria-hidden="true"
          data-testid="company-invite-qr"
        >
          <path :d="qr.path" />
        </svg>
        <div class="company-invite__text">
          <p class="company-invite__hint">{{ t('console.companies.invite.hint') }}</p>
          <p class="company-invite__link" data-testid="company-invite-link">{{ link }}</p>
          <p v-if="frozen" class="company-invite__hint" data-testid="company-invite-frozen">
            {{ t('console.companies.invite.frozen') }}
          </p>
        </div>
      </div>
      <div class="company-invite__actions">
        <VButton size="sm" @click="copy">{{ t('console.companies.invite.copy') }}</VButton>
        <VButton v-if="qr" variant="outline" size="sm" :loading="drawing" @click="download">
          {{ t('console.companies.invite.download') }}
        </VButton>
        <VButton variant="ghost" size="sm" @click="confirming = true">
          {{ t('console.companies.invite.change') }}
        </VButton>
      </div>
    </template>

    <VConfirmDialog
      :open="confirming"
      :message="t('console.companies.invite.changeConfirm')"
      :confirm-label="t('console.companies.invite.change')"
      danger
      :loading="changing"
      @confirm="change"
      @cancel="confirming = false"
    />
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VConfirmDialog, VEmptyState } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import { changeCompanyInvite } from '@/api/adminCompanies'
import { ApiResponseError } from '@/api/client'
import {
  consoleCompanyInviteQuery,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { adminKeys } from '@/composables/queries/adminKeys'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { downloadFile } from '@/platform/download'
import { pathPng } from '@/platform/pathPng'
import { encodeQr, qrSvg } from '@/utils/qr'

const props = defineProps<{
  /** The company. */
  companyId: string
  /** Its name, for the name of the downloaded picture. */
  companyName: string
  /** The company is frozen: its link lets nobody in for now. */
  frozen?: boolean
}>()

const emit = defineEmits<{
  /** The API says the school is no company any more. */
  'not-company': []
}>()

/** The least side of the downloaded picture: enough for a printed page. */
const PICTURE_PIXELS = 1024

const toast = useToast()
const query = useQuery(() => consoleCompanyInviteQuery(props.companyId))
const { loading, failed } = screenQueryState(query)
const link = computed(() => query.data.value ?? null)
onFailedRequest(query, (e) => {
  if (link.value !== null) toast.error(extractApiError(e, t('common.loadError')))
})

const qr = computed(() => {
  const code = link.value === null ? null : encodeQr(link.value)
  return code ? qrSvg(code) : null
})

async function copy(): Promise<void> {
  if (link.value === null) return
  try {
    await navigator.clipboard.writeText(link.value)
    toast.success(t('common.linkCopied'))
  } catch {
    toast.error(t('console.companies.invite.copyFailed'))
  }
}

const drawing = ref(false)

async function download(): Promise<void> {
  if (drawing.value || !qr.value) return
  drawing.value = true
  try {
    const picture = await pathPng(qr.value.path, qr.value.side, PICTURE_PIXELS)
    // The browser itself replaces what a file system refuses in a name.
    downloadFile(picture, `QR ${props.companyName}.png`)
  } catch {
    toast.error(t('console.companies.invite.downloadFailed'))
  } finally {
    drawing.value = false
  }
}

const confirming = ref(false)
const changing = ref(false)
const queryCache = useQueryCache()
// The answer is written at once: the old link must not be copied under the toast.
const mutation = useAdminMutation('changeCompanyInvite', (id: string) => changeCompanyInvite(id), {
  write: (url, id) => queryCache.setQueryData(adminKeys.companyInvite(id), url),
})

async function change(): Promise<void> {
  if (changing.value) return
  changing.value = true
  const before = link.value
  try {
    await mutation.mutateAsync(props.companyId)
    toast.success(t('console.companies.invite.changed'))
  } catch (e) {
    if (e instanceof ApiResponseError && e.code === 'school_not_closed') {
      toast.error(t('console.companies.employees.refusal.school_not_closed'))
      emit('not-company')
    } else {
      await query.refetch()
      if (link.value !== before) toast.success(t('console.companies.invite.changed'))
      else toast.error(extractApiError(e, t('console.companies.invite.changeFailed')))
    }
  } finally {
    changing.value = false
    confirming.value = false
  }
}
</script>

<style scoped>
.company-invite__body {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--space-4);
}

/* The quiet zone is part of the code; the card under it is white (WebStubQr). */
.company-invite__qr {
  flex: none;
  width: 160px;
  height: 160px;
  border: 1px solid var(--velo-border-light);
  border-radius: var(--radius-md);
  background: var(--velo-bg-card-solid);
  fill: var(--velo-text-primary);
}

.company-invite__text {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.company-invite__hint {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.company-invite__link {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.company-invite__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
