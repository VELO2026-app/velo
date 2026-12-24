import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useCallOutageStore } from '@/stores/callOutage'

describe('callOutage', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('remembers a practice once and forgets that one only', () => {
    const outage = useCallOutageStore()
    outage.remember('p1')
    outage.remember('p1')
    outage.remember('p2')
    expect(outage.down).toEqual(['p1', 'p2'])

    outage.forget('p1')
    expect(outage.isDown('p1')).toBe(false)
    expect(outage.isDown('p2')).toBe(true)
  })

  it('starts anew for another person', () => {
    const outage = useCallOutageStore()
    outage.remember('p1')
    outage.$reset()
    expect(outage.isDown('p1')).toBe(false)
  })
})
