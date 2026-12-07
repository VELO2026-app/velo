// =============================================================================
// @velo/ui -- VPaginationDots story (FE-140 batch B; tz-ui-package.md §4 P2)
// =============================================================================
// The canonical screen-switch dots: 3-step and 5-step rows with different
// active positions, and the interactive row (FE-300). The rows are checked
// against the component's Figma frame.

import type { Meta, StoryObj } from '@storybook/vue3-vite'
import { ref } from 'vue'

import VPaginationDots from './VPaginationDots.vue'

const meta: Meta<typeof VPaginationDots> = {
  title: 'VPaginationDots',
  component: VPaginationDots,
}

export default meta

type Story = StoryObj<typeof meta>

export const ThreeSteps: Story = {
  render: () => ({
    components: { VPaginationDots },
    template: '<VPaginationDots :total="3" :active="1" />',
  }),
}

export const FiveSlidesFirstActive: Story = {
  render: () => ({
    components: { VPaginationDots },
    template: '<VPaginationDots :total="5" :active="0" />',
  }),
}

export const FiveSlidesLastActive: Story = {
  render: () => ({
    components: { VPaginationDots },
    template: '<VPaginationDots :total="5" :active="4" />',
  }),
}

/** One slider control over three of the five slides: tap a dot or use the arrow keys. */
export const Interactive: Story = {
  render: () => ({
    components: { VPaginationDots },
    setup: () => ({ step: ref(0) }),
    template:
      '<VPaginationDots :total="5" :active="step" :max="3" interactive label="Slides" @select="step = $event" />',
  }),
}
