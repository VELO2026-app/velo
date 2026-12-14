import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.doUnmock('@/locales/ru/languages.json?raw')
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('LANGUAGES', () => {
  it('lists the practice languages from the seed as endonyms, in order', async () => {
    const { LANGUAGES } = await import('./languages')
    expect(LANGUAGES).toEqual(['Русский', 'English', 'Українська'])
  })

  it("offers the instance's default language first (FE-458)", async () => {
    vi.stubEnv('VITE_DEFAULT_LOCALE', 'uk')

    const { LANGUAGES } = await import('./languages')

    expect(LANGUAGES).toEqual(['Українська', 'Русский', 'English'])
  })

  it('fails loudly when the seed lists fewer than two languages', async () => {
    vi.resetModules()
    vi.doMock('@/locales/ru/languages.json?raw', () => ({
      default: JSON.stringify({ languages: { list: [{ value: 'Only one', code: 'en' }] } }),
    }))
    await expect(import('./languages')).rejects.toThrow('at least two languages')
  })
})

describe('practiceLanguageName', () => {
  it('names a stored language in the interface language, not by its stored value', async () => {
    const { practiceLanguageName } = await import('./languages')

    expect(practiceLanguageName('English')).toBe('Английский') // the default locale, ru
  })

  it('shows a value outside the vocabulary as stored', async () => {
    const { practiceLanguageName } = await import('./languages')

    expect(practiceLanguageName('Deutsch')).toBe('Deutsch')
  })
})

describe('orderedLanguages', () => {
  it('lists a saved profile in the offered order, a value outside the vocabulary last', async () => {
    vi.stubEnv('VITE_DEFAULT_LOCALE', 'uk')

    const { orderedLanguages } = await import('./languages')

    expect(orderedLanguages(['Deutsch', 'English', 'Українська'])).toEqual([
      'Українська',
      'English',
      'Deutsch',
    ])
  })

  it('keeps the saved order where the instance offers the seed order', async () => {
    const { orderedLanguages } = await import('./languages')

    expect(orderedLanguages(['English', 'Русский'])).toEqual(['English', 'Русский'])
  })
})
