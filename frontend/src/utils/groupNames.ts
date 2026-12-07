// =============================================================================
// VELO Frontend -- Display names of the master's student groups (FE-330)
// =============================================================================
//
// The backend names its two system groups in Russian whatever the interface
// language is (groups_service.py: the "students" and "deleted" rows of
// GET /masters/me/groups). The screens therefore never show `group.name` of a
// system group: they ask `groupDisplayName`, which keys the name off the
// contract's `kind` and reads it from the catalog. A skin's texts package can
// rename a system group (or say it is not a group at all) by overriding the
// two keys below; no screen code changes.
// =============================================================================

import { t } from '@/locales'
import type { GroupKind } from '@/api/groups'

/** The system kinds: the groups the backend names itself and never lets the master edit. */
export type SystemGroupKind = Exclude<GroupKind, 'custom'>

/**
 * The catalog name of a system group (i18n:masterScreens.masterGroups.systemNames.students,
 * i18n:masterScreens.masterGroups.systemNames.deleted).
 *
 * @param kind - The system kind; also the slug the backend uses as the group's id.
 * @returns The name in the interface language.
 */
export function systemGroupName(kind: SystemGroupKind): string {
  return kind === 'students'
    ? t('masterScreens.masterGroups.systemNames.students')
    : t('masterScreens.masterGroups.systemNames.deleted')
}

/**
 * The name a screen shows for a group.
 *
 * @param group - A group's contract `kind` and the `name` it arrived with.
 * @returns The catalog name for a system group; the master's own `name` for a custom one.
 */
export function groupDisplayName(group: { kind: GroupKind; name: string }): string {
  return group.kind === 'custom' ? group.name : systemGroupName(group.kind)
}
