// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { attachWorkspaceImageWheelScroll } from './workspaceImageWheelScroll'

describe('attachWorkspaceImageWheelScroll', () => {
  it('scrolls the image list in either direction without a passive listener', () => {
    const list = document.createElement('div')
    Object.defineProperties(list, {
      scrollHeight: { configurable: true, value: 500 },
      clientHeight: { configurable: true, value: 100 },
    })
    document.body.append(list)
    const detach = attachWorkspaceImageWheelScroll(list)

    const down = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 })
    list.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    expect(list.scrollTop).toBe(40)

    const up = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -15 })
    list.dispatchEvent(up)
    expect(up.defaultPrevented).toBe(true)
    expect(list.scrollTop).toBe(25)

    detach()
    const afterDetach = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 20 })
    list.dispatchEvent(afterDetach)
    expect(list.scrollTop).toBe(25)
    list.remove()
  })
})
