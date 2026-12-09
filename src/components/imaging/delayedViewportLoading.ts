type ImageRenderedDetail = {
  element?: HTMLElement
  viewportId?: string
  renderingEngineId?: string
}

type DelayedViewportLoadingOptions = {
  viewportIndex: number
  viewportId: string
  renderingEngineId: string
  element: HTMLElement
  renderedEventName: string
  getDisplayedImageId: () => string | undefined
}

type PendingViewportLoading = DelayedViewportLoadingOptions & {
  generation: number
  expectedImageId?: string
  timer: number
  onImageRendered: (event: Event) => void
}

export class DelayedViewportLoading {
  private readonly pending = new Map<number, PendingViewportLoading>()
  private generation = 0

  constructor(
    private readonly onVisibilityChange: (viewportIndex: number, visible: boolean) => void,
    private readonly delayMs = 150,
  ) {}

  begin(options: DelayedViewportLoadingOptions): number {
    this.cancel(options.viewportIndex)

    const pending: PendingViewportLoading = {
      ...options,
      generation: ++this.generation,
      expectedImageId: undefined,
      timer: 0,
      onImageRendered: () => {},
    }

    pending.onImageRendered = (event) => {
      const detail = (event as CustomEvent<ImageRenderedDetail>).detail
      if (
        this.pending.get(options.viewportIndex) !== pending ||
        !pending.expectedImageId ||
        detail?.element !== options.element ||
        detail.viewportId !== options.viewportId ||
        detail.renderingEngineId !== options.renderingEngineId ||
        options.getDisplayedImageId() !== pending.expectedImageId
      ) return

      this.cancel(options.viewportIndex, pending.generation)
    }

    this.pending.set(options.viewportIndex, pending)
    pending.timer = window.setTimeout(() => {
      if (this.pending.get(options.viewportIndex) === pending) {
        this.onVisibilityChange(options.viewportIndex, true)
      }
    }, this.delayMs)
    options.element.addEventListener(options.renderedEventName, pending.onImageRendered)
    this.onVisibilityChange(options.viewportIndex, false)
    return pending.generation
  }

  setExpectedImageId(viewportIndex: number, generation: number, imageId: string): void {
    const pending = this.pending.get(viewportIndex)
    if (pending?.generation === generation) pending.expectedImageId = imageId
  }

  cancel(viewportIndex: number, generation?: number): void {
    const pending = this.pending.get(viewportIndex)
    if (!pending || (generation !== undefined && pending.generation !== generation)) return

    window.clearTimeout(pending.timer)
    pending.element.removeEventListener(pending.renderedEventName, pending.onImageRendered)
    this.pending.delete(viewportIndex)
    this.onVisibilityChange(viewportIndex, false)
  }

  cancelAll(): void {
    for (const viewportIndex of this.pending.keys()) this.cancel(viewportIndex)
  }
}
