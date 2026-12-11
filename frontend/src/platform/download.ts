// =============================================================================
// VELO Frontend -- handing a file the app built to the browser
// =============================================================================
//
// The one place that turns bytes into a download. A link with `download` is
// what a desktop browser takes; the web console is the only caller.
// =============================================================================

/** How long the file's address stays alive: the browser reads it after the click returns. */
const REVOKE_AFTER_MS = 10_000

/**
 * Save a file to the user's downloads.
 *
 * @param blob - the file's content, with its MIME type
 * @param fileName - the name to propose, extension included
 */
export function downloadFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS)
}
