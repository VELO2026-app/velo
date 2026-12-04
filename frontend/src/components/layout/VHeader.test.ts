// =============================================================================
// VELO Frontend -- VHeader Unit Tests (FE-330: the opt-in two-line title)
// =============================================================================
//
// happy-dom has no layout, so the wrap itself (two lines instead of an ellipsis) is judged in
// a real browser; what the unit suite pins is the switch: only `wrapTitle` puts the wrapping
// class on the title, and every other header stays the one-line header.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import VHeader from '@/components/layout/VHeader.vue'

describe('VHeader title', () => {
  it('is the one-line title by default', () => {
    const wrapper = mount(VHeader, { props: { title: 'My groups' } })

    const title = wrapper.get('.v-header__title')
    expect(title.text()).toBe('My groups')
    expect(title.classes()).not.toContain('v-header__title--wrap')
  })

  it('wraps only when the screen opts in with wrapTitle', () => {
    const wrapper = mount(VHeader, { props: { title: 'New student group', wrapTitle: true } })

    expect(wrapper.get('.v-header__title').classes()).toContain('v-header__title--wrap')
  })

  it('draws no title element for an empty title, wrapTitle or not', () => {
    const wrapper = mount(VHeader, { props: { title: '', wrapTitle: true } })

    expect(wrapper.find('.v-header__title').exists()).toBe(false)
  })
})
