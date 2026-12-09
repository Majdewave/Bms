export function attachWorkspaceImageWheelScroll(element: HTMLElement): () => void {
  const handleWheel = (event: WheelEvent) => {
    if (event.deltaY === 0 || element.scrollHeight <= element.clientHeight) return

    const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? event.deltaY * 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? event.deltaY * element.clientHeight
        : event.deltaY
    event.preventDefault()
    element.scrollTop += delta
  }

  element.addEventListener('wheel', handleWheel, { passive: false })
  return () => element.removeEventListener('wheel', handleWheel)
}
