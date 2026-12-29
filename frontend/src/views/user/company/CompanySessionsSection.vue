<!--
  VELO Frontend -- CompanySessionsSection (FE-387)

  The sessions a company pays for its employee, on the profile screen
  (DSGN-61): what is left and until which day, or that there is no limit. One
  card per company the person is an employee of; the company is named only when
  there is more than one. Every number and date is the server's own.

  The section is drawn only when there is something to say: nothing for a
  person who is no company's employee. A failed read is an error with Retry,
  never a silent "no company", and a failed refresh over a held answer says it
  may be out of date. Without the payments option nobody pays for a booking, so
  there is no section and nothing is asked.
-->

<template>
  <section
    v-if="failed || refreshFailed || companies.length > 0"
    class="company-sessions"
    data-testid="company-sessions"
  >
    <VCard v-if="failed || refreshFailed" class="company-sessions__failed" padding="none">
      <span>
        {{
          failed
            ? t('user.screens.companySessions.loadFailed')
            : t('user.screens.companySessions.refreshFailed')
        }}
      </span>
      <VButton size="sm" @click="retry">{{ t('common.retry') }}</VButton>
    </VCard>

    <VCard
      v-for="card in cards"
      :key="card.id"
      class="company-sessions__card"
      padding="none"
      data-testid="company-sessions-card"
    >
      <span v-if="companies.length > 1" class="company-sessions__company">{{ card.company }}</span>
      <span class="company-sessions__title">{{ card.title }}</span>
      <VBadge v-if="card.spent" variant="error" class="company-sessions__badge">
        {{ card.value }}
      </VBadge>
      <span v-else class="company-sessions__value">{{ card.value }}</span>
      <span v-for="line in card.lines" :key="line" class="company-sessions__line">{{ line }}</span>
    </VCard>
  </section>
</template>

<script setup lang="ts">
import { computed, onActivated } from 'vue'
import { VBadge, VButton, VCard } from '@/components/ui'
import type { CompanySessionsItem } from '@/api/types'
import { useMyCompanySessions } from '@/composables/queries/companySessions'
import { t } from '@/locales'
import { isOptionEnabled } from '@/platform/instance'
import { formatLongDate } from '@/utils/format'

/** What one card says. */
interface Card {
  id: string
  company: string
  title: string
  value: string
  /** Nothing is left: the value is a warning plate. */
  spent: boolean
  lines: string[]
}

const paymentsOn = isOptionEnabled('payments')
const { companies, failed, refreshFailed, retry } = useMyCompanySessions(() => paymentsOn)

// The profile is a tab root kept alive: a return asks again (the first
// activation is the mount itself), as the stats beside it do.
let activations = 0
onActivated(() => {
  if (activations++ > 0 && paymentsOn) void retry()
})

function cardOf(item: CompanySessionsItem): Card | null {
  const base = { id: item.school_id, company: item.school_name, spent: false }
  // No limit: the company pays every consultation, and there is nothing to count.
  if (item.session_limit === null) {
    return {
      ...base,
      title: t('user.screens.companySessions.unlimitedTitle'),
      value: t('user.screens.companySessions.unlimited'),
      lines: [t('user.screens.companySessions.unlimitedNote')],
    }
  }
  // A limit of 0 is a value: no consultation is paid, only the company's events.
  if (item.session_limit === 0) {
    return {
      ...base,
      title: t('user.screens.companySessions.unlimitedTitle'),
      value: t('user.screens.companySessions.eventsOnly'),
      lines: [],
    }
  }
  const { remaining, period, period_end: end } = item
  // A limit without its counts is an answer with nothing to show.
  if (remaining === null || period === null || end === null) return null
  const lines = [
    t(`user.screens.companySessions.until.${period}`, { date: formatLongDate(end) }),
    t(`user.screens.companySessions.of.${period}`, { count: item.session_limit }),
  ]
  if (remaining === 0) lines.push(t('user.screens.companySessions.spent'))
  return {
    ...base,
    title: t('user.screens.companySessions.remaining'),
    value: t('user.screens.companySessions.count', { count: remaining }),
    spent: remaining === 0,
    lines,
  }
}

const cards = computed(() => companies.value.map(cardOf).filter((card) => card !== null))
</script>

<style scoped>
.company-sessions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.company-sessions__card,
.company-sessions__failed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  width: 100%;
  padding: var(--space-3) var(--space-4);
  font-family: var(--font-body);
  color: var(--velo-text-primary);
}

.company-sessions__failed {
  font-size: var(--velo-fs-14);
}

.company-sessions__company,
.company-sessions__line {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.company-sessions__title {
  font-size: var(--velo-fs-16);
}

.company-sessions__value {
  font-size: var(--velo-fs-20);
}

.company-sessions__badge {
  font-size: var(--velo-fs-20);
}
</style>
