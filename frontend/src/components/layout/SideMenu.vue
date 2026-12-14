<!--
  VELO Frontend -- SideMenu (FE-262, shared since FE-411)

  The left menu of a computer screen: the instance mark, groups of sections,
  and at the bottom the actions (a change of mode) and who is signed in. The
  web console (ConsoleSidebar) and the master's workplace (MasterWebSidebar)
  give it their sections; the menu knows nothing about either.

  Below 1200px (a tablet, a small laptop) it folds to an icon rail: captions
  and labels hide, the name stays as the item's tooltip and accessible name,
  a counter (or a dot) sits on the icon. Colours and sizes are skin tokens only.

  Test ids start with the caller's `testId`: `<testId>-sidebar`,
  `<testId>-nav-<item key>`, `<testId>-nav-count`, `<testId>-nav-dot`.
-->

<template>
  <aside class="side-menu" :data-testid="`${testId}-sidebar`">
    <div class="side-menu__brand">
      <VeloLogo :size="36" />
      <div class="side-menu__brand-text side-menu__wide-only">
        <span class="side-menu__brand-name">{{ t('common.brandName') }}</span>
        <span class="side-menu__brand-sub">{{ brandSub }}</span>
      </div>
    </div>

    <nav class="side-menu__nav" :aria-label="navLabel">
      <div v-for="group in groups" :key="group.key" class="side-menu__group">
        <p v-if="group.caption" class="side-menu__caption side-menu__wide-only">
          {{ group.caption }}
        </p>
        <RouterLink
          v-for="item in group.items"
          :key="item.key"
          :to="item.to"
          class="side-menu__item"
          :class="{ 'side-menu__item--active': item.active }"
          :aria-current="item.active ? 'page' : undefined"
          :title="item.label"
          :data-testid="`${testId}-nav-${item.key}`"
        >
          <component :is="item.icon" class="side-menu__icon" aria-hidden="true" />
          <span class="side-menu__label">{{ item.label }}</span>
          <span v-if="item.count" class="side-menu__count" :data-testid="`${testId}-nav-count`">
            {{ item.count }}
          </span>
          <span
            v-if="item.dot"
            class="side-menu__dot"
            role="img"
            :aria-label="item.dot"
            :data-testid="`${testId}-nav-dot`"
          />
        </RouterLink>
      </div>
    </nav>

    <div class="side-menu__footer">
      <button
        v-for="action in actions"
        :key="action.key"
        type="button"
        class="side-menu__item side-menu__item--quiet"
        :title="action.label"
        :data-testid="`${testId}-${action.key}`"
        @click="emit('action', action.key)"
      >
        <component :is="action.icon" class="side-menu__icon" aria-hidden="true" />
        <span class="side-menu__label">{{ action.label }}</span>
      </button>
      <component
        :is="me.to ? RouterLink : 'div'"
        v-bind="me.to ? { to: me.to, 'data-testid': `${testId}-me` } : {}"
        class="side-menu__me"
        :class="{ 'side-menu__me--link': me.to, 'side-menu__me--active': me.active }"
        :aria-current="me.active ? 'page' : undefined"
        :title="me.opens ?? me.name"
      >
        <VAvatar :name="me.name" :url="me.avatar" size="sm" />
        <div class="side-menu__me-text side-menu__wide-only">
          <span class="side-menu__me-name">{{ me.name }}</span>
          <span class="side-menu__me-role">{{ me.caption }}</span>
        </div>
        <span v-if="me.opens" class="side-menu__sr">{{ me.opens }}</span>
      </component>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { t } from '@/locales'
import { VAvatar, VeloLogo } from '@/components/ui'
import type { SideMenuAction, SideMenuGroup, SideMenuMe } from '@/components/layout/sideMenu'

defineProps<{
  /** Prefix of the test ids (header). */
  testId: string
  /** Under the instance name: which screen this menu belongs to. */
  brandSub: string
  /** Accessible name of the list of sections. */
  navLabel: string
  groups: readonly SideMenuGroup[]
  /** Quiet buttons above the account card. */
  actions: readonly SideMenuAction[]
  /** Who is signed in. */
  me: SideMenuMe
}>()

const emit = defineEmits<{
  /** An action button was pressed; carries its key. */
  action: [key: string]
}>()
</script>

<style scoped>
.side-menu {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: var(--space-2);
  width: 248px;
  height: 100%;
  box-sizing: border-box;
  padding: var(--space-5) var(--space-4) var(--space-4);
  overflow: hidden;
  background: var(--velo-glass-white-70);
  border-right: var(--velo-border-width) solid var(--velo-border-light);
}

.side-menu__brand {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0 var(--space-2) var(--space-3);
}

.side-menu__brand-text,
.side-menu__me-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.side-menu__brand-name {
  font-size: var(--velo-fs-20);
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.side-menu__brand-sub,
.side-menu__caption {
  font-size: var(--velo-fs-12);
  /* The menu is glass over the page: page-text ink, as the crumbs. */
  color: var(--velo-text-on-bg-muted);
}

/* On the white card the muted color is under 4.5:1; secondary is the
   skin's declared pair for text on a card. */
.side-menu__me-role {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.side-menu__nav {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--space-1);
  min-height: 0;
  overflow-y: auto;
  /* A menu taller than the window scrolls; the fade over the last 12px says
     there is more below. The padding keeps a menu that fits clear of it. */
  padding-bottom: var(--space-3);
  mask-image: linear-gradient(to bottom, black calc(100% - var(--space-3)), transparent);
}

.side-menu__group {
  display: flex;
  flex-direction: column;
  gap: var(--space-hairline);
}

.side-menu__caption {
  margin: 0;
  padding: var(--space-3) var(--space-3) var(--space-1);
}

.side-menu__item {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 36px;
  box-sizing: border-box;
  padding: 0 var(--space-3);
  border: 0;
  border-radius: var(--velo-radius-12);
  background: transparent;
  font: inherit;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition: background var(--velo-dur-fast) var(--velo-ease-out);
}

.side-menu__item:hover {
  background: var(--velo-bg-subtle);
}

.side-menu__item:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.side-menu__item--active,
.side-menu__item--active:hover {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
}

.side-menu__item--quiet {
  color: var(--velo-text-secondary);
}

.side-menu__icon {
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
}

.side-menu__label {
  flex: 1 1 auto;
  min-width: 0;
}

.side-menu__count {
  min-width: 20px;
  box-sizing: border-box;
  padding: 0 var(--space-1);
  border-radius: var(--velo-radius-pill);
  background: var(--velo-pink-300);
  font-size: var(--velo-fs-12);
  color: var(--velo-on-accent);
  text-align: center;
}

.side-menu__item--active .side-menu__count {
  background: var(--velo-on-accent);
  color: var(--velo-primary);
}

/* A dot with no number: the same pink as the counter, at the row's end. The
   inner ring is what makes it visible on the white menu: the golden pink alone
   is 2:1 against white, under the 3:1 a graphic needs. */
.side-menu__dot {
  flex: 0 0 auto;
  box-sizing: border-box;
  width: var(--velo-size-10);
  height: var(--velo-size-10);
  border: var(--velo-border-width) solid var(--velo-danger-text);
  border-radius: var(--radius-full);
  background: var(--velo-pink-300);
}

/* On the filled row it takes the counter's inverted colour. */
.side-menu__item--active .side-menu__dot {
  border-color: var(--velo-on-accent);
  background: var(--velo-on-accent);
}

.side-menu__footer {
  display: flex;
  flex-direction: column;
  gap: var(--space-hairline);
  padding-top: var(--space-2);
  border-top: var(--velo-border-width) solid var(--velo-border-light);
}

.side-menu__me {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--velo-bg-card-solid);
}

.side-menu__me--link {
  text-decoration: none;
}

.side-menu__me--link:hover {
  background: var(--velo-bg-subtle);
}

/* Read aloud, not drawn. */
.side-menu__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.side-menu__me--link:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.side-menu__me--active {
  outline: 2px solid var(--velo-primary);
}

.side-menu__me-name {
  overflow: hidden;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* A tablet or a small laptop: the icon rail. */
@media (max-width: 1199px) {
  .side-menu {
    width: 72px;
    padding: var(--space-4) var(--space-2);
  }

  .side-menu__brand {
    justify-content: center;
    padding: 0 0 var(--space-3);
  }

  .side-menu__wide-only,
  .side-menu__label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .side-menu__group + .side-menu__group {
    padding-top: var(--space-2);
    border-top: var(--velo-border-width) solid var(--velo-border-light);
  }

  .side-menu__item {
    justify-content: center;
    min-height: 40px;
    padding: 0;
  }

  .side-menu__icon {
    width: 20px;
    height: 20px;
  }

  .side-menu__dot {
    position: absolute;
    top: var(--space-2);
    right: var(--space-3);
  }

  .side-menu__count {
    position: absolute;
    top: 0;
    right: 0;
    min-width: 16px;
    font-size: var(--velo-fs-10);
  }

  .side-menu__me {
    justify-content: center;
    padding: var(--space-2) 0;
  }
}

/* A laptop window is about 780px tall once the browser chrome is out: every
   section, the captions and the footer must all show without
   scrolling the menu (an item below the fold is not found). The menu gets
   denser as the window gets lower, three steps. Last in the file, so it wins
   over the icon rail's sizes. */
@media (max-height: 900px) {
  .side-menu {
    gap: var(--space-1);
    padding-top: var(--space-4);
  }

  .side-menu__brand {
    padding-bottom: var(--space-2);
  }

  .side-menu__caption {
    padding-top: var(--space-2);
  }

  .side-menu__item {
    min-height: 32px;
  }

  .side-menu__footer {
    padding-top: var(--space-1);
  }

  .side-menu__me {
    margin-top: var(--space-1);
    padding-top: var(--space-1);
    padding-bottom: var(--space-1);
  }
}

@media (max-height: 820px) {
  .side-menu__caption {
    padding-top: var(--space-1);
  }

  .side-menu__item {
    min-height: 30px;
  }
}

/* A very low window: the captions give way to the dividers of the icon rail
   (the captions stay for a screen reader). */
@media (max-height: 740px) {
  .side-menu__caption {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .side-menu__group + .side-menu__group {
    padding-top: var(--space-1);
    border-top: var(--velo-border-width) solid var(--velo-border-light);
  }

  .side-menu__item {
    min-height: 28px;
  }
}
</style>
