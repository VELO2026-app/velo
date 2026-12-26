<!--
  VELO Frontend -- StudentInvite (FE-443, BE-370)

  The master's one reusable link into his students, on the screens that list
  them: the my-students screen (i18n:masterScreens.masterStudents.title) and
  the system students group, which is how a phone reaches them. Copy the link,
  or reset it behind a confirm: the old one stops working, whoever already came
  by it stays.

  The raw URL is not displayed (as in SchoolInviteField): the clipboard gets a
  message with who invites and the link (FE-454), the toast confirms. The link
  is read on mount because WebKit lets the clipboard
  be written only inside the tap -- a request between the two loses the right.
  A failed read says nothing: the next tap asks again and words the failure.
-->

<template>
  <div class="student-invite" :class="{ 'student-invite--web': web }">
    <VButton :block="!web" :size="web ? 'sm' : 'md'" :loading="copying" @click="onCopy">
      <IconShare :size="16" />
      {{ t('masterScreens.studentInvite.cta') }}
    </VButton>
    <p class="student-invite__hint">{{ t('masterScreens.studentInvite.hint') }}</p>
    <VButton variant="ghost" size="sm" @click="confirmOpen = true">
      {{ t('masterScreens.studentInvite.reset') }}
    </VButton>

    <VConfirmDialog
      :open="confirmOpen"
      :message="t('masterScreens.studentInvite.resetConfirm')"
      :confirm-label="t('masterScreens.studentInvite.resetConfirmLabel')"
      danger
      :loading="resetting"
      @confirm="onReset"
      @cancel="confirmOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { onMounted, ref } from 'vue'
import { getStudentInvite, resetStudentInvite } from '@/api/masters'
import { extractApiError } from '@/composables/useApiError'
import { useMasterProfile } from '@/composables/queries/master'
import { useToast } from '@/composables/useToast'
import { VButton, VConfirmDialog } from '@/components/ui'
import { IconShare } from '@/components/icons'
import { masterWebFrame } from '@/utils/masterWeb'
import { studentShareMessage } from '@/utils/shareMessage'

const toast = useToast()
const { profile } = useMasterProfile()
const web = masterWebFrame

const inviteUrl = ref<string | null>(null)
const copying = ref(false)
const confirmOpen = ref(false)
const resetting = ref(false)

/** Read the link ahead of the tap. Never overwrites a newer one (a reset). */
async function readAhead(): Promise<void> {
  try {
    const res = await getStudentInvite()
    inviteUrl.value ??= res.invite_url
  } catch {
    // The tap asks again and words the failure.
  }
}

onMounted(readAhead)

async function onCopy(): Promise<void> {
  if (copying.value) return
  copying.value = true
  try {
    // No await before the clipboard when the link is already here.
    if (inviteUrl.value === null) inviteUrl.value = (await getStudentInvite()).invite_url
    await navigator.clipboard.writeText(
      studentShareMessage(profile.value?.display_name ?? null, inviteUrl.value),
    )
    toast.success(t('masterScreens.shareMessage.copied'))
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.shareMessage.copyFailed')))
  } finally {
    copying.value = false
  }
}

async function onReset(): Promise<void> {
  if (resetting.value) return
  resetting.value = true
  try {
    inviteUrl.value = (await resetStudentInvite()).invite_url
    confirmOpen.value = false
    toast.success(t('masterScreens.studentInvite.resetDone'))
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.studentInvite.resetFailed')))
    // The reset may have happened all the same: the link held may be dead.
    inviteUrl.value = null
    void readAhead()
  } finally {
    resetting.value = false
  }
}
</script>

<style scoped>
.student-invite {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--velo-gap-10);
  text-align: center;
}

.student-invite__hint {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  line-height: 1.5;
}

/* At a computer: the button as wide as its label, the block at the left edge. */
.student-invite--web {
  align-items: flex-start;
  text-align: left;
}
</style>
