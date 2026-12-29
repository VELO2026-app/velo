<!--
  VELO Frontend -- SchoolMembersView (tz-curator.md §1.11)

  The school's participants on ONE screen (§1.11, owner 2026-09-22): the
  masters/students glass switcher (labels
  i18n:user.screens.schoolMembers.tabs.masters /
  i18n:user.screens.schoolMembers.tabs.students, VSegmentTrack
  variant="tabs") sits above
  the search, and the active roster rides ?kind= so a refresh or a deep link
  reopens the same list. Curator-only surface: the server answers everyone
  else with the same masked 404 as before (P-08), and the 404 state hides
  the switcher -- an unavailable school has no rosters to switch between.

  Data: GET /masters/me/schools/{id}/members?kind&search&limit&offset
  (the curator handle). The server order is kept verbatim -- recently joined
  first; the client never re-sorts. Search re-queries the same endpoint after
  a 300ms debounce with the input trimmed; every (tab, search) is its own
  Colada entry (FE-166 step 6), so a superseded answer lands in its own
  entry instead of painting over the newer list. SWITCHING tabs resets the search and
  reloads -- a new roster is a fresh screen, not a filtered version of the
  previous one, and every load still carries the kind filter: the
  no-unfiltered-load invariant of §1.11.3 survives, only its home moved from
  a static route prop to the query.

  Tapping a row opens the member's profile: a master -> the EXISTING public
  master profile (user-master-public -- one page for both zones, no new
  screen); a student -> the school-context student profile (there is no
  public student page, and the CRM one 404s for school-only students), where
  the curator's actions (offer the master role / remove) live -- the T24-19
  rule from MasterGroupDetailView: a row navigates, it does not act.

  States are the list canon: loader -> 404 (unavailable-school title
  i18n:user.screens.schoolMembers.unavailable, the same
  P-08 masking every school surface gives) -> first-page error + retry ->
  rows / two different empties (no members vs no search hits), the
  show-more control (i18n:common.showMore) for the next page; a later-page
  failure keeps the list and reports
  through a toast (the admin-lists pattern).
-->

<template>
  <div class="school-members">
    <VHeader :title="t('user.screens.schoolMembers.title')" show-back @back="goBack" />

    <div class="school-members__content">
      <!-- The glass switcher (§1.11): the merged screen's tab strip. Hidden
           on the 404 rung -- an unavailable school has no rosters to switch
           between. -->
      <VSegmentTrack
        v-if="!notFound"
        :model-value="kind"
        :options="kindOptions"
        variant="tabs"
        :aria-label="t('user.screens.schoolMembers.tabsAria')"
        @update:model-value="switchKind"
      />

      <!-- The search rides the roster tabs; the removed tab
           (i18n:user.screens.schoolMembers.tabs.blocked) has nothing
           to search, so the field sits out. -->
      <div v-if="kind !== 'blocked'" class="school-members__search">
        <div class="school-members__search-field">
          <VInput
            v-model="search"
            kind="search"
            maxlength="100"
            :placeholder="searchPlaceholder"
            :aria-label="searchPlaceholder"
          />
        </div>
      </div>

      <!-- Loading (first page) -->
      <div v-if="loading" class="school-members__state">
        <VLoader size="lg" />
      </div>

      <!-- 404: the school is not available to this viewer (deleted, or the
           membership/curatorship is gone) -- masked like every school surface. -->
      <VEmptyState
        v-else-if="notFound"
        icon="notfound"
        :title="t('user.screens.schoolMembers.unavailable')"
        :description="t('user.screens.schoolMembers.unavailableHint')"
      >
        <template #action>
          <VButton variant="primary" @click="goBack">{{
            t('user.screens.schoolMembers.common.backToSchool')
          }}</VButton>
        </template>
      </VEmptyState>

      <!-- First-page failure: this school may well be fine, retry is worth it. -->
      <VEmptyState
        v-else-if="error"
        icon="warning"
        :title="errorTitle"
        :description="error ?? undefined"
      >
        <template #action>
          <VButton variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
        </template>
      </VEmptyState>

      <template v-else>
        <template v-if="kind === 'blocked'">
          <div v-for="person in blockedItems" :key="person.user_id" class="school-members__blocked">
            <VAvatar :name="person.name" :url="person.avatar_url ?? undefined" size="sm" />
            <div class="school-members__blocked-text">
              <span class="school-members__blocked-name">{{ person.name }}</span>
              <span class="school-members__blocked-meta">
                {{
                  t('user.screens.schoolMembers.blockedMeta', {
                    kind:
                      person.kind === 'master'
                        ? t('user.screens.schoolMembers.roleMaster')
                        : t('user.screens.schoolMembers.roleStudent'),
                    date: formatShortDate(person.blocked_at),
                  })
                }}
              </span>
            </div>
            <VButton
              size="sm"
              variant="secondary"
              :loading="unblocking === person.user_id"
              @click="onUnblock(person)"
            >
              {{ t('user.screens.schoolMembers.unblock') }}
            </VButton>
          </div>
        </template>
        <template v-else>
          <SchoolMemberRow
            v-for="member in rosterItems"
            :key="member.user_id"
            :member="member"
            :no-profile="kind === 'master' && !userZoneLinks"
            @open="openMember"
          />
        </template>

        <!-- §1.11.3: two different empties -- no members at all vs no search
             hits. Different problems, different sentences. -->
        <VEmptyState
          v-if="items.length === 0"
          icon="group"
          :title="trimmedSearch ? t('common.searchNoHits') : emptyTitle"
          :description="trimmedSearch ? t('common.searchHint') : emptyDescription"
        >
          <template v-if="kind === 'blocked'" #icon>
            <IconLock :size="48" />
          </template>
        </VEmptyState>

        <VLoader v-if="fetchingMore" size="sm" />
        <VShowMore
          v-if="hasMore && !fetchingMore"
          :label="t('common.showMore')"
          @click="loadMore"
        />
      </template>
    </div>

    <!-- BE-76: a school master's tap on a student opens a DM right away (the
         existing composer, POST /chats/students). The curator's tap opens the
         school-context profile instead and never reaches this sheet. -->
    <SendMessageModal
      :open="messageTo !== null"
      :student-id="messageTo?.user_id ?? ''"
      :name="messageTo?.name ?? ''"
      @close="messageTo = null"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch, type Component } from 'vue'
import { useInfiniteQuery, useQuery, useQueryCache } from '@pinia/colada'
import {
  forgetSchoolRosters,
  schoolMembersQuery,
  schoolPageQuery,
  type SchoolMembersSource,
} from '@/composables/queries/schools'
import { screenQueryState } from '@/composables/queries/screenState'
import { useRoute, useRouter } from 'vue-router'
import { optionalRouteParam } from '@/router/routeParam'
import { unblockSchoolMember, type SchoolMemberKind } from '@/api/schools'
import { ApiResponseError } from '@/api/client'
import type { SchoolBlockedItem, SchoolRosterItem, SchoolViewer } from '@/api/types'
import SendMessageModal from '@/components/shared/SendMessageModal.vue'
import { IconLock } from '@/components/icons'
import SchoolMemberRow from '@/components/shared/SchoolMemberRow.vue'
import VShowMore from '@/components/shared/VShowMore.vue'
import { VAvatar, VButton, VEmptyState, VInput, VLoader, VSegmentTrack } from '@/components/ui'
import VHeader from '@/components/layout/VHeader.vue'
import { useToast } from '@/composables/useToast'
import { useDebouncedSearch } from '@/composables/useDebouncedSearch'
import { extractApiError } from '@/composables/useApiError'
import { formatShortDate } from '@/utils/format'
import { userZoneClosed } from '@/utils/masterWeb'

// §1.11 (owner 2026-09-22): the active roster rides ?kind= -- server truth
// in the URL, so a refresh or a deep link reopens the same list. The third
// tab (i18n:user.screens.schoolMembers.tabs.blocked -- owner 2026-09-30,
// BE-79 (2); labelled "Removed" since FE-97, owner 2026-11-03;
// ?kind=blocked unchanged) lists GET …/blocks for the curator, paged like
// the roster; it
// has no search (the endpoint takes limit/offset only). Unblock
// (i18n:user.screens.schoolMembers.unblock) sends DELETE …/blocks/{user_id}
// and re-reads the first page -- the person leaves the list and is back in
// the roster with their role (the other tabs re-read on switch). It is a
// view-local MemberTab, NOT SchoolMemberKind: 'blocked' is no kind of
// membership in the API.
type MemberTab = SchoolMemberKind | 'blocked'

const KIND_OPTIONS: ReadonlyArray<{ value: MemberTab; label: string; icon?: Component }> = [
  { value: 'master', label: t('user.screens.schoolMembers.tabs.masters') },
  { value: 'student', label: t('user.screens.schoolMembers.tabs.students') },
  { value: 'blocked', label: t('user.screens.schoolMembers.tabs.blocked'), icon: IconLock },
]

const route = useRoute()
const router = useRouter()
const toast = useToast()

const schoolId = computed(() => optionalRouteParam(route, 'id') ?? '')

/** The zone decides only navigation targets -- the data and the row set come
 *  from the server, exactly like on SchoolPageView. */
const inMasterZone = computed(() => String(route.name ?? '').startsWith('master'))
// FE-411: at a computer the cabinet has no way into the user zone (owner
// 11.12), and a school master's page is there, so those rows are off.
const noUserZone = userZoneClosed()
const userZoneLinks = computed(() => !(inMasterZone.value && noUserZone))

// -- Who is looking (BE-76) -----------------------------------------------------
//
// The viewer's tie to the school is the SERVER's answer (GET /schools/
// {id} -> viewer.relation), never a URL marker: it picks the endpoint and
// what a tap does. The curator reads /members (with his working fields) and
// opens the school-context profiles; a school MASTER, in the master zone only
// (owner decision; the user zone is FE-93's), reads /roster and messages a
// student directly. The school page entry is shared with the school page screen
// (schoolPageQuery): the roster waits for its answer, so a 404 there is the
// same masked rung.
const queryCache = useQueryCache()
const pageQuery = useQuery(() => schoolPageQuery(schoolId.value))
const relation = computed<SchoolViewer['relation'] | null>(
  () => pageQuery.data.value?.viewer.relation ?? null,
)

const isCurator = computed(() => relation.value === 'curator')
/** A school master reading the roster in the master zone. */
const asSchoolMaster = computed(() => relation.value === 'master' && inMasterZone.value)

/** The removed tab (i18n:user.screens.schoolMembers.tabs.blocked) is the
 *  curator's tab only (BE-79). */
const kindOptions = computed(() =>
  isCurator.value ? KIND_OPTIONS : KIND_OPTIONS.filter((option) => option.value !== 'blocked'),
)

function kindFromQuery(): MemberTab {
  if (route.query.kind === 'student') return 'student'
  if (route.query.kind === 'blocked') return 'blocked'
  return 'master'
}

const kind = ref<MemberTab>(kindFromQuery())

const searchPlaceholder = computed(() =>
  kind.value === 'master'
    ? t('user.screens.schoolMembers.empty.searchMaster')
    : t('user.screens.schoolMembers.empty.searchStudent'),
)
const emptyTitle = computed(() => {
  if (kind.value === 'blocked') return t('user.screens.schoolMembers.empty.blocked')
  return kind.value === 'master'
    ? t('user.screens.schoolMembers.empty.masters')
    : t('user.screens.schoolMembers.empty.students')
})
const emptyDescription = computed(() => {
  if (kind.value === 'blocked') {
    return t('user.screens.schoolMembers.blocked.empty')
  }
  return kind.value === 'master'
    ? t('user.screens.schoolMembers.masters.empty')
    : t('user.screens.schoolMembers.students.empty')
})
const errorTitle = computed(() => {
  if (kind.value === 'blocked') return t('user.screens.schoolMembers.loadFailed.blocked')
  return kind.value === 'master'
    ? t('user.screens.schoolMembers.loadFailed.masters')
    : t('user.screens.schoolMembers.loadFailed.students')
})

// FE-93: this screen mounts in the master zone only.
const pageRoute = computed(() => ({
  name: 'master-school',
  params: { id: schoolId.value },
}))

function goBack(): void {
  void router.push(pageRoute.value)
}

// -- Roster data -------------------------------------------------------------

const search = ref('')
const trimmedSearch = computed(() => search.value.trim())

// §1.11.3: search re-queries the same endpoint -- debounce 300ms, trim, offset
// back to 0 (a new search is a new entry). The timer is cleared on unmount
// (useDebouncedSearch). A programmatic clear (a tab switch, a URL sync)
// applies at once, without the debounce.
const debouncedSearch = ref('')

/** Set only when a switch or a query-sync programmatically clears the input;
 *  the watcher only fires on real value changes, so the flag cannot leak. */
let suppressSearchWatch = false

useDebouncedSearch(
  search,
  (query) => {
    debouncedSearch.value = query.trim()
  },
  {
    beforeSchedule: () => {
      if (!suppressSearchWatch) return true
      suppressSearchWatch = false
      debouncedSearch.value = ''
      return false
    },
  },
)

/** A programmatic clear (a tab switch, a URL sync): the input and the
 *  query clear together, in the same tick as the tab -- so the new tab's
 *  list is asked once, never first with the old search. */
function resetSearch(): void {
  debouncedSearch.value = ''
  if (search.value !== '') {
    suppressSearchWatch = true
    search.value = ''
  }
}

// The removed tab is the curator's alone; anyone else who lands on
// ?kind=blocked is moved to the masters tab once the relation is known.
// Immediate: the relation is often already cached (the school page screen
// just read it), and a lazy watch would never see it change.
watch(
  relation,
  (viewer) => {
    if (viewer !== null && viewer !== 'curator' && kind.value === 'blocked') {
      kind.value = 'master'
      void router.replace({ ...route, query: { ...route.query, kind: 'master' } })
    }
  },
  { immediate: true },
)

/** Which endpoint answers this viewer and tab (BE-76, BE-79). */
const source = computed<SchoolMembersSource>(() => {
  if (kind.value === 'blocked') return 'blocks'
  return relation.value === 'master' && inMasterZone.value ? 'roster' : 'members'
})

// -- Roster data (Pinia Colada, FE-166 step 6: schoolMembersQuery) --
//
// One entry per (school, endpoint, tab, search): an answer for an older
// search, another tab or another school never repaints the current list (the
// usePagination request counter before). The list waits for the viewer's
// relation, and never asks the removed tab for anyone but the curator.
const listQuery = useInfiniteQuery(() =>
  schoolMembersQuery({
    schoolId: schoolId.value,
    source: source.value,
    kind: kind.value,
    search: debouncedSearch.value,
    enabled: relation.value !== null && (kind.value !== 'blocked' || relation.value === 'curator'),
  }),
)
const listState = screenQueryState(listQuery)

const items = computed<(SchoolRosterItem | SchoolBlockedItem)[]>(
  () => listQuery.data.value?.pages.flatMap((page) => page.items) ?? [],
)

function is404(e: unknown): boolean {
  return e instanceof ApiResponseError && e.status === 404
}

// A 404 means THIS SCHOOL is not available to the viewer (P-08 masking), not
// "the list is empty" -- a different rung entirely; from the page or the list.
// Only from a settled request: an entry keeps its error while it refetches,
// and a school answering again must not read as unavailable meanwhile.
const notFound = computed(
  () =>
    (is404(pageQuery.error.value) && pageQuery.asyncStatus.value === 'idle') ||
    (is404(listQuery.error.value) && listQuery.asyncStatus.value === 'idle'),
)
const pageFailed = computed(
  () =>
    pageQuery.data.value === undefined &&
    pageQuery.status.value === 'error' &&
    pageQuery.asyncStatus.value === 'idle',
)
/** The first page failed (not a 404): the retry rung. A later page's failure is a toast. */
const error = computed<string | null>(() => {
  if (notFound.value) return null
  if (pageFailed.value) return extractApiError(pageQuery.error.value, t('common.checkConnection'))
  return listState.failed.value
    ? extractApiError(listQuery.error.value, t('common.checkConnection'))
    : null
})
/** Nothing to show yet and no verdict: the loader. */
const loading = computed(
  () => !notFound.value && error.value === null && listQuery.data.value === undefined,
)
/** A next page (or a refetch) on its way, under the rows already shown. */
const fetchingMore = computed(
  () => listQuery.data.value !== undefined && listQuery.asyncStatus.value === 'loading',
)
const hasMore = computed(() => listQuery.hasNextPage.value)

/** A later-page failure keeps the list on screen and reports non-destructively. */
async function loadMore(): Promise<void> {
  try {
    await listQuery.loadNextPage({ throwOnError: true, cancelRefetch: false })
  } catch (e) {
    toast.error(extractApiError(e, errorTitle.value))
  }
}

// -- The roster switcher (§1.11) -----------------------------------------------

/** A tab flip writes the tab into the URL with replace (switching rosters is
 *  not navigation history), resets the search, and reloads: every request
 *  still carries the kind filter, so the §1.11.3 invariant survives. A new
 *  roster is a fresh screen, not a filtered version of the previous one. */
async function switchKind(next: MemberTab): Promise<void> {
  if (next === kind.value) return
  kind.value = next
  resetSearch()
  await router.replace({
    name: 'master-school-members',
    params: { id: schoolId.value },
    query: { kind: next },
  })
}

// History navigation between ?kind= tabs is rare (switches use replace) but
// must not desync the tab. switchKind sets kind BEFORE its own replace, so
// that write lands here as a no-op.
watch(
  () => route.query.kind,
  (next) => {
    const fromUrl: MemberTab =
      next === 'student' ? 'student' : next === 'blocked' ? 'blocked' : 'master'
    if (fromUrl === kind.value) return
    kind.value = fromUrl
    resetSearch()
  },
)

// The one list holds either rows of the roster or rows of the removed tab
// (i18n:user.screens.schoolMembers.tabs.blocked) -- the
// tab decides which; these name it for the template.
const rosterItems = computed(() =>
  kind.value === 'blocked' ? [] : (items.value as SchoolRosterItem[]),
)
const blockedItems = computed(() =>
  kind.value === 'blocked' ? (items.value as SchoolBlockedItem[]) : [],
)

// BE-79 (2): unblock (i18n:user.screens.schoolMembers.unblock).
// 204 -> the first page is re-read, so the row
// leaves; 404 (already unblocked elsewhere) -> the same re-read, the list
// was simply stale; anything else -> the error toast, the row stays.
const unblocking = ref<string | null>(null)

/** The person is back in the school: this tab re-reads in place, the other tabs' cached rosters go. */
async function rereadRosters(): Promise<void> {
  forgetSchoolRosters(queryCache, schoolId.value)
  await listQuery.refetch()
}

async function onUnblock(person: SchoolBlockedItem): Promise<void> {
  if (unblocking.value) return
  unblocking.value = person.user_id
  try {
    await unblockSchoolMember(schoolId.value, person.user_id)
    toast.success(t('user.screens.schoolMembers.toast.unblocked'))
    await rereadRosters()
  } catch (e) {
    if (e instanceof ApiResponseError && e.status === 404) {
      await rereadRosters()
      return
    }
    toast.error(extractApiError(e, t('user.screens.schoolMembers.toast.unblockFailed')))
  } finally {
    unblocking.value = null
  }
}

function retry(): void {
  void pageQuery.refetch()
  if (relation.value !== null) void listQuery.refetch()
}

// -- Navigation: rows open the member's profile -------------------------------

/** The student a school master is writing to; null when the sheet is shut. */
const messageTo = ref<SchoolRosterItem | null>(null)

function openMember(member: SchoolRosterItem): void {
  // A master opens the EXISTING public profile (any zone can render it --
  // no guard on /user/masters/:id). A student has no public page, so their
  // school-context profile carries the curator actions instead.
  if (kind.value === 'master') {
    // Owner ruling 2026-09-30: the master's page carries the curator's action
    // menu when opened from the school context -- the roster passes the
    // ?schoolId= marker that turns the menu on (no new route, no new screen).
    // That marker is the CURATOR's: a school master opens the same public
    // page WITHOUT it, so no curator action shows up for him (BE-76).
    void router.push({
      name: 'user-master-public',
      params: { id: member.user_id },
      query: asSchoolMaster.value
        ? { name: member.name, avatar: member.avatar_url ?? '' }
        : { schoolId: schoolId.value, name: member.name, avatar: member.avatar_url ?? '' },
    })
    return
  }
  // BE-76: a school master writes to the student straight away; the
  // school-context student profile stays the curator's (owner decision 3).
  if (asSchoolMaster.value) {
    messageTo.value = member
    return
  }
  void router.push({
    name: 'master-school-student',
    params: { schoolId: schoolId.value, userId: member.user_id },
    // The profile renders instantly from the roster row's own data while its
    // real fetches run (the MasterGroupDetailView query canon).
    query: { name: member.name, avatar: member.avatar_url ?? '' },
  })
}
</script>

<style scoped>
.school-members__blocked {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) 0;
}
.school-members__blocked-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.school-members__blocked-name {
  font-weight: var(--velo-fw-medium);
}
.school-members__blocked-meta {
  color: var(--velo-text-secondary);
  font-size: var(--velo-fs-16);
}
.school-members {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.school-members__content {
  flex: 1;
  padding: var(--space-2) 0 var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.school-members__state {
  display: flex;
  justify-content: center;
  padding: var(--space-6) 0;
}

/* Search: the same DS glass pill as MasterGroupDetailView. */
.school-members__search {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}

.school-members__search-field {
  flex: 1;
  min-width: 0;
}

.school-members__search-field :deep(.v-input) {
  margin-bottom: 0;
}

.school-members__search-field :deep(.v-input__field) {
  background: var(--velo-glass-blue-15);
  border-radius: var(--radius-full);
  box-shadow: var(--velo-shadow-glow);
}
</style>
