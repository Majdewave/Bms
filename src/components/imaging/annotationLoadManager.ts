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

export const resolveAnnotationRequestIdForInstance = (
  instanceId: string,
  resolveRequestId?: (instanceId: string) => string | null,
  fallbackRequestId?: string,
): string | null => resolveRequestId
  ? resolveRequestId(instanceId)
  : fallbackRequestId ?? null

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

interface AnnotationBatchRequest {
  controller: AbortController
  promise: Promise<void>
}

interface AnnotationBatchLocation {
  instanceId: string
  frameNumber: number
}

export interface VisibleAnnotationRequest<T> {
  requestId?: string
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
  private readonly batchRequests = new Map<string, AnnotationBatchRequest>()
  private readonly batchLoaders = new Map<string, {
    load: (signal: AbortSignal) => Promise<T[]>
    locate: (annotation: T) => AnnotationBatchLocation
  }>()
  private readonly loadedBatchRequestIds = new Set<string>()
  private readonly overlays = new Map<string, Map<string, T | null>>()
  private readonly requestFrameKeys = new Map<string, Set<string>>()

  preloadRequest(
    requestId: string,
    load: (signal: AbortSignal) => Promise<T[]>,
    locate: (annotation: T) => AnnotationBatchLocation,
  ): Promise<void> {
    this.batchLoaders.set(requestId, { load, locate })
    if (this.loadedBatchRequestIds.has(requestId)) return Promise.resolve()
    const activeRequest = this.batchRequests.get(requestId)
    if (activeRequest) return activeRequest.promise

    const controller = new AbortController()
    let rejectCancellation!: (error: unknown) => void
    const cancellation = new Promise<T[]>((_resolve, reject) => {
      rejectCancellation = reject
    })
    const abortRequest = () => rejectCancellation(new AnnotationLoadCancelledError())
    controller.signal.addEventListener('abort', abortRequest, { once: true })

    const request: AnnotationBatchRequest = {
      controller,
      promise: Promise.resolve(),
    }
    request.promise = Promise.race([
      Promise.resolve().then(() => load(controller.signal)),
      cancellation,
    ]).then((annotations) => {
      if (controller.signal.aborted || this.batchRequests.get(requestId) !== request) {
        throw new AnnotationLoadCancelledError()
      }

      const grouped = new Map<string, T[]>()
      annotations.forEach((annotation) => {
        const location = locate(annotation)
        const key = this.createKey(requestId, location.instanceId, location.frameNumber)
        const values = grouped.get(key) ?? []
        values.push(annotation)
        grouped.set(key, values)
      })

      const keys = new Set([
        ...(this.requestFrameKeys.get(requestId) ?? []),
        ...grouped.keys(),
      ])
      keys.forEach((key) => {
        this.payloads.set(key, this.applyOverlays(key, grouped.get(key) ?? []))
      })
      this.requestFrameKeys.set(requestId, keys)
      this.loadedBatchRequestIds.add(requestId)
    }).finally(() => {
      controller.signal.removeEventListener('abort', abortRequest)
      if (this.batchRequests.get(requestId) === request) {
        this.batchRequests.delete(requestId)
      }
    })

    this.batchRequests.set(requestId, request)
    void request.promise.catch(() => undefined)
    return request.promise
  }

  getRequestAnnotations(requestId: string): T[] {
    return [...(this.requestFrameKeys.get(requestId) ?? [])]
      .flatMap((key) => this.payloads.get(key) ?? [])
  }

  loadVisible(
    viewportIndex: number,
    request: VisibleAnnotationRequest<T>,
  ): Promise<T[] | null> {
    if (request.cinePlaying) {
      this.cancelViewport(viewportIndex)
      return Promise.resolve(null)
    }

    if (!request.isCurrent()) return Promise.resolve(null)

    const requestId = request.requestId ?? ''
    const key = this.createKey(requestId, request.instanceId, request.frameNumber)
    this.trackRequestFrame(requestId, key)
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

    const loadPromise = requestId && this.batchLoaders.has(requestId)
      ? this.loadFromBatchOrFallback(requestId, key, controller.signal, request)
      : this.getOrLoad(key, controller.signal, request.load)

    viewportLoad.promise = loadPromise.then((annotations) => {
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

  cancelAllViewports(): void {
    for (const viewportIndex of this.viewportLoads.keys()) {
      this.cancelViewport(viewportIndex)
    }
  }

  upsert(
    requestId: string,
    instanceId: string,
    frameNumber: number,
    annotationId: string,
    annotation: T,
  ): void {
    const key = this.createKey(requestId, instanceId, frameNumber)
    this.trackRequestFrame(requestId, key)
    const overlay = this.overlays.get(key) ?? new Map<string, T | null>()
    overlay.set(annotationId, annotation)
    this.overlays.set(key, overlay)
    const current = this.payloads.get(key)
    if (current) this.payloads.set(key, this.applyOverlays(key, current))
  }

  remove(
    requestId: string,
    instanceId: string,
    frameNumber: number,
    annotationId: string,
  ): void {
    const key = this.createKey(requestId, instanceId, frameNumber)
    this.trackRequestFrame(requestId, key)
    const overlay = this.overlays.get(key) ?? new Map<string, T | null>()
    overlay.set(annotationId, null)
    this.overlays.set(key, overlay)
    const current = this.payloads.get(key)
    if (current) this.payloads.set(key, this.applyOverlays(key, current))
  }

  replaceRequestAnnotations(
    requestId: string,
    annotations: T[],
    locate: (annotation: T) => AnnotationBatchLocation,
  ): void {
    const grouped = new Map<string, T[]>()
    annotations.forEach((annotation) => {
      const location = locate(annotation)
      const key = this.createKey(requestId, location.instanceId, location.frameNumber)
      const values = grouped.get(key) ?? []
      values.push(annotation)
      grouped.set(key, values)
    })

    const keys = new Set([
      ...(this.requestFrameKeys.get(requestId) ?? []),
      ...grouped.keys(),
    ])
    const batchRequest = this.batchRequests.get(requestId)
    if (batchRequest) {
      this.batchRequests.delete(requestId)
      batchRequest.controller.abort()
    }

    this.viewportLoads.forEach((load, viewportIndex) => {
      if (keys.has(load.key)) this.cancelViewport(viewportIndex)
    })
    keys.forEach((key) => {
      const request = this.inFlight.get(key)
      if (request) {
        this.inFlight.delete(key)
        request.controller.abort()
      }
      const tombstones = Array.from(this.overlays.get(key) ?? [])
        .filter(([, annotation]) => annotation === null)
      if (tombstones.length > 0) {
        this.overlays.set(key, new Map(tombstones))
      } else {
        this.overlays.delete(key)
      }
      this.payloads.set(key, this.applyOverlays(key, grouped.get(key) ?? []))
    })
    this.requestFrameKeys.set(requestId, keys)
    this.loadedBatchRequestIds.add(requestId)
  }

  invalidate(instanceId: string, frameNumber: number, requestId = ''): void {
    const key = this.createKey(requestId, instanceId, frameNumber)
    this.payloads.delete(key)
    this.overlays.delete(key)
    const request = this.inFlight.get(key)
    if (!request) return
    this.inFlight.delete(key)
    request.controller.abort()
  }

  clear(): void {
    this.payloads.clear()
    this.cancelAllViewports()
    for (const request of this.inFlight.values()) {
      request.controller.abort()
    }
    this.inFlight.clear()
    for (const request of this.batchRequests.values()) {
      request.controller.abort()
    }
    this.batchRequests.clear()
    this.batchLoaders.clear()
    this.loadedBatchRequestIds.clear()
    this.overlays.clear()
    this.requestFrameKeys.clear()
  }

  private createKey(requestId: string, instanceId: string, frameNumber: number): string {
    return JSON.stringify([requestId, instanceId, frameNumber])
  }

  private trackRequestFrame(requestId: string, key: string): void {
    const keys = this.requestFrameKeys.get(requestId) ?? new Set<string>()
    keys.add(key)
    this.requestFrameKeys.set(requestId, keys)
  }

  private applyOverlays(key: string, annotations: T[]): T[] {
    const overlay = this.overlays.get(key)
    if (!overlay) return annotations
    const merged = annotations.filter((annotation) => {
      const id = (annotation as { id?: string }).id
      return id === undefined || !overlay.has(id)
    })
    overlay.forEach((annotation, id) => {
      if (annotation !== null && !merged.some((item) => (item as { id?: string }).id === id)) {
        merged.push(annotation)
      }
    })
    return merged
  }

  private async loadFromBatchOrFallback(
    requestId: string,
    key: string,
    signal: AbortSignal,
    request: VisibleAnnotationRequest<T>,
  ): Promise<T[]> {
    const batchLoader = this.batchLoaders.get(requestId)
    if (!batchLoader) return this.getOrLoad(key, signal, request.load)

    try {
      if (!this.loadedBatchRequestIds.has(requestId)) {
        await this.waitForBatch(
          this.preloadRequest(requestId, batchLoader.load, batchLoader.locate),
          signal,
        )
      }
      if (signal.aborted) throw new AnnotationLoadCancelledError()
      return this.payloads.get(key) ?? []
    } catch (error) {
      if (isAnnotationLoadCancellation(error) || signal.aborted) throw error
      return this.getOrLoad(key, signal, request.load)
    }
  }

  private waitForBatch(promise: Promise<void>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new AnnotationLoadCancelledError())
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => signal.removeEventListener('abort', cancel)
      const cancel = () => {
        cleanup()
        reject(new AnnotationLoadCancelledError())
      }
      signal.addEventListener('abort', cancel, { once: true })
      promise.then(
        () => {
          cleanup()
          resolve()
        },
        (error: unknown) => {
          cleanup()
          reject(error)
        },
      )
    })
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
      const mergedAnnotations = this.applyOverlays(key, annotations)
      this.payloads.set(key, mergedAnnotations)
      return mergedAnnotations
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
