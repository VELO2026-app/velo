// =============================================================================
// VELO Frontend -- order numbers of catalog items (FE-262)
// =============================================================================

/**
 * Whether the text of an order field is a whole number: an optional minus and
 * digits. Blank is not, nor is "1e3", which Number() would read as 1000.
 */
export function isWholeNumber(text: string): boolean {
  return /^-?\d+$/.test(text.trim())
}

/**
 * The order number that puts a new item last: one past the largest in use,
 * or 1 for the first item. The API's default (0) would put it first.
 *
 * @param orders - the `display_order` of every item already in the list
 */
export function nextDisplayOrder(orders: readonly number[]): number {
  return Math.max(0, ...orders) + 1
}
