// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DelayedViewportLoading } from './delayedViewportLoading'

const renderedEventName = 'CORNERSTONE_IMAGE_RENDERED'

describe('DelayedViewportLoading', () => {
  let element: HTMLElement
  let displayedImageId: string | undefined
  let onVisibilityChange: ReturnType<typeof vi.fn>
  let loading: DelayedViewportLoading

  const dispatchRendered = (
    imageId: string,
    detailOverrides: Partial<{ viewportId: string; renderingEngineId: string }> = {},
  ) => {
    displayedImageId = imageId
    element.dispatchEvent(new CustomEvent(renderedEventName, {
      detail: {
        element,
        viewportId: 'viewport-0',
        renderingEngineId: 'engine-1',
        ...detailOverrides,
      },
    }))
  }

  const begin = () => loading.begin({
    viewportIndex: 0,
    viewportId: 'viewport-0',
    renderingEngineId: 'engine-1',
    element,
    renderedEventName,
    getDisplayedImageId: () => displayedImageId,
  })

  beforeEach(() => {
    vi.useFakeTimers()
    element = document.createElement('div')
    displayedImageId = 'previous-image'
    onVisibilityChange = vi.fn()
    loading = new DelayedViewportLoading(onVisibilityChange)
  })

  afterEach(() => {
    loading.cancelAll()
    vi.useRealTimers()
  })

  it('does not show the overlay when the selected image renders within 150ms', () => {
    const generation = begin()
    loading.setExpectedImageId(0, generation, 'fast-image')

    vi.advanceTimersByTime(149)
    dispatchRendered('fast-image')
    vi.advanceTimersByTime(1)

    expect(onVisibilityChange).toHaveBeenLastCalledWith(0, false)
    expect(onVisibilityChange).not.toHaveBeenCalledWith(0, true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows the overlay after 150ms and hides it when the selected image renders', () => {
    const generation = begin()
    loading.setExpectedImageId(0, generation, 'slow-image')

    vi.advanceTimersByTime(149)
    expect(onVisibilityChange).not.toHaveBeenCalledWith(0, true)
    vi.advanceTimersByTime(1)
    expect(onVisibilityChange).toHaveBeenLastCalledWith(0, true)

    dispatchRendered('slow-image')

    expect(onVisibilityChange).toHaveBeenLastCalledWith(0, false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not hide for a different viewport, rendering engine, or image', () => {
    const generation = begin()
    loading.setExpectedImageId(0, generation, 'selected-image')
    vi.advanceTimersByTime(150)

    dispatchRendered('selected-image', { viewportId: 'other-viewport' })
    dispatchRendered('selected-image', { renderingEngineId: 'other-engine' })
    dispatchRendered('previous-image')
    expect(onVisibilityChange).toHaveBeenLastCalledWith(0, true)

    dispatchRendered('selected-image')

    expect(onVisibilityChange).toHaveBeenLastCalledWith(0, false)
  })

  it('ignores a previous image render and timer after a rapid subsequent navigation', () => {
    const previousGeneration = begin()
    loading.setExpectedImageId(0, previousGeneration, 'previous-target')
    vi.advanceTimersByTime(100)

    const currentGeneration = begin()
    loading.setExpectedImageId(0, currentGeneration, 'current-target')
    dispatchRendered('previous-target')
    vi.advanceTimersByTime(149)

    expect(onVisibilityChange).not.toHaveBeenCalledWith(0, true)
    vi.advanceTimersByTime(1)
    expect(onVisibilityChange).toHaveBeenLastCalledWith(0, true)

    dispatchRendered('current-target')

    expect(onVisibilityChange).toHaveBeenLastCalledWith(0, false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears the timer and overlay when a navigation is cancelled', () => {
    begin()
    vi.advanceTimersByTime(150)

    loading.cancel(0)
    vi.advanceTimersByTime(1)

    expect(onVisibilityChange).toHaveBeenLastCalledWith(0, false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
