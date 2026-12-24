// =============================================================================
// VELO Frontend -- the call screens, by the connector that holds the meeting
// (BE-422)
// =============================================================================
//
// The server names the connector of a meeting (`connector` of GET .../entry);
// this registry gives the screen of that name: calls/<name>/CallScreen.vue.
// Adding a service of a new kind is adding a folder, and nothing outside it
// says its name. The build reads the same folders (vite.config.ts takes the
// library of each from its library.json).
//
// A name with no folder here is a server newer than this page: null, and the
// practice screen asks the person to update the app.
//
// Each screen comes with the first press that needs it: its code and its
// library cost nothing to whoever never enters such a meeting.
// =============================================================================

import type { Component } from 'vue'
import type { EntryResolveResponse } from '@/api/types'

/** What every call screen is given (CallScreen.vue of each connector takes a part of it). */
export interface CallScreenProps {
  practiceId: string
  title: string
  /** The practice's own master: starts the call and may end it for everybody. */
  isHost: boolean
  /** The meeting this screen enters; a greater one means the practice went to another service. */
  generation: number
  /** There is a service to move the practice to. */
  canMove: boolean
  selfName: string
  selfAvatarUrl: string | undefined
  hostAvatarUrl: string | undefined
  /** One to one: the person is here to talk, so the microphone starts on. */
  isPrivate: boolean
  /** Path of what follows the call, for a library that reloads the page to leave. */
  after: string
  /** What must be done before the entry (marking the booking); never rejects. */
  prepare: () => Promise<void>
}

/** What a call screen tells the practice screen. */
export type CallScreenEmits = {
  /** It is over: whether the person was in the call. */
  close: [attended: boolean]
  /** The practice goes on in another meeting; `entry` -- the way in, where it is known. */
  moved: [entry: EntryResolveResponse | null]
}

const SCREENS = import.meta.glob<{ default: Component }>('./*/CallScreen.vue')

/** Whether this build has a screen for the connector. */
export function knowsConnector(connector: string): boolean {
  return Object.hasOwn(SCREENS, `./${connector}/CallScreen.vue`)
}

/**
 * The screen of a connector, loaded.
 *
 * @returns null -- this build knows no such connector.
 * @throws whatever the import throws: the code did not arrive, a retry helps.
 */
export async function loadCallScreen(connector: string): Promise<Component | null> {
  const load = SCREENS[`./${connector}/CallScreen.vue`]
  return load === undefined ? null : (await load()).default
}
