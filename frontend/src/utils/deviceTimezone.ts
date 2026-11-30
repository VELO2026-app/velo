// =============================================================================
// VELO Frontend -- The device's time zone
// =============================================================================
// The browser has no zone database of its own to ask, so the zone Intl
// resolves is probed through Intl again: an invalid timeZone makes the
// constructor throw RangeError. Used where a NEW account's zone is first set
// (the onboarding finish, the email sign-up -- FE-282): its profile zone is
// only the server default then. The backend accepts any known IANA id in
// either spelling and stores it canonical (app/core/timezones.py), so the
// detected zone is sent as-is.
// =============================================================================

/** The fallback when the device names no valid zone. */
export const FALLBACK_TIMEZONE = 'UTC'

/**
 * Whether `zone` is an IANA id this browser knows.
 *
 * @returns True when Intl accepts it as a timeZone.
 */
export function isValidIana(zone: string): boolean {
  if (!zone) return false
  try {
    Intl.DateTimeFormat(undefined, { timeZone: zone })
    return true
  } catch {
    return false
  }
}

/** The device's IANA zone, or FALLBACK_TIMEZONE when it names none valid. */
export function detectDeviceTimezone(): string {
  let detected: string
  try {
    detected = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    detected = ''
  }
  return isValidIana(detected) ? detected : FALLBACK_TIMEZONE
}
