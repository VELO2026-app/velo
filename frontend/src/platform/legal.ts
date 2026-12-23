// =============================================================================
// VELO Frontend -- the brand's legal documents (FE-194, BE-225)
// =============================================================================
//
// The documents are files of the instance's texts package, not the backend's:
// the frontend's own nginx serves them, before a sign-in too.
//
// GET /texts/legal/index.json               -- the documents in force
// GET /texts/legal/<id>/<version>/<lang>.md -- one text: Markdown, no HTML
//
// The form is frontend/scripts/lib/texts-package.mjs's: the deploy machine
// refuses a package that breaks it. The version is in the path, so an index
// read before a rollout meets a 404 and never the new text under the old
// version. Not api.request, and not in src/api/: those go to the backend, with
// the person's token.
// =============================================================================

import { ApiNetworkError, ApiResponseError } from '@/api/client'

const LEGAL_URL = '/texts/legal/'
const LEGAL_TIMEOUT_MS = 15_000

/** Whose document it is: accepted at the sign-up, or in the master's application. */
export type LegalSet = 'user' | 'master'

/** A document in force, as the brand's index names it. */
export interface LegalDocument {
  id: string
  set: LegalSet
  /** `X.Y`; a version below 1.0 is a draft. */
  version: string
  /** A calendar day, `YYYY-MM-DD`. */
  effective_from: string
  /** By language code; the package has a title in every language of the instance. */
  title: Record<string, string>
}

/** The file is not there, or there is nothing in it. */
export class LegalTextMissingError extends Error {
  constructor(file: string) {
    super(`No text in ${LEGAL_URL}${file}`)
    this.name = 'LegalTextMissingError'
  }
}

/** Read one file of legal/; null when the server has no such file. */
async function readFile(file: string): Promise<string | null> {
  // Not AbortSignal.timeout: older iOS webviews do not have it (platform/launch.ts).
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LEGAL_TIMEOUT_MS)
  let response: Response
  let body: string
  try {
    // eslint-disable-next-line velo-api/no-headers-outside-api -- a static file of the frontend's own origin: no header, not the API
    response = await fetch(`${LEGAL_URL}${file}`, {
      signal: controller.signal,
    })
    body = await response.text()
  } catch {
    throw new ApiNetworkError()
  } finally {
    clearTimeout(timer)
  }
  if (response.status === 404) return null
  // A page in place of the file (a captive portal, a dev server's fallback) is
  // a failed read, with a retry, and not "there are no documents".
  const isPage = (response.headers.get('content-type') ?? '').includes('text/html')
  if (!response.ok || isPage) {
    throw new ApiResponseError(response.status, `Cannot read ${LEGAL_URL}${file}`)
  }
  return body
}

function isLegalDocument(value: unknown): value is LegalDocument {
  if (value === null || typeof value !== 'object') return false
  const { id, set, version, effective_from, title } = value as Record<string, unknown>
  return (
    typeof id === 'string' &&
    (set === 'user' || set === 'master') &&
    typeof version === 'string' &&
    typeof effective_from === 'string' &&
    title !== null &&
    typeof title === 'object'
  )
}

/**
 * The documents in force, both sets, in the brand's order. Empty when the
 * instance's package has none or is not mounted: the two answer alike, so an
 * empty list is no leave to go on past a consent (FE-195, FE-196).
 *
 * @throws ApiNetworkError or ApiResponseError when the index cannot be read; a
 *   broken index is a failed read, never a shorter list.
 */
export async function getLegalDocuments(): Promise<LegalDocument[]> {
  const body = await readFile('index.json')
  if (body === null) return []
  let index: unknown
  try {
    index = JSON.parse(body)
  } catch {
    index = null
  }
  const documents = (index as { documents?: unknown } | null)?.documents
  if (!Array.isArray(documents) || !documents.every(isLegalDocument)) {
    throw new ApiResponseError(200, `Cannot read ${LEGAL_URL}index.json`)
  }
  return documents
}

/**
 * The Markdown of one version of a document.
 *
 * @throws LegalTextMissingError when that version is gone or its text is empty.
 * @throws ApiNetworkError or ApiResponseError when the file cannot be read.
 */
export async function getLegalText(id: string, version: string, language: string): Promise<string> {
  const file = `${id}/${version}/${language}.md`
  const body = await readFile(file)
  if (body === null || body.trim() === '') throw new LegalTextMissingError(file)
  return body
}
