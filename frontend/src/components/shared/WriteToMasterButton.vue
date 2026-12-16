<!--
  VELO Frontend -- WriteToMasterButton (FE-468, owner 2026-12-16)

  The write-message button (i18n:common.writeMessage) of the public master
  profile and the practice detail screen. The label names no profession on
  purpose. It opens SendMessageModal for that
  master: the text goes into the eternal DM with them.

  Renders nothing without a master id and on the viewer's own profile or
  practice -- nobody writes to themselves.
-->

<template>
  <div v-if="masterId && masterId !== auth.user?.id">
    <VButton :variant="variant" size="lg" block @click="composerOpen = true">
      <IconMessages :size="20" aria-hidden="true" />
      {{ t('common.writeMessage') }}
    </VButton>
    <SendMessageModal
      :open="composerOpen"
      :master-id="masterId"
      :name="name"
      @close="composerOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { t } from '@/locales'
import { VButton } from '@/components/ui'
import { IconMessages } from '@/components/icons'
import SendMessageModal from '@/components/shared/SendMessageModal.vue'
import { useAuthStore } from '@/stores/auth'

defineProps<{
  /** The verified master to write to (user id). */
  masterId: string
  /** The recipient's name shown in the composer. */
  name: string
  /** Primary, unless the screen already has a primary action of its own. */
  variant: 'primary' | 'secondary'
}>()

const auth = useAuthStore()
const composerOpen = ref(false)
</script>
