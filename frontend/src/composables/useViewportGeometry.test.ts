// =============================================================================
// VELO Frontend -- useViewportGeometry.ts Unit Tests (PROMPT №657, rebuild)
// =============================================================================
//
// Pure-function tests (isKeyboardOpenFrom) -- no DOM/SDK dependency, ported
// from the retired utils/keyboardDetection.test.ts -- then the live
// composable driven through a real visualViewport model. The positioning
// formula itself lives in CSS (global.css, --velo-vv-offset).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { installRouteEvents } from '@/router/routeEvents'
import { platform } from '@/platform'
import {
  holdKeyboardLayout,
  isKeyboardOpenFrom,
  restBaselineDelta,
  useViewportGeometry,
  keyboardOpen,
  viewportOffsetTop,
  visibleHeight,
} from '@/composables/useViewportGeometry'

describe('isKeyboardOpenFrom', () => {
  it('detects the keyboard under the ANDROID SHRINK model, where the browser delta alone collapses to ~0', () => {
    const nativeDelta = 300
    const layoutHeight = 800
    const visualHeight = 795 // browser delta = 5, well under threshold
    const threshold = 150

    expect(isKeyboardOpenFrom(nativeDelta, layoutHeight, visualHeight, threshold)).toBe(true)
  })

  it('detects the keyboard under the OVERLAY model (no native signal), same as before this fix', () => {
    const nativeDelta = null
    const layoutHeight = 800
    const visualHeight = 500 // browser delta = 300, over threshold
    const threshold = 150

    expect(isKeyboardOpenFrom(nativeDelta, layoutHeight, visualHeight, threshold)).toBe(true)
  })

  it('reports closed at rest, with a native signal available (delta ~0)', () => {
    expect(isKeyboardOpenFrom(2, 800, 798, 150)).toBe(false)
  })

  it('reports closed at rest, with no native signal (browser delta ~0)', () => {
    expect(isKeyboardOpenFrom(null, 800, 798, 150)).toBe(false)
  })

  it('a native delta of exactly the threshold is NOT open (strictly greater, matches the existing >)', () => {
    expect(isKeyboardOpenFrom(150, 800, 798, 150)).toBe(false)
  })

  // FE-339: a scaled visual viewport shrinks its height by the scale factor, exactly as a
  // keyboard shrinks it by the keyboard's height. The two are told apart in screen px
  // (height x scale), not by dropping the decision while the page is scaled: a scaled page
  // with the keyboard open is a keyboard, and the composer must clear it.
  it('[FE-339] a scaled-IN viewport with NO keyboard (auto-scale on a small field, or a pinch) is not a keyboard', () => {
    // layout 800 at x1.25: the visible height is 640 css px, the whole 800 screen px.
    expect(isKeyboardOpenFrom(null, 800, 640, 150, 1.25)).toBe(false)
  })

  it('[FE-339] a scaled-OUT viewport with NO keyboard is not a keyboard either', () => {
    expect(isKeyboardOpenFrom(null, 800, 1000, 150, 0.8)).toBe(false)
  })

  it('[FE-339] a scaled-IN viewport WITH the keyboard open is a keyboard', () => {
    // 300 screen px covered at x1.25: the visible height is (800 - 300) / 1.25 = 400 css px.
    expect(isKeyboardOpenFrom(null, 800, 400, 150, 1.25)).toBe(true)
  })

  it('[FE-339] a scaled-IN viewport with a small cover (under the threshold) is not a keyboard', () => {
    expect(isKeyboardOpenFrom(null, 800, (800 - 100) / 1.25, 150, 1.25)).toBe(false)
  })

  it('the scale argument defaults to 1: a taller-than-threshold cover is open with and without it', () => {
    expect(isKeyboardOpenFrom(null, 800, 500, 150, 1.005)).toBe(true)
    expect(isKeyboardOpenFrom(null, 800, 500, 150)).toBe(true)
  })
})

describe('restBaselineDelta (PROMPT №663)', () => {
  it('no baseline yet (0) returns null regardless of current height', () => {
    expect(restBaselineDelta(0, 523.7)).toBeNull()
  })

  it("THE RED-THEN-GREEN CASE: the owner's own device numbers, where BOTH the old native and browser deltas collapsed to ~0", () => {
    // At rest: restHeight established at 828.235 (the frozen box's own value,
    // reported by the device before any keyboard opened). Keyboard up:
    // visualViewport.height 523.697. The OLD inputs (quoted in PROMPT №663):
    // nativeKeyboardDelta() = stableHeight(523.7) - height(523.7) = 0 (WRONG,
    // reads as closed); browser fallback = innerHeight(523) - vv.height(523.7)
    // ~= 0 (WRONG too, same reason -- both move together on this device).
    // restBaselineDelta uses a DIFFERENT reference -- the pre-keyboard rest
    // height -- and gets the right answer.
    const delta = restBaselineDelta(828.235, 523.697)
    expect(delta).toBeCloseTo(304.538, 2)
    expect(isKeyboardOpenFrom(delta, 523, 523.697, 150)).toBe(true)
  })

  it('a taller reading than the current baseline is NOT how the baseline itself updates (pure function -- updateRestHeight, not exported, owns that)', () => {
    // restBaselineDelta is a pure comparison; a "new taller reading raises the
    // baseline" is publish()'s job (updateRestHeight), not this function's --
    // pinning that this one only ever computes restHeight - currentHeight.
    expect(restBaselineDelta(500, 600)).toBe(-100)
  })

  it('at rest (current close to the baseline) is NOT open', () => {
    const delta = restBaselineDelta(828.235, 828.235)
    expect(isKeyboardOpenFrom(delta, 828, 828.235, 150)).toBe(false)
  })
})

// -- Integration: useViewportGeometry() live, driven through real
// visualViewport resize events -- same mounting idiom as the retired
// useKeyboardOpen.test.ts (bare createApp, tma.js seam module-mocked).
const viewportMock = vi.hoisted(() => ({
  isMounted: vi.fn(() => false),
  isStable: vi.fn(() => true),
  stableHeight: vi.fn(() => 0),
  height: vi.fn(() => 0),
}))
vi.mock('@/platform/tma-viewport', () => ({
  getTmaViewport: () => viewportMock,
}))
// FE-346: the real Telegram adapter behind the seam, so the colour assertions below read the
// very string WebApp.setBackgroundColor receives. Without window.Telegram its calls no-op.
vi.mock('@/platform', async () => ({
  platform: (await vi.importActual<typeof import('@/platform/telegram')>('@/platform/telegram'))
    .telegramPlatform,
}))

let app: App | null = null
let host: HTMLElement | null = null
let vvListeners: Record<string, () => void> = {}
let mockVv: { height: number; offsetTop: number; scale?: number | undefined } | null = null

// Mutates the SAME visualViewport object in place (real browsers never swap
// the object out from under an existing listener registration -- only its
// properties change). Creating a fresh object per call would silently break
// the composable's closured reference and test the harness, not the module.
function setBrowserViewport(
  innerHeight: number,
  height: number,
  offsetTop = 0,
  scale?: number,
): void {
  Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true })
  if (mockVv) {
    mockVv.height = height
    mockVv.offsetTop = offsetTop
    mockVv.scale = scale
    return
  }
  const created: { height: number; offsetTop: number; scale?: number | undefined } = {
    height,
    offsetTop,
    scale,
  }
  mockVv = created
  Object.defineProperty(window, 'visualViewport', {
    value: {
      get height() {
        return created.height
      },
      get offsetTop() {
        return created.offsetTop
      },
      get scale() {
        return created.scale
      },
      addEventListener: (evt: string, fn: () => void) => {
        vvListeners[evt] = fn
      },
      removeEventListener: () => {},
    },
    configurable: true,
  })
}

function mount(): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  const Host = defineComponent({
    setup() {
      useViewportGeometry()
      return () => h('div')
    },
  })
  app = createApp(Host).use(createTestI18n())
  app.mount(host)
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
  // setShift() schedules via requestAnimationFrame -- happy-dom runs rAF
  // callbacks on a macrotask, so give it one. Under fake timers a real
  // macrotask never comes: advance the clock by one frame instead.
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(16)
  else await new Promise((r) => setTimeout(r, 0))
}

describe('useViewportGeometry() integration', () => {
  beforeEach(() => {
    vvListeners = {}
    mockVv = null
    viewportMock.isMounted.mockReset().mockReturnValue(false)
    viewportMock.isStable.mockReset().mockReturnValue(true)
    viewportMock.stableHeight.mockReset().mockReturnValue(0)
    viewportMock.height.mockReset().mockReturnValue(0)
  })

  afterEach(() => {
    vi.useRealTimers()
    app?.unmount()
    host?.remove()
    app = null
    host = null
  })

  it('publishes visibleHeight / viewportOffsetTop / keyboardOpen on mount, from the browser fallback', async () => {
    setBrowserViewport(800, 500, 0)
    mount()
    await flush()

    expect(visibleHeight.value).toBe(500)
    expect(viewportOffsetTop.value).toBe(0)
    expect(keyboardOpen.value).toBe(true) // browser delta 300 > threshold 150
  })

  // FE-411: in a build with the computer workplace a mouse-driven browser has no
  // on-screen keyboard, so a lower window is a resize. Everything else keeps the
  // detection: a build without the workplace, touch, Telegram.
  it.each([
    { built: true, name: 'standalone', mouse: true, open: false },
    { built: false, name: 'standalone', mouse: true, open: true },
    { built: true, name: 'standalone', mouse: false, open: true },
    { built: true, name: 'telegram', mouse: true, open: true },
  ])(
    '[FE-411] a lower window (built=$built, $name, mouse=$mouse): keyboard open = $open',
    async (row) => {
      vi.stubGlobal('__MASTER_WEB__', row.built)
      const matchMedia = window.matchMedia
      window.matchMedia = (query: string) =>
        ({ matches: row.mouse && query.includes('pointer: fine') }) as MediaQueryList
      Object.defineProperty(platform, 'name', { value: row.name, configurable: true })
      try {
        setBrowserViewport(800, 800)
        mount()
        await flush()

        setBrowserViewport(500, 500)
        vvListeners.resize?.()
        await flush()

        expect(keyboardOpen.value).toBe(row.open)
      } finally {
        window.matchMedia = matchMedia
        Object.defineProperty(platform, 'name', { value: 'telegram', configurable: true })
        vi.unstubAllGlobals()
      }
    },
  )

  it('picks up a pan (offsetTop > 0) on a live visualViewport resize event', async () => {
    setBrowserViewport(800, 400, 0)
    mount()
    await flush()
    expect(viewportOffsetTop.value).toBe(0)

    setBrowserViewport(800, 400, 120)
    vvListeners.resize?.()
    await flush()

    expect(viewportOffsetTop.value).toBe(120)
  })

  it('[VV-PAN] publishes --velo-vv-offset/--velo-vv-scale that the global.css compensation consumes', async () => {
    setBrowserViewport(800, 400, 96)
    mount()
    await flush()

    const root = document.documentElement
    expect(root.style.getPropertyValue('--velo-vv-offset')).toBe('96px')
    // The mock vv exposes no scale -- the defensive read falls back to 1.
    expect(root.style.getPropertyValue('--velo-vv-scale')).toBe('1')
  })

  it('[VV-PAN] a stale/phantom pan is clamped to the keyboard height while open', async () => {
    setBrowserViewport(800, 800, 0)
    mount()
    await flush()

    // Keyboard opens with a small REAL pan -- passes through untouched.
    setBrowserViewport(800, 500, 60)
    vvListeners.resize?.()
    await flush()
    expect(viewportOffsetTop.value).toBe(60)

    // A phantom 999 (a pan surviving a previous keyboard session) cannot
    // exceed the physically-covered height: rest 800 - visible 500 = 300.
    setBrowserViewport(800, 500, 999)
    vvListeners.resize?.()
    await flush()

    expect(viewportOffsetTop.value).toBe(300)
    expect(document.documentElement.style.getPropertyValue('--velo-vv-offset')).toBe('300px')
  })

  // FE-339 (the owner's iPhone, Telegram, Goodo: the page scaled to ~1.14, the keyboard open, the
  // composer under the keyboard). The geometry used to drop the keyboard decision while the scale
  // was off 1, so `html.is-keyboard-open` never came, the app column kept its full height and
  // the root pan undo parked the composer behind the keyboard. The heights below are what a
  // scaled visualViewport reports: css px, so screen px / scale.
  describe('a scaled page [FE-339]', () => {
    it('a pinch or auto-scale alone is not a keyboard', async () => {
      setBrowserViewport(800, 800, 0, 1)
      mount()
      await flush()
      expect(keyboardOpen.value).toBe(false)

      setBrowserViewport(800, 800 / 1.25, 0, 1.25)
      vvListeners.resize?.()
      await flush()

      expect(keyboardOpen.value).toBe(false)
      expect(document.documentElement.classList.contains('is-keyboard-open')).toBe(false)
    })

    it('the keyboard opening on a scaled page is a keyboard: the app column takes the visible height', async () => {
      setBrowserViewport(800, 800, 0, 1)
      mount()
      await flush()
      setBrowserViewport(800, 800 / 1.25, 0, 1.25)
      vvListeners.resize?.()
      await flush()

      // A 300 screen-px keyboard on the x1.25 page.
      setBrowserViewport(800, (800 - 300) / 1.25, 0, 1.25)
      vvListeners.resize?.()
      await flush()

      expect(keyboardOpen.value).toBe(true)
      const root = document.documentElement
      expect(root.classList.contains('is-keyboard-open')).toBe(true)
      expect(root.style.getPropertyValue('--velo-vvh')).toBe('400px')
      expect(root.style.getPropertyValue('--velo-vv-scale')).toBe('1.25')
    })

    it('the keyboard opening on a page that LOADED scaled is a keyboard too', async () => {
      // No rest reading at scale 1 ever: the first reading is already scaled and already covered.
      setBrowserViewport(800, (800 - 300) / 1.25, 0, 1.25)
      mount()
      await flush()

      expect(keyboardOpen.value).toBe(true)
    })

    it('the pan is clamped to the covered height in css px of the scaled page', async () => {
      setBrowserViewport(800, 800 / 1.25, 0, 1.25)
      mount()
      await flush()
      setBrowserViewport(800, (800 - 300) / 1.25, 0, 1.25)
      vvListeners.resize?.()
      await flush()

      // A phantom pan beyond what the keyboard covers: 800 / 1.25 - 400 = 240 css px.
      setBrowserViewport(800, (800 - 300) / 1.25, 999, 1.25)
      vvListeners.resize?.()
      await flush()

      expect(viewportOffsetTop.value).toBe(240)
    })

    // The keyboard stays where it is while the page scales OUT (a pinch back from the cropped
    // pill): the visible height grows in css px, the screen px do not. That is no close.
    it('a pinch back out with the keyboard open does not close the keyboard', async () => {
      setBrowserViewport(800, 800, 0, 1)
      mount()
      await flush()
      setBrowserViewport(800, 500, 0, 1)
      vvListeners.resize?.()
      await flush()
      expect(keyboardOpen.value).toBe(true)

      // Scale to 1.5 and back to 1.2, the 300 screen-px keyboard untouched throughout.
      setBrowserViewport(800, 500 / 1.5, 0, 1.5)
      vvListeners.resize?.()
      await flush()
      setBrowserViewport(800, 500 / 1.2, 0, 1.2)
      vvListeners.resize?.()
      await flush()

      expect(keyboardOpen.value).toBe(true)
      const root = document.documentElement
      expect(root.classList.contains('is-keyboard-closing')).toBe(false)
      expect(root.classList.contains('is-keyboard-open')).toBe(true)
    })

    it('scaling out below 1 with the keyboard open does not close the keyboard', async () => {
      setBrowserViewport(800, 800, 0, 1)
      mount()
      await flush()
      setBrowserViewport(800, 500, 0, 1)
      vvListeners.resize?.()
      await flush()
      expect(keyboardOpen.value).toBe(true)

      // Scale 0.8: the same 500 screen px are 625 css px, which is MORE than the 500 css px before.
      setBrowserViewport(800, 500 / 0.8, 0, 0.8)
      vvListeners.resize?.()
      await flush()

      expect(keyboardOpen.value).toBe(true)
      expect(document.documentElement.classList.contains('is-keyboard-closing')).toBe(false)
    })

    it('a scaling that changes height x scale by float noise only is not a rise', async () => {
      // 395.12307519680525 / 1.531535079587652 * 1.531535079587652 === 395.12307519680525 but
      // 395.12307519680525 / 1.1610080644910874 * 1.1610080644910874 is 5.7e-14 px more.
      const screen = 395.12307519680525
      setBrowserViewport(800, 800, 0, 1)
      mount()
      await flush()
      setBrowserViewport(800, screen, 0, 1)
      vvListeners.resize?.()
      await flush()
      setBrowserViewport(800, screen / 1.531535079587652, 0, 1.531535079587652)
      vvListeners.resize?.()
      await flush()
      expect(keyboardOpen.value).toBe(true)

      setBrowserViewport(800, screen / 1.1610080644910874, 0, 1.1610080644910874)
      vvListeners.resize?.()
      await flush()

      expect(keyboardOpen.value).toBe(true)
      expect(document.documentElement.classList.contains('is-keyboard-closing')).toBe(false)
    })

    it('the keyboard closing on a scaled page (the SCREEN height rises) still closes it', async () => {
      setBrowserViewport(800, 800, 0, 1)
      mount()
      await flush()
      setBrowserViewport(800, (800 - 300) / 1.25, 0, 1.25)
      vvListeners.resize?.()
      await flush()
      expect(keyboardOpen.value).toBe(true)

      // The keyboard folds by 200 screen px: 500 -> 700 on screen, 400 -> 560 css px.
      setBrowserViewport(800, (800 - 100) / 1.25, 0, 1.25)
      vvListeners.resize?.()
      await flush()

      expect(keyboardOpen.value).toBe(false)
      expect(document.documentElement.classList.contains('is-keyboard-closing')).toBe(true)
    })
  })

  // The symptom itself (the payment dialog jumping under the finger) is proved in a real
  // browser, e2e/velpay-window-keyboard.spec.ts; here is each rule of the hold on its own.
  describe('while the keyboard layout is held [FE-465]', () => {
    const root = document.documentElement
    const scrollTo = vi.fn()
    let release: (() => void) | null = null

    function hold(): void {
      release = holdKeyboardLayout()
    }
    async function keyboardAt(visibleHeightPx: number, offsetTop = 0): Promise<void> {
      setBrowserViewport(800, visibleHeightPx, offsetTop)
      vvListeners.resize?.()
      await flush()
    }
    function panRoot(scrollY: number): void {
      Object.defineProperty(window, 'scrollY', { value: scrollY, configurable: true })
    }

    beforeEach(async () => {
      vi.useFakeTimers()
      panRoot(0)
      scrollTo.mockReset()
      window.scrollTo = scrollTo
      setBrowserViewport(800, 800)
      mount()
      await flush()
    })

    afterEach(() => {
      release?.()
      release = null
      panRoot(0)
      root.classList.remove('is-keyboard-closing')
    })

    it('a keyboard opens without a cap or a pan compensation, and is still reported open', async () => {
      hold()
      await keyboardAt(460, 120)

      expect(keyboardOpen.value).toBe(true)
      expect(root.classList.contains('is-keyboard-open')).toBe(false)
      expect(root.style.getPropertyValue('--velo-vvh')).toBe('')
      expect(root.style.getPropertyValue('--velo-vv-offset')).toBe('')
    })

    it('a shorter keyboard is not a close, and a real close is still noticed', async () => {
      hold()
      await keyboardAt(460)

      await keyboardAt(500)
      expect(keyboardOpen.value).toBe(true)
      expect(root.classList.contains('is-keyboard-closing')).toBe(false)

      await keyboardAt(800)
      expect(keyboardOpen.value).toBe(false)
      expect(root.classList.contains('is-keyboard-closing')).toBe(false)
    })

    it('a blur does not start a close', async () => {
      hold()
      await keyboardAt(460)

      window.dispatchEvent(new FocusEvent('focusout'))

      expect(root.classList.contains('is-keyboard-closing')).toBe(false)
    })

    it('the pan the browser makes to show a field is not undone', () => {
      hold()

      panRoot(154)
      window.dispatchEvent(new Event('scroll'))

      expect(scrollTo).not.toHaveBeenCalled()
    })

    it('a keyboard already up when the hold starts loses its cap and its pan', async () => {
      await keyboardAt(460, 120)
      expect(root.classList.contains('is-keyboard-open')).toBe(true)
      expect(root.style.getPropertyValue('--velo-vv-offset')).toBe('120px')
      panRoot(154)

      hold()

      expect(root.classList.contains('is-keyboard-open')).toBe(false)
      expect(root.style.getPropertyValue('--velo-vvh')).toBe('')
      expect(root.style.getPropertyValue('--velo-vv-offset')).toBe('')
      expect(scrollTo).toHaveBeenCalledWith(0, 0)
    })

    it('a close already running when the hold starts is called off', async () => {
      await keyboardAt(460)
      window.dispatchEvent(new FocusEvent('focusout'))
      expect(root.classList.contains('is-keyboard-closing')).toBe(true)

      hold()

      expect(root.classList.contains('is-keyboard-closing')).toBe(false)
    })

    it('a release with the keyboard up closes it the usual way', async () => {
      hold()
      await keyboardAt(460)

      release?.()

      expect(root.classList.contains('is-keyboard-closing')).toBe(true)
    })

    it('a release with the keyboard down undoes a left pan, and the next keyboard gets its cap', async () => {
      hold()
      panRoot(154)

      release?.()

      expect(scrollTo).toHaveBeenCalledWith(0, 0)
      expect(root.classList.contains('is-keyboard-closing')).toBe(false)
      panRoot(0)
      await keyboardAt(460)
      expect(root.classList.contains('is-keyboard-open')).toBe(true)
    })

    it('one owner releasing twice does not release another owner', async () => {
      const first = holdKeyboardLayout()
      hold()

      first()
      first()
      await keyboardAt(460)

      expect(root.classList.contains('is-keyboard-open')).toBe(false)
    })
  })

  // [FE-44] The owner's device screenshot: keyboard closed, yet the diary
  // stayed capped at the keyboard-open height -- the closing keyboard's LAST
  // visualViewport resize never fired, so publish() never ran again and both
  // `html.is-keyboard-open` and `--velo-vvh` kept their keyboard-open values.
  // The fix: focusout (which cannot be missed -- no keyboard without a
  // focused field) resets the state SYNCHRONOUSLY when focus leaves every
  // editable, with a delayed recheck as the backstop.
  it('[FE-44] focusout heals a stale keyboard-open state even when NO resize event fires', async () => {
    // The settle timer (700ms) is run out on the fake clock below.
    vi.useFakeTimers()
    const root = document.documentElement
    // At rest: baseline seeds, keyboard closed.
    setBrowserViewport(828, 828, 0)
    mount()
    await flush()
    expect(keyboardOpen.value).toBe(false)
    expect(root.classList.contains('is-keyboard-open')).toBe(false)

    // Keyboard opens (resize fires): class on, --velo-vvh capped.
    setBrowserViewport(828, 500, 0)
    vvListeners.resize?.()
    await flush()
    expect(keyboardOpen.value).toBe(true)
    expect(root.classList.contains('is-keyboard-open')).toBe(true)
    expect(root.style.getPropertyValue('--velo-vvh')).toBe('500px')

    // The MISSED close: the viewport object heals to full height, but NO
    // resize event fires. The stale state must still be in place here --
    // that is the bug's premise.
    setBrowserViewport(828, 828, 0)
    expect(root.classList.contains('is-keyboard-open')).toBe(true)

    // focusout (to nothing) -> healed IMMEDIATELY, not after a delay: the
    // keyboard vacates its area over ~250ms and the app must already be at
    // full height when that space becomes visible.
    window.dispatchEvent(new FocusEvent('focusout'))
    expect(root.classList.contains('is-keyboard-open')).toBe(false)
    expect(root.style.getPropertyValue('--velo-vvh')).toBe('')
    expect(keyboardOpen.value).toBe(false)

    // ...AND the root pan is zeroed (rAF-deferred): the close pan surviving
    // keyboard-dismiss was FE-7's own device measurement (scrollY 154), and
    // it paints the white band no keyboard-state reset can reach.
    const scrollTo = vi.fn()
    Object.defineProperty(window, 'scrollY', { value: 154, configurable: true })
    window.scrollTo = scrollTo
    window.dispatchEvent(new FocusEvent('focusout'))
    await vi.advanceTimersByTimeAsync(16) // one animation frame
    expect(scrollTo).toHaveBeenCalledWith(0, 0)

    // The settle timer (700ms) must not resurrect the open state either --
    // its re-check publishes at-rest truth.
    await vi.advanceTimersByTimeAsync(800)
    await flush()
    expect(keyboardOpen.value).toBe(false)
    expect(root.classList.contains('is-keyboard-open')).toBe(false)
    expect(root.classList.contains('is-keyboard-closing')).toBe(false)
  })

  // [FE-44] The guard: a field-to-field focus move keeps the keyboard up --
  // focusout must NOT reset anything there.
  it('[FE-44] focusout to ANOTHER editable (keyboard stays) does not reset the open state', async () => {
    const root = document.documentElement
    setBrowserViewport(828, 500, 0)
    mount()
    await flush()
    expect(root.classList.contains('is-keyboard-open')).toBe(true)

    const fieldA = document.createElement('input')
    const fieldB = document.createElement('input')
    document.body.append(fieldA, fieldB)
    fieldA.focus()
    window.dispatchEvent(new FocusEvent('focusout', { relatedTarget: fieldB }))
    expect(root.classList.contains('is-keyboard-open')).toBe(true)
    expect(root.style.getPropertyValue('--velo-vvh')).toBe('500px')
    fieldA.remove()
    fieldB.remove()
  })

  // [FE-44] The owner's report of the janky keyboard close ("a white
  // background first, then a stretch"):
  // intermediate close-resizes arrive LAGGING the visual reveal, and every
  // one of them used to re-assert the cap at a stale smaller height. The
  // first RISING frame must drop the cap and hold at-rest for the whole
  // animation -- the iOS keyboard is an overlay, a full-height app is simply
  // revealed, never white.
  it('[FE-44] intermediate close-resizes (rising heights) never re-cap the app', async () => {
    // The close window is run out on the fake clock below.
    vi.useFakeTimers()
    const root = document.documentElement
    setBrowserViewport(828, 500, 0)
    mount()
    await flush()
    expect(root.classList.contains('is-keyboard-open')).toBe(true)

    // Close animation frame 1: rising, still far from rest (the OLD behavior
    // read delta 828-650=178 > 150 as "still open" and re-capped).
    setBrowserViewport(828, 650, 0)
    vvListeners.resize?.()
    await flush()
    expect(root.classList.contains('is-keyboard-open')).toBe(false)
    expect(root.style.getPropertyValue('--velo-vvh')).toBe('')

    // Suppressed frames AND the final one stay at rest -- no late stretch.
    setBrowserViewport(828, 780, 0)
    vvListeners.resize?.()
    await flush()
    expect(root.classList.contains('is-keyboard-open')).toBe(false)

    setBrowserViewport(828, 828, 0)
    vvListeners.resize?.()
    await vi.advanceTimersByTimeAsync(400) // the close window expires
    await flush()
    expect(root.classList.contains('is-keyboard-open')).toBe(false)
  })

  // [FE-44] focusin on an editable cancels the close suppression -- a quick
  // reopen must re-assert the cap from its first falling resize, not after
  // the window times out.
  it('[FE-44] a reopen during the close window re-asserts the cap immediately', async () => {
    const root = document.documentElement
    setBrowserViewport(828, 500, 0)
    mount()
    await flush()
    expect(root.classList.contains('is-keyboard-open')).toBe(true)

    window.dispatchEvent(new FocusEvent('focusout')) // close starts, suppressed
    expect(root.classList.contains('is-keyboard-open')).toBe(false)

    // The user focuses a field again before the window ends: focusin bubbles
    // from the element (window-level listener, target = the field).
    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))

    setBrowserViewport(828, 500, 0)
    vvListeners.resize?.()
    await flush()
    expect(root.classList.contains('is-keyboard-open')).toBe(true)
    expect(root.style.getPropertyValue('--velo-vvh')).toBe('500px')
    field.remove()
  })
  it('a finished navigation blurs the focused field and closes the keyboard state', async () => {
    const Blank = defineComponent({ render: () => h('div') })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/a', component: Blank },
        { path: '/b', component: Blank },
      ],
    })
    installRouteEvents(router)
    await router.push('/a')

    setBrowserViewport(828, 500, 0)
    mount()
    await flush()
    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    expect(document.activeElement).toBe(field)
    expect(keyboardOpen.value).toBe(true)

    await router.push('/b')

    expect(document.activeElement).not.toBe(field)
    expect(keyboardOpen.value).toBe(false)
    expect(document.documentElement.classList.contains('is-keyboard-open')).toBe(false)
    field.remove()
  })

  // [FE-307] Only a soft-keyboard focus is released on navigation. A button or a
  // link keeps its focus (a keyboard user's next Enter must not go to <body>);
  // the keyboard state is still reset for every navigation.
  describe('a finished navigation and the focused element [FE-307]', () => {
    function makeElement(kind: string): HTMLElement {
      if (kind === 'contenteditable') {
        const el = document.createElement('div')
        el.setAttribute('contenteditable', 'true')
        el.tabIndex = 0
        return el
      }
      const el = document.createElement(kind)
      if (kind === 'a') el.setAttribute('href', '/somewhere')
      return el
    }

    async function navigateWithFocus(kind: string): Promise<HTMLElement> {
      const Blank = defineComponent({ render: () => h('div') })
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/a', component: Blank },
          { path: '/b', component: Blank },
        ],
      })
      installRouteEvents(router)
      await router.push('/a')

      setBrowserViewport(828, 500, 0)
      mount()
      await flush()
      const el = makeElement(kind)
      document.body.append(el)
      el.focus()
      expect(document.activeElement).toBe(el)

      await router.push('/b')
      return el
    }

    it.each(['button', 'a'])('a focused %s keeps its focus', async (kind) => {
      const el = await navigateWithFocus(kind)

      expect(document.activeElement).toBe(el)
      // The keyboard state is reset all the same: the focus is not the keyboard.
      expect(keyboardOpen.value).toBe(false)
      expect(document.documentElement.classList.contains('is-keyboard-open')).toBe(false)
      el.remove()
    })

    it.each(['input', 'textarea', 'contenteditable'])(
      'a focused %s loses its focus',
      async (kind) => {
        const el = await navigateWithFocus(kind)

        expect(document.activeElement).not.toBe(el)
        el.remove()
      },
    )
  })
})

// -- FE-346: Telegram's own surface shows behind the keyboard's rounded corners. The two
// tokens carry Goodo's values here; what is asserted is the string the SDK gets.
describe('[FE-346] the colour under the keyboard', () => {
  const REST = '#8ee2c6'
  const UNDER_KEYBOARD = '#bfcfe7'
  const setBackgroundColor = vi.fn()

  async function keyboardAt(visibleHeightPx: number): Promise<void> {
    setBrowserViewport(800, visibleHeightPx)
    vvListeners.resize?.()
    await flush()
  }
  const sent = (): unknown[] => setBackgroundColor.mock.calls.map(([color]) => color)

  beforeEach(async () => {
    vi.useFakeTimers()
    vvListeners = {}
    mockVv = null
    viewportMock.isMounted.mockReset().mockReturnValue(false)
    // An earlier test leaves the root "panned" (FE-7): the close pin loop would then
    // re-publish the viewport and hide which timer ends the keyboard state.
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    setBackgroundColor.mockReset()
    vi.stubGlobal('Telegram', { WebApp: { setBackgroundColor } })
    document.documentElement.style.setProperty('--velo-tg-bg', REST)
    document.documentElement.style.setProperty('--velo-tg-bg-keyboard', UNDER_KEYBOARD)
    setBrowserViewport(800, 800)
    mount()
    await flush()
  })

  afterEach(() => {
    app?.unmount()
    host?.remove()
    app = null
    host = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.documentElement.style.removeProperty('--velo-tg-bg')
    document.documentElement.style.removeProperty('--velo-tg-bg-keyboard')
  })

  it('open sends the keyboard colour; the rest colour returns only after the keyboard has folded', async () => {
    expect(sent()).toEqual([])

    await keyboardAt(450)
    expect(sent()).toEqual([UNDER_KEYBOARD])

    // Reported shut at the start of the fold: the keyboard is still on screen.
    await keyboardAt(800)
    await vi.advanceTimersByTimeAsync(300)
    expect(sent()).toEqual([UNDER_KEYBOARD])

    await vi.advanceTimersByTimeAsync(600)
    expect(sent()).toEqual([UNDER_KEYBOARD, REST])
  })

  it('a keyboard that only changes its height never gets the rest colour', async () => {
    await keyboardAt(400)
    // A shorter keyboard (emoji to letters): the height rises, which reads as a close at first.
    await keyboardAt(450)
    await vi.advanceTimersByTimeAsync(2000)

    expect(keyboardOpen.value).toBe(true)
    expect(sent()).not.toContain(REST)
    expect(sent().at(-1)).toBe(UNDER_KEYBOARD)
  })

  it('unmount puts the rest colour back at once and leaves no pending restore', async () => {
    await keyboardAt(450)
    await keyboardAt(800)

    app?.unmount()
    app = null
    expect(sent()).toEqual([UNDER_KEYBOARD, REST])

    await vi.advanceTimersByTimeAsync(2000)
    expect(sent()).toEqual([UNDER_KEYBOARD, REST])
  })
})
