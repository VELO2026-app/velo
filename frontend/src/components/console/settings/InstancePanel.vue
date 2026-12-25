<!--
  VELO Frontend -- InstancePanel (FE-368)

  The "instance" tab of the settings. First the values the admin changes on
  the fly (InstanceValues.vue, FE-436). Then what this instance was rolled out
  with, to read and not to change: options, languages and the bot come from
  the instance passport (platform/instance.ts), and so does the currency
  (BE-295), written as its ISO 4217 code; the name and the support address
  from the skin package of the build (virtual:skin-brand). Nothing here is
  demo data. The design's time zone has no source in the app, so it is a dash;
  its switches are left out -- the passport sets these at rollout, not the
  admin. Under the general values, with the option `stream`, the stream
  services the passport connected and their state (StreamServicesCard.vue,
  FE-522).
-->

<template>
  <div class="instance">
    <InstanceValues :can-manage="canManage" />

    <p class="instance__note">{{ t('console.settings.instance.note') }}</p>

    <div class="instance__cards">
      <div class="instance__column">
        <ConsoleCard :title="t('console.settings.instance.general')" data-testid="instance-general">
          <dl class="instance__facts">
            <div v-for="fact in facts" :key="fact.key" class="instance__fact">
              <dt>{{ t(`console.settings.instance.${fact.key}`) }}</dt>
              <dd>{{ fact.value }}</dd>
            </div>
          </dl>
          <p class="instance__hint">
            {{ t('console.settings.instance.noSource', { dash: DASH }) }}
          </p>
        </ConsoleCard>

        <StreamServicesCard v-if="hasStream" />
      </div>

      <ConsoleCard :title="t('console.settings.instance.options')" data-testid="instance-options">
        <ul class="instance__options">
          <li v-for="option in options" :key="option.name" class="instance__option">
            <span class="instance__option-text">
              <span>{{ t(`console.settings.instance.option.${option.name}.title`) }}</span>
              <span class="instance__hint">{{
                t(`console.settings.instance.option.${option.name}.hint`)
              }}</span>
            </span>
            <ConsoleBadge :tone="option.on ? 'success' : 'muted'">{{
              option.on ? t('console.settings.instance.on') : t('console.settings.instance.off')
            }}</ConsoleBadge>
          </li>
        </ul>
      </ConsoleCard>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { SKIN_BRAND, SKIN_SUPPORT_EMAIL } from 'virtual:skin-brand'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import InstanceValues from '@/components/console/settings/InstanceValues.vue'
import StreamServicesCard from '@/components/console/settings/StreamServicesCard.vue'
import { DASH } from '@/components/console/people/peopleTable'
import { INSTANCE, isOptionEnabled, OPTION_NAMES, type Locale } from '@/platform/instance'

defineProps<{
  /** The role may change the settings; another reads them. */
  canManage: boolean
}>()

/** The bot's handle for a plain Telegram link; another address as it is. */
function botName(url: string): string {
  const name = /^https:\/\/(?:t|telegram)\.me\/(\w+)\/?$/.exec(url)?.[1]
  return name ? `@${name}` : url
}

const language = (code: Locale): string => t(`ui.languageNames.${code}`)

// Read at setup: the instance config is fixed for the life of the page.
const facts = [
  { key: 'name', value: SKIN_BRAND },
  { key: 'bot', value: botName(INSTANCE.telegramBotUrl) },
  { key: 'defaultLanguage', value: language(INSTANCE.defaultLocale) },
  { key: 'languages', value: INSTANCE.locales.map(language).join(', ') },
  { key: 'supportEmail', value: SKIN_SUPPORT_EMAIL ?? DASH },
  { key: 'timezone', value: DASH },
  { key: 'currency', value: INSTANCE.currency.toUpperCase() },
]
const options = OPTION_NAMES.map((name) => ({ name, on: isOptionEnabled(name) }))
// Without the option nothing is connected: no card and no request.
const hasStream = isOptionEnabled('stream')
</script>

<style scoped>
.instance {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.instance__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  /* Text on the page itself: the skin's page-text pair. */
  color: var(--velo-text-on-bg-muted);
}

.instance__cards {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  align-items: start;
  gap: var(--space-4);
}

.instance__column {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: var(--space-4);
}

.instance__facts,
.instance__options {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.instance__fact,
.instance__option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-3) 0;
  font-size: var(--velo-fs-14);
}

.instance__fact + .instance__fact,
.instance__option + .instance__option {
  border-top: 1px solid var(--velo-border-light);
}

.instance__fact dt {
  color: var(--velo-text-secondary);
}

.instance__fact dd {
  min-width: 0;
  margin: 0;
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
  text-align: end;
}

.instance__option-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  color: var(--velo-text-primary);
}

.instance__hint {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

/* Below 1200 px the menu is folded to icons: one column. */
@media (max-width: 1199px) {
  .instance__cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
