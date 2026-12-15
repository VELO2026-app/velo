<!--
  VELO Frontend -- MasterActionsCard (FE-451)

  What an admin does for a verified master on their card: create a practice
  for them (console-masters-new-practice, BE-373) and copy the master's link
  into their students (BE-370/BE-373). The link is read on the press: it is
  made if the master has none, so opening the card makes none. It stays on the
  card after the press, for a manual copy when the clipboard refuses.

  The admin's own card: the link is offered, a practice is not -- an own one is
  created in master mode (400 admin_own_practice).
-->

<template>
  <ConsoleCard :title="t('console.masters.actions.title')">
    <p v-if="own" class="master-actions__note">{{ t('console.masters.actions.ownProfile') }}</p>
    <div class="master-actions__buttons">
      <VButton v-if="!own" variant="primary" data-testid="master-create-practice" @click="create">{{
        t('masterScreens.createPractice.submit')
      }}</VButton>
      <VButton
        variant="outline"
        data-testid="master-students-link-copy"
        :loading="copying"
        @click="copyLink"
        >{{ t('console.masters.actions.copyStudentsLink') }}</VButton
      >
    </div>
    <p v-if="link" class="master-actions__link" data-testid="master-students-link">{{ link }}</p>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { VButton } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import { getMasterStudentsLink } from '@/api/admin'
import { ApiResponseError } from '@/api/client'
import { extractApiError } from '@/composables/useApiError'
import { useAdminMutation } from '@/composables/queries/admin'
import { useToast } from '@/composables/useToast'
import { host } from '@/platform/host'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{
  /** The verified master of the card. */
  masterId: string
}>()

const router = useRouter()
const toast = useToast()
const authStore = useAuthStore()
const own = computed(() => props.masterId === authStore.user?.id)

const students = useAdminMutation('masterStudentsLink', (id: string) => getMasterStudentsLink(id))
const copying = ref(false)
const link = ref('')

function create(): void {
  void router.push({ name: 'console-masters-new-practice', params: { id: props.masterId } })
}

async function copyLink(): Promise<void> {
  if (copying.value) return
  copying.value = true
  try {
    try {
      link.value = (await students.mutateAsync(props.masterId)).invite_url
    } catch (e) {
      toast.error(linkErrorText(e))
      return
    }
    try {
      await host.navigator.clipboard.writeText(link.value)
      toast.success(t('common.linkCopied'))
    } catch {
      // A browser may refuse a write that waited for the request (Safari):
      // the link stays on the card to select.
      toast.error(t('console.masters.actions.copyFailed'))
    }
  } finally {
    copying.value = false
  }
}

function linkErrorText(e: unknown): string {
  if (e instanceof ApiResponseError && e.code === 'master_not_found') {
    return t('console.masters.actions.masterNotFound')
  }
  return extractApiError(e, t('console.masters.actions.linkFailed'))
}
</script>

<style scoped>
.master-actions__buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.master-actions__note,
.master-actions__link {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.master-actions__link {
  word-break: break-all;
  user-select: all;
}
</style>
