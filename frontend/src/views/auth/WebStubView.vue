<!--
  VELO Frontend -- the web stub (FE-293, mock-up DSGN-42)

  What a browser shows outside Telegram to a person with no session, on `/`
  and on every user address, while there is no web version for people (owner
  30.11, option a): the app runs in Telegram, here is the way there. App.vue
  picks it; the web console's sign-in at /admin stays TelegramLoginView, and
  Telegram itself keeps TelegramStubView.

  What is on it: the brand's logo and name (skin package), the invitation,
  the hint of TelegramStubView (i18n:auth.stub.hint), the button to the bot
  (TELEGRAM_BOT_URL) and the bot's @name, a link too. Next to the name a
  button copies `@name` (owner 1.12) and says so for a moment; where the
  clipboard refuses, the name is selected for a manual copy. From 744 px a
  QR code of the same link sits next to the button (WebStubQr, its own chunk:
  a phone never loads it -- the button already opens Telegram there).

  The button is an `<a>` styled as the kit's primary VButton (which renders
  a `<button>`), same tab, no target: the universal link reasons of
  TelegramStubView's header.

  FE-297: on the address `/open/<value>` (the "Open" button of a notification
  e-mail, FE-287) the button, the name and the QR code lead to the bot with
  `?startapp=<value>`, so the Mini App opens on that screen (webStubParts.ts).
  Every other address: the bot's link as it is.

  Layout (DSGN-42): the content on a white card (the mock-up's «Cards»
  sheet, owner 1.12: on gold's background the hint is below AA, DSGN-37;
  on the card every text passes). One centred column on a phone; from
  744 px the text above, the QR code and the button side by side below; from
  1024 px two columns, the text and the button on the left, the QR code on
  the right.

  FE-427 (owner 11.12, `signIn`): on a computer in a VITE_MASTER_WEB build the
  signed-out visitor may be a master or an admin coming to sign in, or a client
  who needs Telegram. Both on one card in two equal columns: TelegramLoginView
  as it is on the left (its e-mail forms and notices included), the way to the
  bot on the right under i18n:auth.web.clients -- the QR code, the button, the
  name. A window narrowed below 744 px afterwards keeps the sign-in alone,
  with no card.
-->

<template>
  <div
    class="web-stub velo-kbd-scroll"
    :class="{ 'web-stub--sign-in': signIn }"
    :data-testid="signIn ? 'web-sign-in' : 'web-stub'"
  >
    <div class="web-stub__body">
      <TelegramLoginView v-if="signIn" class="web-stub__sign-in" />
      <div v-else class="web-stub__text">
        <div class="web-stub__logo">
          <VeloLogo :size="narrow ? 80 : 120" />
        </div>
        <h1 class="web-stub__title">{{ t('common.brandName') }}</h1>
        <p class="web-stub__invite">{{ t('auth.web.invite') }}</p>
        <p class="web-stub__hint">{{ t('auth.stub.hint') }}</p>
      </div>

      <!-- No box of its own on the stub; the clients' column of the sign-in. -->
      <div class="web-stub__way">
        <h2 v-if="signIn" class="web-stub__audience">{{ t('auth.web.clients') }}</h2>

        <div class="web-stub__actions">
          <a :href="botUrl" class="web-stub__open" rel="noopener">{{ t('auth.stub.open') }}</a>
          <template v-if="botName">
            <div class="web-stub__bot">
              <a ref="nameLink" :href="botUrl" class="web-stub__name" rel="noopener"
                >@<template v-for="(piece, index) in nameBreaks" :key="index"
                  >{{ piece }}<wbr v-if="index < nameBreaks.length - 1" /></template
              ></a>
              <button
                type="button"
                class="web-stub__copy"
                :class="{ 'web-stub__copy--done': copyState === 'copied' }"
                :aria-label="t('auth.web.copy')"
                data-testid="web-stub-copy"
                @click="copy"
              >
                <IconCheck v-if="copyState === 'copied'" :size="20" />
                <IconCopy v-else :size="20" />
              </button>
            </div>
            <p class="web-stub__status" role="status">{{ copyStatus }}</p>
          </template>
        </div>

        <WebStubQr
          v-if="wide"
          class="web-stub__qr"
          :url="botUrl"
          :caption="signIn ? t('auth.web.scan') : undefined"
        />
      </div>

      <component :is="WEB_STUB_ACCOUNT" v-if="WEB_STUB_ACCOUNT" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, defineAsyncComponent, onScopeDispose, ref } from 'vue'
import { VeloLogo } from '@/components/ui'
import { IconCheck, IconCopy } from '@/components/icons'
import { useMediaQuery } from '@/composables/useMediaQuery'
import { INSTANCE } from '@/platform/instance'
import { host } from '@/platform/host'
import { selectElementText } from '@/platform/dom'
import { botNameBreaks, telegramBotName } from '@/utils/telegramBot'
import TelegramLoginView from './TelegramLoginView.vue'
import { WEB_STUB_ACCOUNT, stubBotUrl } from './webStubParts'

const props = defineProps<{
  /** Where a sign-in would land (loginDestination): an `/open/<value>` address is handed to the bot. */
  destination: string | null
  /** FE-427: the sign-in screen beside the way to the bot. */
  signIn?: boolean
}>()

// The QR code and its encoder load only where the code is shown.
const WebStubQr = defineAsyncComponent(() => import('./WebStubQr.vue'))

const instanceBotUrl = INSTANCE.telegramBotUrl
/** The link of the button, the name and the QR code (FE-297). */
const botUrl = computed(() => stubBotUrl(instanceBotUrl, props.destination))
const botName = telegramBotName(instanceBotUrl)
const nameBreaks = botName ? botNameBreaks(botName) : []

/** From 744 px the QR code is shown (DSGN-42); the same edge as the CSS. */
const wide = useMediaQuery('(min-width: 744px)')
/** A 320 px phone: the smaller logo of the mock-up. */
const narrow = useMediaQuery('(max-width: 359px)')

/** How long the copy button says what happened (owner 1.12: about two seconds). */
const COPY_FEEDBACK_MS = 2000
const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
const copyStatus = computed(() => {
  if (copyState.value === 'copied') return t('auth.web.copied')
  if (copyState.value === 'failed') return t('auth.web.copyFailed')
  return ''
})
const nameLink = ref<HTMLAnchorElement | null>(null)
let resetTimer: ReturnType<typeof setTimeout> | undefined
onScopeDispose(() => clearTimeout(resetTimer))

/** Copy `@name` (DSGN-42 open question 3: the name as shown, not the link). */
async function copy(): Promise<void> {
  try {
    await host.navigator.clipboard.writeText(`@${botName ?? ''}`)
    copyState.value = 'copied'
  } catch {
    // No clipboard (plain http, an old browser, a denied permission): the
    // name is selected, so Ctrl+C or the phone's own menu copies it.
    if (nameLink.value) selectElementText(nameLink.value)
    copyState.value = 'failed'
  }
  clearTimeout(resetTimer)
  resetTimer = setTimeout(() => (copyState.value = 'idle'), COPY_FEEDBACK_MS)
}
</script>

<style scoped>
.web-stub {
  display: flex;
  align-items: center;
  justify-content: center;
  /* Fill AppFrame's content area (it owns viewport height + safe-area once). */
  min-height: 100%;
  box-sizing: border-box;
  /* ROOT-LOCK: own the scroll (html/body/#app no longer absorb overflow). */
  overflow-y: auto;
  padding: var(--space-5);
  background: transparent;
}

/* The card (VCard's canon: white, 1px card border, radius md). Phone: one
   centred column; the QR area is not rendered (WebStubQr v-if). */
.web-stub__body {
  display: grid;
  grid-template-areas:
    'text'
    'actions';
  justify-items: center;
  width: 100%;
  max-width: calc(var(--velo-content-width) + 2 * var(--space-5));
  box-sizing: border-box;
  margin: auto 0;
  padding: var(--space-5);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  background: var(--velo-bg-card-solid);
  text-align: center;
}

/* The grid places the way to the bot's own parts (display: contents). */
.web-stub__way {
  display: contents;
}

.web-stub__text {
  grid-area: text;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.web-stub__logo {
  margin-bottom: var(--space-2);
}

.web-stub__title {
  margin: 0 0 var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-48);
  font-weight: 400;
  line-height: 1.3;
  letter-spacing: 0.02em;
  color: var(--velo-text-primary);
}

.web-stub__invite {
  margin: 0 0 var(--space-2);
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  font-weight: var(--velo-fw-bold);
  line-height: 1.3;
  color: var(--velo-text-primary);
  text-wrap: balance;
}

.web-stub__hint {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  line-height: 1.5;
  color: var(--velo-text-primary);
  text-wrap: balance;
}

.web-stub__actions {
  grid-area: actions;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  margin-top: var(--space-8);
}

/* The kit's primary VButton, md, as a link (VButton renders a <button>). */
.web-stub__open {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: var(--velo-size-50);
  box-sizing: border-box;
  padding: var(--velo-inset-12) var(--space-5);
  border: 1px solid var(--velo-glass-border);
  border-radius: var(--radius-full);
  background: var(--velo-primary);
  box-shadow: var(--velo-shadow-glow);
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  font-weight: var(--velo-fw-heading);
  color: var(--velo-white);
  text-decoration: none;
  transition:
    background-color var(--transition-fast),
    transform var(--transition-fast);
}

.web-stub__open:active {
  transform: scale(0.97);
  transition-duration: var(--velo-dur-press);
}

@media (hover: hover) {
  .web-stub__open:hover {
    background: var(--velo-primary-dark);
  }
}

.web-stub__bot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-4);
  max-width: 100%;
  margin-top: var(--space-2);
}

/* The bot's name: a link, not underlined (owner 1.12); wraps after `_`. */
.web-stub__name {
  min-width: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--velo-radius-12);
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  text-decoration: none;
  overflow-wrap: anywhere;
}

/* A 44px round button: the copy glyph, then the check on the primary fill. */
.web-stub__copy {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
  cursor: pointer;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast);
}

.web-stub__copy--done {
  background: var(--velo-primary);
  color: var(--velo-white);
}

.web-stub__open:focus-visible,
.web-stub__name:focus-visible,
.web-stub__copy:focus-visible {
  outline: 2px solid var(--velo-border-input-focus);
  outline-offset: 2px;
}

/* Holds its line while empty, so the card does not jump on a copy. */
.web-stub__status {
  min-height: 1.5em;
  margin: var(--space-1) 0 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  line-height: 1.5;
  color: var(--velo-text-primary);
}

/* A 320 px phone (DSGN-42): the smaller title, tighter padding. */
@media (max-width: 359px) {
  .web-stub {
    padding: var(--space-4);
  }

  .web-stub__body {
    padding: var(--space-5) var(--space-4);
  }

  .web-stub__title {
    font-size: var(--velo-fs-32);
  }
}

/* 744 px: the text above, the QR code and the button side by side below.
   The invite takes the ramp's 32 (the mock-up's 36 is no step of it). */
@media (min-width: 744px) {
  .web-stub__body {
    grid-template-areas:
      'text text'
      'qr actions';
    grid-template-columns: auto var(--velo-content-width);
    align-items: center;
    column-gap: var(--space-10);
    width: auto;
    max-width: none;
    padding: var(--space-10);
  }

  .web-stub__invite {
    font-size: var(--velo-fs-32);
  }

  .web-stub__qr {
    grid-area: qr;
    margin-top: var(--space-8);
  }
}

/* 1024 px: two columns -- the text and the button left, the QR code right. */
@media (min-width: 1024px) {
  .web-stub__body {
    grid-template-areas:
      'text qr'
      'actions qr';
    grid-template-columns: 480px auto;
    justify-items: start;
    text-align: start;
  }

  .web-stub__text {
    align-items: flex-start;
  }

  .web-stub__actions {
    align-items: flex-start;
    width: var(--velo-content-width);
  }

  .web-stub__bot {
    justify-content: flex-start;
  }

  /* The name's text lines up with the button's edge, its padding outside. */
  .web-stub__name {
    margin-left: calc(-1 * var(--space-3));
  }

  .web-stub__qr {
    margin-top: 0;
  }
}

/* FE-427: the sign-in left, the way to the bot right, two equal columns on the
   card. The selectors outweigh the stub's own layouts at every width. */
.web-stub--sign-in .web-stub__body {
  grid-template-areas: none;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  justify-items: stretch;
  align-items: stretch;
  column-gap: 0;
  width: 100%;
  max-width: calc(2 * (var(--velo-content-width) + 2 * var(--space-10)));
  padding: var(--space-8) 0;
  text-align: center;
}

.web-stub--sign-in .web-stub__sign-in {
  min-width: 0;
  padding: 0 var(--space-5);
}

/* What only the white card needs: below 744 px there is none, and the sign-in
   keeps the rims and colours it has on the page. */
@media (min-width: 744px) {
  /* The e-mail forms' fields sit on white here: they keep the card rim (FE-344). */
  .web-stub--sign-in .web-stub__body {
    --velo-border-input-rest: var(--velo-border-input-on-card);
  }

  /* The sign-in's pale lines are drawn for the page's background, and gold's
     tints do not pass AA on white (the card's rule for text, above). */
  .web-stub--sign-in :deep(.login__message),
  .web-stub--sign-in :deep(.login__hint),
  .web-stub--sign-in :deep(.login__switch),
  .web-stub--sign-in :deep(.email-code-actions__action),
  .web-stub--sign-in :deep(.new-password__rule) {
    color: var(--velo-text-primary);
  }
}

.web-stub--sign-in .web-stub__way {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-width: 0;
  padding: 0 var(--space-5);
  border-left: 1px solid var(--velo-border-card);
}

.web-stub__audience {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  font-weight: var(--velo-fw-bold);
  line-height: 1.3;
  color: var(--velo-text-primary);
  text-wrap: balance;
}

/* The code first, then the button and the name (the code is not focusable,
   so the keyboard's order is what the eye sees). */
.web-stub--sign-in .web-stub__qr {
  order: 1;
  /* The code's quiet zone adds its own space. */
  margin-top: var(--space-2);
}

.web-stub--sign-in .web-stub__actions {
  order: 2;
  align-items: center;
  width: 100%;
  max-width: var(--velo-content-width);
  margin-top: var(--space-5);
}

.web-stub--sign-in .web-stub__bot {
  justify-content: center;
}

.web-stub--sign-in .web-stub__name {
  margin-left: 0;
}

/* A window narrowed after the page opened: the sign-in as it is on its own. */
@media (max-width: 743px) {
  .web-stub--sign-in {
    padding: 0;
  }

  .web-stub--sign-in .web-stub__body {
    grid-template-columns: minmax(0, 1fr);
    max-width: var(--velo-screen-width);
    padding: 0;
    border: none;
    background: none;
  }

  .web-stub--sign-in .web-stub__sign-in {
    padding: var(--space-5);
  }

  .web-stub--sign-in .web-stub__way {
    display: none;
  }
}
</style>
