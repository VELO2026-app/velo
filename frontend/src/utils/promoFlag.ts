/**
 * Whether promo codes are offered in the app. One switch for both ends: the
 * field where a client enters a code (BookingPopup) and the places where a
 * code is created (the master's promo screens, the console's Finance tab). A
 * code nobody can apply must not be created (FE-475).
 *
 * @remarks Off means hidden, not removed: the codes already made stay in the
 * lists and can still be deactivated.
 */
export const PROMO_ENABLED: boolean = false
