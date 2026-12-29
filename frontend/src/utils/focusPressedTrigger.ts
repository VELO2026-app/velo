/**
 * Focus the button that was just pressed.
 *
 * WebKit (Telegram on iOS) does not focus a tapped button. A field drawn as a button shows its
 * ring on focus, and the sheet it opens hands focus back to it on close, so the press has to
 * give it focus itself. Call it first in the click handler that opens the sheet.
 *
 * @param event - The click on the trigger.
 *
 * @see FE-556
 */
export function focusPressedTrigger(event: MouseEvent): void {
  ;(event.currentTarget as HTMLElement).focus({ preventScroll: true })
}
