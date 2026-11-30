export class AnnotationLoadCancelledError extends Error {
  constructor() {
    super('Annotation load was superseded')
    this.name = 'AbortError'
  }
}

export const isAnnotationLoadCancellation = (error: unknown): boolean =>
  error instanceof AnnotationLoadCancelledError
  || (typeof error === 'object'
    && error !== null
    && 'name' in error
    && (error as { name?: unknown }).name === 'AbortError')

export const shouldReportAnnotationLoadFailure = (
  error: unknown,
  isCurrent: () => boolean,
): boolean => isCurrent() && !isAnnotationLoadCancellation(error)

export const applyAnnotationsIfCurrent = <T>(
  value: T,
  isCurrent: () => boolean,
  apply: (value: T) => void,
): boolean => {
  if (!isCurrent()) return false
  apply(value)
  return true
}

interface RequestConsumer {
  cancel: () => void
}

interface InFlightRequest<T> {
  key: string
  controller: AbortController
  consumers: Set<RequestConsumer>
  promise: Promise<T[]>
  settled: boolean
}

interface ViewportLoad<T> {
  key: string
  controller: AbortController
  promise: Promise<T[] | null>
}

export interface VisibleAnnotationRequest<T> {
  instanceId: string
  frameNumber: number
  cinePlaying: boolean
  isCurrent: () => boolean
  load: (signal: AbortSignal) => Promise<T[]>
}

export class AnnotationLoadManager<T> {
  private readonly payloads = new Map<string, T[]>()
  private readonly inFlight = new Map<string, InFlightRequest<T>>()
  private readonly viewportLoads = new Map<number, ViewportLoad<T>>()

  loadVisible(
    viewportIndex: number,
    request: VisibleAnnotationRequest<T>,
  ): Promise<T[] | null> {
    if (request.cinePlaying) {
      this.cancelViewport(viewportIndex)
      return Promise.resolve(null)
    }

    if (!request.isCurrent()) return Promise.resolve(null)

    const key = this.createKey(request.instanceId, request.frameNumber)
    const previous = this.viewportLoads.get(viewportIndex)
    if (previous?.key === key) return previous.promise

    this.cancelViewport(viewportIndex)
    const controller = new AbortController()
    const viewportLoad: ViewportLoad<T> = {
      key,
      controller,
      promise: Promise.resolve(null),
    }
    this.viewportLoads.set(viewportIndex, viewportLoad)

    viewportLoad.promise = this.getOrLoad(
      key,
      controller.signal,
      request.load,
    ).then((annotations) => {
      if (
        controller.signal.aborted
        || this.viewportLoads.get(viewportIndex) !== viewportLoad
        || !request.isCurrent()
      ) {
        return null
      }
      return annotations
    }).catch((error: unknown) => {
      if (isAnnotationLoadCancellation(error) || !request.isCurrent()) return null
      throw error
    }).finally(() => {
      if (this.viewportLoads.get(viewportIndex) === viewportLoad) {
        this.viewportLoads.delete(viewportIndex)
      }
    })

    return viewportLoad.promise
  }

  cancelViewport(viewportIndex: number): void {
    const load = this.viewportLoads.get(viewportIndex)
    if (!load) return
    this.viewportLoads.delete(viewportIndex)
    load.controller.abort()
  }

  invalidate(instanceId: string, frameNumber: number): void {
    const key = this.createKey(instanceId, frameNumber)
    this.payloads.delete(key)
    const request = this.inFlight.get(key)
    if (!request) return
    this.inFlight.delete(key)
    request.controller.abort()
  }

  clear(): void {
    this.payloads.clear()
    for (const viewportIndex of this.viewportLoads.keys()) {
      this.cancelViewport(viewportIndex)
    }
    for (const request of this.inFlight.values()) {
      request.controller.abort()
    }
    this.inFlight.clear()
  }

  private createKey(instanceId: string, frameNumber: number): string {
    return JSON.stringify([instanceId, frameNumber])
  }

  private getOrLoad(
    key: string,
    signal: AbortSignal,
    load: (signal: AbortSignal) => Promise<T[]>,
  ): Promise<T[]> {
    if (signal.aborted) return Promise.reject(new AnnotationLoadCancelledError())
    if (this.payloads.has(key)) return Promise.resolve(this.payloads.get(key)!)

    let request = this.inFlight.get(key)
    if (!request || request.controller.signal.aborted) {
      request = this.createRequest(key, load)
      this.inFlight.set(key, request)
    }
    return this.subscribe(request, signal)
  }

  private createRequest(
    key: string,
    load: (signal: AbortSignal) => Promise<T[]>,
  ): InFlightRequest<T> {
    const controller = new AbortController()
    let rejectCancellation!: (error: unknown) => void
    const cancellation = new Promise<T[]>((_resolve, reject) => {
      rejectCancellation = reject
    })
    const abortRequest = () => rejectCancellation(new AnnotationLoadCancelledError())
    controller.signal.addEventListener('abort', abortRequest, { once: true })

    const request: InFlightRequest<T> = {
      key,
      controller,
      consumers: new Set(),
      promise: Promise.resolve([]),
      settled: false,
    }
    request.promise = Promise.race([
      Promise.resolve().then(() => load(controller.signal)),
      cancellation,
    ]).then((annotations) => {
      if (
        controller.signal.aborted
        || this.inFlight.get(key) !== request
      ) {
        throw new AnnotationLoadCancelledError()
      }
      this.payloads.set(key, annotations)
      return annotations
    }).finally(() => {
      request.settled = true
      controller.signal.removeEventListener('abort', abortRequest)
      if (this.inFlight.get(key) === request) this.inFlight.delete(key)
    })

    void request.promise.catch(() => undefined)
    return request
  }

  private subscribe(
    request: InFlightRequest<T>,
    signal: AbortSignal,
  ): Promise<T[]> {
    return new Promise<T[]>((resolve, reject) => {
      let settled = false
      const consumer: RequestConsumer = {
        cancel: () => settleWithError(new AnnotationLoadCancelledError()),
      }

      const cleanup = () => {
        signal.removeEventListener('abort', consumer.cancel)
        request.consumers.delete(consumer)
      }

      const settleWithValue = (annotations: T[]) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(annotations)
        this.cancelIfUnused(request)
      }

      const settleWithError = (error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
        this.cancelIfUnused(request)
      }

      request.consumers.add(consumer)
      signal.addEventListener('abort', consumer.cancel, { once: true })
      request.promise.then(settleWithValue, settleWithError)
      if (signal.aborted) consumer.cancel()
    })
  }

  private cancelIfUnused(request: InFlightRequest<T>): void {
    if (
      request.settled
      || request.consumers.size > 0
      || this.inFlight.get(request.key) !== request
    ) {
      return
    }
    this.inFlight.delete(request.key)
    request.controller.abort()
  }
}
