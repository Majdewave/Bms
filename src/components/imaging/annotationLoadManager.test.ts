import { describe, expect, it, vi } from 'vitest'
import {
  AnnotationLoadManager,
  applyAnnotationsIfCurrent,
  isAnnotationLoadCancellation,
  resolveAnnotationRequestIdForInstance,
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

const currentRequest = <T>(
  instanceId: string,
  frameNumber: number,
  load: (signal: AbortSignal) => Promise<T[]>,
  requestId?: string,
) => ({
  ...(requestId ? { requestId } : {}),
  instanceId,
  frameNumber,
  cinePlaying: false,
  isCurrent: () => true,
  load,
})

describe('AnnotationLoadManager', () => {
  const cachedAnnotation = (
    id: string,
    imagingInstanceId: string,
    frameNumber: number,
  ) => ({ id, imagingInstanceId, frameNumber })
  const locateAnnotation = (annotation: ReturnType<typeof cachedAnnotation>) => ({
    instanceId: annotation.imagingInstanceId,
    frameNumber: annotation.frameNumber,
  })

  it('resolves each workspace viewport to its owning examination instead of the active one', () => {
    const requestIdByInstanceId = new Map([
      ['instance-1', 'request-1'],
      ['instance-2', 'request-2'],
    ])
    const resolveOwner = (instanceId: string) => requestIdByInstanceId.get(instanceId) ?? null

    expect(resolveAnnotationRequestIdForInstance('instance-2', resolveOwner, 'request-1'))
      .toBe('request-2')
    expect(resolveAnnotationRequestIdForInstance('outside-instance', resolveOwner, 'request-1'))
      .toBeNull()
    expect(resolveAnnotationRequestIdForInstance('instance-1', undefined, 'request-1'))
      .toBe('request-1')
  })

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

  it('uses one request-scoped batch for annotated and empty frames across revisits', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation>>()
    const batch = vi.fn(async () => [
      cachedAnnotation('annotation-1', 'instance-1', 1),
    ])
    const frameLoad = vi.fn(async () => [])
    await manager.preloadRequest('request-1', batch, locateAnnotation)

    await expect(manager.loadVisible(0, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-1', 1, frameLoad, 'request-1'),
      load: frameLoad,
    })).resolves.toEqual([cachedAnnotation('annotation-1', 'instance-1', 1)])
    await expect(manager.loadVisible(0, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-1', 2, frameLoad, 'request-1'),
      load: frameLoad,
    })).resolves.toEqual([])
    await expect(manager.loadVisible(0, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-1', 1, frameLoad, 'request-1'),
      load: frameLoad,
    })).resolves.toEqual([cachedAnnotation('annotation-1', 'instance-1', 1)])

    expect(batch).toHaveBeenCalledOnce()
    expect(frameLoad).not.toHaveBeenCalled()
  })

  it('exposes all annotations loaded in the request batch across frames', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation>>()
    const first = cachedAnnotation('annotation-1', 'instance-1', 1)
    const second = cachedAnnotation('annotation-2', 'instance-2', 4)

    await manager.preloadRequest('request-1', async () => [first, second], locateAnnotation)

    expect(manager.getRequestAnnotations('request-1')).toEqual([first, second])
    expect(manager.getRequestAnnotations('missing-request')).toEqual([])
  })

  it('keeps the shared batch alive when a viewport changes frames', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation>>()
    const response = deferred<ReturnType<typeof cachedAnnotation>[]>()
    let batchSignal: AbortSignal | undefined
    const batch = vi.fn((signal: AbortSignal) => {
      batchSignal = signal
      return response.promise
    })
    const frameLoad = vi.fn(async () => [])
    const preload = manager.preloadRequest('request-1', batch, locateAnnotation)
    const firstViewport = manager.loadVisible(0, {
      ...currentRequest('instance-1', 1, frameLoad, 'request-1'),
      load: frameLoad,
    })
    manager.cancelViewport(0)
    const secondViewport = manager.loadVisible(1, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-1', 2, frameLoad, 'request-1'),
      load: frameLoad,
    })

    await expect(firstViewport).resolves.toBeNull()
    expect(batchSignal?.aborted).toBe(false)
    response.resolve([cachedAnnotation('batch-result', 'instance-1', 2)])
    await preload

    await expect(secondViewport).resolves.toEqual([
      cachedAnnotation('batch-result', 'instance-1', 2),
    ])
    expect(batch).toHaveBeenCalledOnce()
    expect(frameLoad).not.toHaveBeenCalled()
  })

  it('merges confirmed mutations over a batch response that started earlier', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation>>()
    const response = deferred<ReturnType<typeof cachedAnnotation>[]>()
    const batch = manager.preloadRequest(
      'request-1',
      () => response.promise,
      locateAnnotation,
    )
    manager.upsert('request-1', 'instance-1', 1, 'updated', cachedAnnotation('updated', 'instance-1', 1))
    manager.remove('request-1', 'instance-1', 1, 'deleted')
    response.resolve([
      cachedAnnotation('updated', 'instance-1', 1),
      cachedAnnotation('deleted', 'instance-1', 1),
      cachedAnnotation('unchanged', 'instance-1', 1),
    ])
    await batch

    await expect(manager.loadVisible(0, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-1', 1, async () => [], 'request-1'),
    })).resolves.toEqual([
      cachedAnnotation('unchanged', 'instance-1', 1),
      cachedAnnotation('updated', 'instance-1', 1),
    ])
  })

  it('applies confirmed edit, delete, undo and redo changes to the cached frame', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation> & { label?: string }>()
    const original = { ...cachedAnnotation('annotation-1', 'instance-1', 1), label: 'original' }
    await manager.preloadRequest('request-1', async () => [original], locateAnnotation)
    const loadFrame = () => manager.loadVisible(0, {
      ...currentRequest<ReturnType<typeof cachedAnnotation> & { label?: string }>(
        'instance-1',
        1,
        async () => [],
        'request-1',
      ),
    })

    const edited = { ...original, label: 'edited' }
    manager.upsert('request-1', 'instance-1', 1, original.id, edited)
    await expect(loadFrame()).resolves.toEqual([edited])

    manager.remove('request-1', 'instance-1', 1, original.id)
    await expect(loadFrame()).resolves.toEqual([])

    const restored = { ...cachedAnnotation('annotation-restored', 'instance-1', 1), label: 'undo' }
    manager.upsert('request-1', 'instance-1', 1, restored.id, restored)
    await expect(loadFrame()).resolves.toEqual([restored])

    manager.remove('request-1', 'instance-1', 1, restored.id)
    await expect(loadFrame()).resolves.toEqual([])
  })

  it('does not repopulate cache from a batch response after switching requests', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation>>()
    const oldResponse = deferred<ReturnType<typeof cachedAnnotation>[]>()
    const oldBatch = manager.preloadRequest('request-old', () => oldResponse.promise, locateAnnotation)
    const oldResult = oldBatch.catch(() => undefined)
    manager.clear()

    await manager.preloadRequest(
      'request-new',
      async () => [cachedAnnotation('new', 'instance-1', 1)],
      locateAnnotation,
    )
    oldResponse.resolve([cachedAnnotation('stale', 'instance-1', 1)])
    await oldResult

    await expect(manager.loadVisible(0, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-1', 1, async () => [], 'request-new'),
    })).resolves.toEqual([cachedAnnotation('new', 'instance-1', 1)])
  })

  it('keeps batch cache entries separate by interpretation request', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation>>()
    await manager.preloadRequest(
      'request-1',
      async () => [cachedAnnotation('first', 'instance-1', 1)],
      locateAnnotation,
    )
    await manager.preloadRequest(
      'request-2',
      async () => [cachedAnnotation('second', 'instance-1', 1)],
      locateAnnotation,
    )

    await expect(manager.loadVisible(0, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-1', 1, async () => [], 'request-1'),
    })).resolves.toEqual([cachedAnnotation('first', 'instance-1', 1)])
    await expect(manager.loadVisible(1, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-1', 1, async () => [], 'request-2'),
    })).resolves.toEqual([cachedAnnotation('second', 'instance-1', 1)])
  })

  it('replaces every cached frame with the server state after a request refresh', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation>>()
    await manager.preloadRequest(
      'request-1',
      async () => [
        cachedAnnotation('deleted', 'instance-1', 1),
        cachedAnnotation('unchanged', 'instance-2', 2),
      ],
      locateAnnotation,
    )
    manager.replaceRequestAnnotations(
      'request-1',
      [cachedAnnotation('unchanged', 'instance-2', 2)],
      locateAnnotation,
    )

    await expect(manager.loadVisible(0, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-1', 1, async () => [], 'request-1'),
    })).resolves.toEqual([])
    await expect(manager.loadVisible(1, {
      ...currentRequest<ReturnType<typeof cachedAnnotation>>('instance-2', 2, async () => [], 'request-1'),
    })).resolves.toEqual([cachedAnnotation('unchanged', 'instance-2', 2)])
  })

  it('does not restore a deleted annotation from a stale request refresh', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation>>()
    const deleted = cachedAnnotation('deleted', 'instance-1', 1)
    await manager.preloadRequest('request-1', async () => [deleted], locateAnnotation)
    manager.remove('request-1', 'instance-1', 1, deleted.id)

    manager.replaceRequestAnnotations('request-1', [deleted], locateAnnotation)

    await expect(manager.loadVisible(0, {
      ...currentRequest('instance-1', 1, async () => [], 'request-1'),
    })).resolves.toEqual([])
  })

  it('allows a failed batch to be retried', async () => {
    const manager = new AnnotationLoadManager<ReturnType<typeof cachedAnnotation>>()
    const batch = vi.fn()
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValueOnce([cachedAnnotation('retried', 'instance-1', 1)])
    await expect(manager.preloadRequest('request-1', batch, locateAnnotation))
      .rejects.toThrow('temporary')
    await expect(manager.preloadRequest('request-1', batch, locateAnnotation))
      .resolves.toBeUndefined()
    expect(batch).toHaveBeenCalledTimes(2)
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
