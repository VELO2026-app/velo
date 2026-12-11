// =============================================================================
// VELO Frontend -- Practice languages (shared source, E16)
// =============================================================================
//
// The flat set of languages a master can run practices in. Single source of
// truth for the application wizard (MasterApplyView step 2), the profile
// editor (EditProfileView, master variant) and the console's master form
// (MasterProfileForm). Plain human-readable strings, stored on the master
// profile as data.profile.languages (mirrors methods).
//
// tz-i18n: the stored values are ENDONYMS -- storage canon, not UI copy (e.g.
// Russian under its own endonym alongside 'English'); the vocabulary lives in
// the locales/ru/languages.json seed for the same reason taxonomy.json does.
// A screen never prints a stored value: it prints the language's name in the
// interface language (practiceLanguageName, FE-416).
// =============================================================================

// ?raw + JSON.parse: VueI18nPlugin precompiles every plain locales/**/*.json
// import into message ASTs; this seed is DATA (the stored vocabulary), so its
// leaves must stay plain strings.
import languagesSeedRaw from '@/locales/ru/languages.json?raw'
import { t } from '@/locales'

type SeedLanguage = { value: string; code: string }

const languagesSeed = JSON.parse(languagesSeedRaw) as { languages?: { list?: SeedLanguage[] } }
const [firstLanguage, secondLanguage, ...otherLanguages] = languagesSeed.languages?.list ?? []
if (firstLanguage === undefined || secondLanguage === undefined) {
  throw new Error('languages seed must list at least two languages')
}
/** The practice languages a master can choose, as stored endonyms, in the order shown. */
export const LANGUAGES: readonly [string, string, ...string[]] = [
  firstLanguage.value,
  secondLanguage.value,
  ...otherLanguages.map((language) => language.value),
]

const NAME_CODES = new Map(
  [firstLanguage, secondLanguage, ...otherLanguages].map(({ value, code }) => [value, code]),
)

/**
 * The name of a stored practice language in the interface language.
 *
 * @param stored - a value of data.profile.languages
 * @returns the name to show; a value outside the vocabulary comes back as stored
 */
export function practiceLanguageName(stored: string): string {
  const code = NAME_CODES.get(stored)
  return code === undefined ? stored : t(`ui.practiceLanguageNames.${code}`)
}
