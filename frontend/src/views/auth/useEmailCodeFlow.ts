// =============================================================================
// VELO Frontend -- the code step of the email sign-up and of the password reset (FE-289)
// =============================================================================
//
// The email flows have the same code step: a letter with a code went to an
// address, the person types it, and the screen can send another one. What was
// written twice (EmailRegisterForm, EmailResetForm) is here once:
//
//   - the state of the step: the flow's handle (`attempt`), the address the
//     letter went to (`sentTo`), the typed code, the request in flight;
//   - the refusals: which are worded under a field and which in the form's
//     alert line (FIELD_NOTICES), and the phrase of each;
//   - sending a code, and sending it again behind the wait of
//     useResendCooldown.
//
// What stays in the forms is what differs: the fields before the code, the
// request that starts the flow (`begin`), and how the flow ends. A flow on
// other doors of the backend also brings its own reading of their refusals
// (useCodeFlow: the signed-in account's doors in SchoolJoinEmailStep).
// =============================================================================

import { computed, nextTick, ref, shallowRef, type ShallowRef } from 'vue'
import { useResendCooldown } from '@/composables/useResendCooldown'
import {
  emailCodeFlowNoticeFor,
  emailNoticePhrase,
  type EmailCodeFlowNotice,
  type EmailFlowRequest,
} from './emailAuth'

/** Notices worded under a field, not in the form's alert line. */
const FIELD_NOTICES: ReadonlySet<string> = new Set([
  'address_invalid',
  'password_too_short',
  'password_too_long',
  'password_too_common',
  'code_wrong',
])

/** What the request that starts a flow gives back. */
export interface StartedFlow {
  /** The flow's handle, for the second step. */
  attempt: string
  /** The address the letter went to, as sent. */
  sentTo: string
}

/** How a flow's refusals are read into notices, and the notices into phrases. */
export interface CodeFlowWords<N extends string> {
  noticeFor: (error: unknown, request: EmailFlowRequest) => N
  phrase: (notice: N, error: unknown) => string
}

/** The sign-up's and the password reset's (emailAuth.ts). */
const SIGN_UP_WORDS: CodeFlowWords<EmailCodeFlowNotice> = {
  noticeFor: emailCodeFlowNoticeFor,
  phrase: emailNoticePhrase,
}

/** The code step of the sign-up and of the password reset: useCodeFlow in their words. */
export function useEmailCodeFlow(begin: () => Promise<StartedFlow>) {
  return useCodeFlow(begin, SIGN_UP_WORDS)
}

/**
 * The code step's state and actions.
 *
 * @remarks Call it in a component's setup: the wait before a new code is
 * cleared with the component.
 *
 * @param begin - The request that starts a flow and sends the letter; it
 *   throws the API error when refused. Called for the first code and for every
 *   new one (a new code is a new flow: the old one is over).
 * @param words - How the refusals of these doors are read and worded.
 */
export function useCodeFlow<N extends string>(
  begin: () => Promise<StartedFlow>,
  words: CodeFlowWords<N>,
) {
  const pending = ref(false)
  // Annotated: the generic form of shallowRef() reads as `any` to the linter.
  const notice: ShallowRef<N | null> = shallowRef(null)
  // The refusal behind the notice: the wait of a 429 and the tries left after
  // a wrong code are worded from it.
  const refusal = ref<unknown>(null)
  // "We sent a new code" is on screen.
  const resent = ref(false)
  const attempt = ref('')
  const sentTo = ref('')
  const code = ref('')
  const codeField = ref<{ focus: () => void } | null>(null)

  /** The function ref of the code field: `<EmailCodeField :ref="setCodeField" />`. */
  function setCodeField(field: unknown): void {
    codeField.value = field as { focus: () => void } | null
  }
  const { left: resendLeft, start: startResendWait } = useResendCooldown()

  /** The server's verdict on the password, worded for its field; '' for none. */
  const serverPasswordError = computed((): string =>
    notice.value?.startsWith('password_') ? words.phrase(notice.value, refusal.value) : '',
  )

  /** The refusal of the code, worded for its field; '' for none. */
  const codeError = computed((): string =>
    notice.value === 'code_wrong' ? words.phrase(notice.value, refusal.value) : '',
  )

  /** The form-level line: every notice not worded under a field. */
  const formNotice = computed((): string | null =>
    notice.value && !FIELD_NOTICES.has(notice.value)
      ? words.phrase(notice.value, refusal.value)
      : null,
  )

  /** Word a refusal of `request`: the start sends a letter, the form's own completion does not. */
  function refuse(error: unknown, request: EmailFlowRequest): void {
    notice.value = words.noticeFor(error, request)
    refusal.value = error
  }

  /** Drop what the last step said: its refusal and "a new code was sent". */
  function clearNotices(): void {
    notice.value = null
    resent.value = false
  }

  /** Focus the code field once it is on screen and enabled again. */
  async function focusCode(): Promise<void> {
    await nextTick()
    codeField.value?.focus()
  }

  /**
   * Send a code: start a flow, keep its handle, clear the typed code, begin the
   * wait before the next one.
   *
   * @returns Whether it went; a refusal is worded (`notice`), and a request
   *   already in flight sends nothing.
   */
  async function sendCode(): Promise<boolean> {
    if (pending.value) return false
    clearNotices()
    pending.value = true
    try {
      const started = await begin()
      attempt.value = started.attempt
      sentTo.value = started.sentTo
      code.value = ''
      startResendWait()
      return true
    } catch (error) {
      refuse(error, 'start')
      return false
    } finally {
      pending.value = false
    }
  }

  /** "Send the code again": a new code, then the field is focused. */
  async function resend(): Promise<void> {
    if (!(await sendCode())) {
      // The limit is spent: asking again at once ends the same way. Of a
      // start's 429, the sign-up says code_limit, the account's doors
      // rate_limited.
      if (notice.value === 'code_limit' || notice.value === 'rate_limited') startResendWait()
      return
    }
    resent.value = true
    await focusCode()
  }

  return {
    pending,
    notice,
    resent,
    attempt,
    sentTo,
    code,
    setCodeField,
    resendLeft,
    serverPasswordError,
    codeError,
    formNotice,
    refuse,
    clearNotices,
    focusCode,
    sendCode,
    resend,
  }
}
