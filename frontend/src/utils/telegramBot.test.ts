import { describe, expect, it } from 'vitest'
import { botNameBreaks, telegramBotName } from './telegramBot'

describe('telegramBotName', () => {
  it.each([
    ['https://t.me/velo_app_bot', 'velo_app_bot'],
    ['https://telegram.me/veloappbot', 'veloappbot'],
    ['https://T.ME/Goodo_App_Bot?start=web', 'Goodo_App_Bot'],
    ['https://t.me/velo_app_bot/app', 'velo_app_bot'],
    [
      'https://www.telegram.me/velo_practice_space_meetings_bot',
      'velo_practice_space_meetings_bot',
    ],
  ])('%s -> %s', (url, name) => {
    expect(telegramBotName(url)).toBe(name)
  })

  it.each([
    ['not a link', 'no URL'],
    ['https://example.com/velo_app_bot', 'another host'],
    ['https://t.me/', 'no name'],
    ['https://t.me/bot', 'shorter than five characters'],
    ['https://t.me/1velo_bot', 'a digit first'],
    ['https://t.me/+AbCdEf', 'an invite link'],
    [`https://t.me/${'a'.repeat(33)}`, 'longer than 32 characters'],
  ])('%s: no name (%s)', (url) => {
    expect(telegramBotName(url)).toBeNull()
  })
})

describe('botNameBreaks', () => {
  it('cuts after each underscore and joins back into the name', () => {
    expect(botNameBreaks('velo_app_bot')).toEqual(['velo_', 'app_', 'bot'])
    expect(botNameBreaks('veloappbot')).toEqual(['veloappbot'])
  })
})
