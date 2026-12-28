// =============================================================================
// A skin with its own direction icon (FE-381): the three places of the task
// =============================================================================
// The session card and the method chips draw the skin's sign for a direction
// that has no artwork of its own; a direction with artwork keeps it. Without a
// skin icon (the core build) the other suites pin IconDirectionDefault.
// =============================================================================

import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

import MasterCard from '@/components/shared/MasterCard.vue'
import PracticeHeroCard from '@/components/shared/PracticeHeroCard.vue'
import { IconYoga } from '@/components/icons'
import { practiceIconFor } from '@/utils/displayHelpers'
import { methodChipFor } from '@/utils/methodChips'

// The cards need neither the catalog request nor a router to draw a chip.
vi.mock('@/composables/queries/taxonomy', () => ({ useTaxonomyCatalog: vi.fn() }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

vi.mock('virtual:skin-direction', () => {
  const drawing = (d: string) => ({
    tag: 'svg',
    attrs: { viewBox: '0 0 12 12' },
    children: [{ tag: 'path', attrs: { d } }],
  })
  return { SKIN_DIRECTION_ICON: { default: drawing('M1 1h10'), small: drawing('M2 2h8') } }
})

const paths = (wrapper: ReturnType<typeof mount>): (string | undefined)[] =>
  wrapper.findAll('path').map((path) => path.attributes('d'))

describe("a direction without artwork draws the skin's icon", () => {
  it('on the session card: the full drawing', () => {
    const card = mount(PracticeHeroCard, { props: { title: 'Session', direction: 'cbt' } })
    expect(paths(card)).toContain('M1 1h10')
  })

  it("on the chips of a psychologist's card: the small drawing", () => {
    const card = mount(MasterCard, { props: { masterName: 'Irina', methods: ['CBT'] } })
    expect(paths(card)).toContain('M2 2h8')
    expect(paths(card)).not.toContain('M1 1h10')
  })

  it('on the chips of the profile, which draw the same chip icon', () => {
    const chip = mount(methodChipFor('CBT').icon, { props: { size: 12 } })
    expect(paths(chip)).toEqual(['M2 2h8'])
  })

  it('a direction with artwork of its own keeps it', () => {
    expect(practiceIconFor({ direction: 'yoga' })).toBe(IconYoga)
  })
})
