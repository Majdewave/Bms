import { describe, expect, it, vi } from 'vitest'
import {
  AnnotationLoadManager,
  applyAnnotationsIfCurrent,
  isAnnotationLoadCancellation,
  shouldReportAnnotationLoadFailure,
} from './annotationLoadManager'

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

const currentRequest = (
  instanceId: string,
  frameNumber: number,
  load: (signal: AbortSignal) => Promise<string[]>,
) => ({
  instanceId,
  frameNumber,
  cinePlaying: false,
  isCurrent: () => true,
  load,
})

describe('AnnotationLoadManager', () => {
  it('does not request changing frames during cine playback', async () => {
    const manager = new AnnotationLoadManager<string>()
    const load = vi.fn(async () => [`frame-${1}`])

    await manager.loadVisible(0, {
      ...currentRequest('instance-1', 1, load),
      cinePlaying: true,
    })
    await manager.loadVisible(0, {
      ...currentRequest('instance-1', 2, load),
      cinePlaying: true,
    })

    expect(load).not.toHaveBeenCalled()
  })

  it('loads the visible frame when cine playback stops', async () => {
    const manager = new AnnotationLoadManager<string>()
    const load = vi.fn(async (_signal: AbortSignal) => ['frame-3'])

    await manager.loadVisible(0, {
      ...currentRequest('instance-1', 1, load),
      cinePlaying: true,
    })
    await expect(manager.loadVisible(0, currentRequest('instance-1', 3, load)))
      .resolves.toEqual(['frame-3'])

    expect(load).toHaveBeenCalledTimes(1)
  })

  it('loads annotations for manually navigated frames while cine is stopped', async () => {
    const manager = new AnnotationLoadManager<string>()
    const load = vi.fn(async (_signal: AbortSignal) => ['annotation'])

    await manager.loadVisible(0, currentRequest('instance-1', 1, load))
    await manager.loadVisible(0, currentRequest('instance-1', 2, load))

    expect(load).toHaveBeenCalledTimes(2)
  })

  it('reuses payloads when revisiting a cached frame', async () => {
    const manager = new AnnotationLoadManager<string>()
    const load = vi.fn(async (_signal: AbortSignal) => ['cached-annotation'])

    await manager.loadVisible(0, currentRequest('instance-1', 1, load))
    await manager.loadVisible(0, currentRequest('instance-1', 2, load))
    await expect(manager.loadVisible(0, currentRequest('instance-1', 1, load)))
      .resolves.toEqual(['cached-annotation'])

    expect(load).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent consumers by instance and frame, not viewport', async () => {
    const manager = new AnnotationLoadManager<string>()
    const response = deferred<string[]>()
    const load = vi.fn(() => response.promise)

    const first = manager.loadVisible(0, currentRequest('instance-1', 4, load))
    const second = manager.loadVisible(1, currentRequest('instance-1', 4, load))
    await Promise.resolve()
    response.resolve(['shared-annotation'])

    await expect(Promise.all([first, second])).resolves.toEqual([
      ['shared-annotation'],
      ['shared-annotation'],
    ])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('keeps a shared request alive while another viewport still needs it', async () => {
    const manager = new AnnotationLoadManager<string>()
    const response = deferred<string[]>()
    let requestSignal: AbortSignal | undefined
    const load = vi.fn((signal: AbortSignal) => {
      requestSignal = signal
      return response.promise
    })

    const first = manager.loadVisible(0, currentRequest('instance-1', 4, load))
    const second = manager.loadVisible(1, currentRequest('instance-1', 4, load))
    manager.cancelViewport(0)
    await expect(first).resolves.toBeNull()

    expect(requestSignal?.aborted).toBe(false)
    response.resolve(['shared-annotation'])
    await expect(second).resolves.toEqual(['shared-annotation'])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('discards an old frame response before the caller can restore it', async () => {
    const manager = new AnnotationLoadManager<string>()
    const oldResponse = deferred<string[]>()
    const applied: string[] = []
    const oldLoad = manager.loadVisible(0, currentRequest(
      'instance-1',
      1,
      () => oldResponse.promise,
    )).then((annotations) => {
      if (annotations) applied.push(...annotations)
    })
    const currentLoad = manager.loadVisible(0, currentRequest(
      'instance-1',
      2,
      async () => ['current-frame'],
    ))

    oldResponse.resolve(['stale-frame'])
    await Promise.all([oldLoad, currentLoad])

    expect(applied).toEqual([])
    await expect(currentLoad).resolves.toEqual(['current-frame'])
  })

  it('treats an aborted annotation request as expected cancellation', async () => {
    const manager = new AnnotationLoadManager<string>()
    let requestSignal: AbortSignal | undefined
    const load = vi.fn((signal: AbortSignal) => new Promise<string[]>((_resolve, reject) => {
      requestSignal = signal
      signal.addEventListener('abort', () => reject(
        Object.assign(new Error('aborted'), { name: 'AbortError' }),
      ), { once: true })
    }))
    const request = manager.loadVisible(0, currentRequest('instance-1', 1, load))

    manager.cancelViewport(0)

    await expect(request).resolves.toBeNull()
    expect(requestSignal?.aborted).toBe(true)
    const warn = vi.fn()
    const error = Object.assign(new Error('aborted'), { name: 'AbortError' })
    if (shouldReportAnnotationLoadFailure(error, () => true)) warn(error)
    expect(isAnnotationLoadCancellation(error)).toBe(true)
    expect(warn).not.toHaveBeenCalled()
  })

  it('invalidates mutated payloads so the next visit fetches fresh annotations', async () => {
    const manager = new AnnotationLoadManager<string>()
    const load = vi.fn()
      .mockResolvedValueOnce(['before-mutation'])
      .mockResolvedValueOnce(['after-mutation'])

    await manager.loadVisible(0, currentRequest('instance-1', 5, load))
    manager.invalidate('instance-1', 5)
    await expect(manager.loadVisible(0, currentRequest('instance-1', 5, load)))
      .resolves.toEqual(['after-mutation'])

    expect(load).toHaveBeenCalledTimes(2)
  })

  it('cancels the old series request and allows the new instance load', async () => {
    const manager = new AnnotationLoadManager<string>()
    const staleResponse = deferred<string[]>()
    const staleLoad = manager.loadVisible(0, currentRequest(
      'old-study-instance',
      1,
      () => staleResponse.promise,
    ))
    const currentLoad = manager.loadVisible(0, currentRequest(
      'new-study-instance',
      1,
      async () => ['new-study'],
    ))

    staleResponse.resolve(['old-study'])

    await expect(staleLoad).resolves.toBeNull()
    await expect(currentLoad).resolves.toEqual(['new-study'])
  })

  it('clears cached and in-flight payloads on a study switch', async () => {
    const manager = new AnnotationLoadManager<string>()
    const oldResponse = deferred<string[]>()
    const oldLoad = manager.loadVisible(0, currentRequest(
      'same-instance-id',
      1,
      () => oldResponse.promise,
    ))
    manager.clear()
    const currentLoad = manager.loadVisible(0, currentRequest(
      'same-instance-id',
      1,
      async () => ['new-study'],
    ))
    oldResponse.resolve(['old-study'])

    await expect(oldLoad).resolves.toBeNull()
    await expect(currentLoad).resolves.toEqual(['new-study'])
  })

  it('does not apply values when the visible-frame guard has gone stale', () => {
    const apply = vi.fn()

    expect(applyAnnotationsIfCurrent(['stale'], () => false, apply)).toBe(false)
    expect(apply).not.toHaveBeenCalled()
  })
})
