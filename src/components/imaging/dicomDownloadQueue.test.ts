import { describe, expect, it, vi } from 'vitest'
import {
  backgroundDicomDownloadWorkers,
  DicomDownloadCancelledError,
  DicomDownloadQueue,
  foregroundDicomDownloadWorkers,
  maxConcurrentDicomDownloads,
  reportDicomViewportLoadFailure,
  type DicomDownloadContext,
} from './dicomDownloadQueue'

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

const contextFor = (controller: AbortController): DicomDownloadContext => ({
  signal: controller.signal,
  isCurrent: () => !controller.signal.aborted,
})

const abortError = () => Object.assign(new Error('request aborted'), { name: 'AbortError' })

describe('DicomDownloadQueue lifecycle', () => {
  it('uses the requested DICOM download concurrency limits', () => {
    expect(backgroundDicomDownloadWorkers).toBe(6)
    expect(foregroundDicomDownloadWorkers).toBe(3)
    expect(maxConcurrentDicomDownloads).toBe(8)
  })

  it('aborts active prefetch work and waits for it during Viewer teardown', async () => {
    const queue = new DicomDownloadQueue(4, () => false)
    const scope = new AbortController()
    let requestSignal: AbortSignal | undefined
    const register = vi.fn(() => 'image:1')
    const load = queue.load('prefetch-instance', 'background', contextFor(scope), {
      download: (signal) => new Promise<Blob>((_resolve, reject) => {
        requestSignal = signal
        signal.addEventListener('abort', () => reject(abortError()), { once: true })
      }),
      register: (_blob, isCurrent) => {
        if (!isCurrent()) throw new DicomDownloadCancelledError()
        return register()
      },
    })
    const cancelled = expect(load).rejects.toBeInstanceOf(DicomDownloadCancelledError)

    await queue.cancelAll()
    await cancelled

    expect(requestSignal?.aborted).toBe(true)
    expect(register).not.toHaveBeenCalled()
  })

  it('cancels active and queued jobs when the series load scope becomes stale', async () => {
    const queue = new DicomDownloadQueue(1, () => false)
    const seriesScope = new AbortController()
    const activeRequest = deferred<Blob>()
    const activeRegister = vi.fn(() => 'active-image')
    const queuedDownload = vi.fn(async () => new Blob())
    const activeLoad = queue.load('active-instance', 'background', contextFor(seriesScope), {
      download: () => activeRequest.promise,
      register: (_blob, isCurrent) => {
        if (!isCurrent()) throw new DicomDownloadCancelledError()
        return activeRegister()
      },
    })
    const queuedLoad = queue.load('queued-instance', 'background', contextFor(seriesScope), {
      download: queuedDownload,
      register: () => 'queued-image',
    })
    const activeCancelled = expect(activeLoad).rejects.toBeInstanceOf(DicomDownloadCancelledError)
    const queuedCancelled = expect(queuedLoad).rejects.toBeInstanceOf(DicomDownloadCancelledError)

    seriesScope.abort()
    await Promise.all([activeCancelled, queuedCancelled])
    activeRequest.resolve(new Blob())
    await queue.whenIdle()

    expect(activeRegister).not.toHaveBeenCalled()
    expect(queuedDownload).not.toHaveBeenCalled()
  })

  it('prevents a stale study request from registering while the next study loads', async () => {
    const queue = new DicomDownloadQueue(2, () => false)
    const oldStudyScope = new AbortController()
    const nextStudyScope = new AbortController()
    const oldResponse = deferred<Blob>()
    const oldRegister = vi.fn(() => 'old-image')
    const nextRegister = vi.fn(() => 'next-image')
    const oldLoad = queue.load('shared-instance-id', 'background', contextFor(oldStudyScope), {
      download: () => oldResponse.promise,
      register: (_blob, isCurrent) => {
        if (!isCurrent()) throw new DicomDownloadCancelledError()
        return oldRegister()
      },
    })
    const oldCancelled = expect(oldLoad).rejects.toBeInstanceOf(DicomDownloadCancelledError)

    oldStudyScope.abort()
    await oldCancelled

    const nextLoad = queue.load('shared-instance-id', 'foreground', contextFor(nextStudyScope), {
      download: async () => new Blob(),
      register: (_blob, isCurrent) => {
        if (!isCurrent()) throw new DicomDownloadCancelledError()
        return nextRegister()
      },
    })
    oldResponse.resolve(new Blob())

    await expect(nextLoad).resolves.toBe('next-image')
    await queue.whenIdle()
    expect(oldRegister).not.toHaveBeenCalled()
    expect(nextRegister).toHaveBeenCalledTimes(1)
  })

  it('does not register a blob if the generation aborts during preparation', async () => {
    const queue = new DicomDownloadQueue(1, () => false)
    const scope = new AbortController()
    const preparing = deferred<void>()
    let preparationStarted!: () => void
    const started = new Promise<void>((resolve) => { preparationStarted = resolve })
    const register = vi.fn(() => 'stale-image')
    const load = queue.load('late-instance', 'background', contextFor(scope), {
      download: async () => new Blob(),
      prepare: async () => {
        preparationStarted()
        await preparing.promise
      },
      register: (_blob, isCurrent) => {
        if (!isCurrent()) throw new DicomDownloadCancelledError()
        return register()
      },
    })
    const cancelled = expect(load).rejects.toBeInstanceOf(DicomDownloadCancelledError)

    await started
    scope.abort()
    await cancelled
    preparing.resolve()
    await queue.whenIdle()

    expect(register).not.toHaveBeenCalled()
  })

  it('does not abort a deduplicated request while another current consumer needs it', async () => {
    const queue = new DicomDownloadQueue(4, () => false)
    const firstScope = new AbortController()
    const secondScope = new AbortController()
    const response = deferred<Blob>()
    const download = vi.fn(() => response.promise)
    const register = vi.fn(() => 'shared-image')
    const pipeline = {
      download,
      register: (_blob: Blob, isCurrent: () => boolean) => {
        if (!isCurrent()) throw new DicomDownloadCancelledError()
        return register()
      },
    }

    const firstLoad = queue.load('same-instance', 'background', contextFor(firstScope), pipeline)
    const secondLoad = queue.load('same-instance', 'foreground', contextFor(secondScope), pipeline)
    const firstCancelled = expect(firstLoad).rejects.toBeInstanceOf(DicomDownloadCancelledError)

    firstScope.abort()
    await firstCancelled
    expect(download).toHaveBeenCalledTimes(1)

    response.resolve(new Blob())
    await expect(secondLoad).resolves.toBe('shared-image')
    expect(register).toHaveBeenCalledTimes(1)
  })

  it('starts foreground work before queued background prefetch', async () => {
    const queue = new DicomDownloadQueue(1, () => false)
    const activeBackground = deferred<Blob>()
    const queuedBackground = deferred<Blob>()
    const foreground = deferred<Blob>()
    const foregroundStarted = deferred<void>()
    const queuedBackgroundStarted = deferred<void>()
    const started: string[] = []
    const scope = () => contextFor(new AbortController())
    const activeLoad = queue.load('active-background', 'background', scope(), {
      download: () => {
        started.push('active-background')
        return activeBackground.promise
      },
      register: () => 'active-image',
    })
    const queuedBackgroundLoad = queue.load('queued-background', 'background', scope(), {
      download: () => {
        started.push('queued-background')
        queuedBackgroundStarted.resolve()
        return queuedBackground.promise
      },
      register: () => 'background-image',
    })
    const foregroundLoad = queue.load('foreground', 'foreground', scope(), {
      download: () => {
        started.push('foreground')
        foregroundStarted.resolve()
        return foreground.promise
      },
      register: () => 'foreground-image',
    })

    activeBackground.resolve(new Blob())
    await expect(activeLoad).resolves.toBe('active-image')
    await foregroundStarted.promise
    expect(started).toEqual(['active-background', 'foreground'])

    foreground.resolve(new Blob())
    await expect(foregroundLoad).resolves.toBe('foreground-image')
    await queuedBackgroundStarted.promise
    expect(started).toEqual(['active-background', 'foreground', 'queued-background'])

    queuedBackground.resolve(new Blob())
    await expect(queuedBackgroundLoad).resolves.toBe('background-image')
  })

  it('keeps new Viewer downloads independent from a disposed Viewer queue', async () => {
    const oldQueue = new DicomDownloadQueue(4, () => false)
    const newQueue = new DicomDownloadQueue(4, () => false)
    const oldScope = new AbortController()
    const newScope = new AbortController()
    const oldRequest = deferred<Blob>()
    const oldRegister = vi.fn(() => 'old-image')
    const newRegister = vi.fn(() => 'new-image')
    const oldLoad = oldQueue.load('instance', 'background', contextFor(oldScope), {
      download: (signal) => new Promise<Blob>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(abortError()), { once: true })
        oldRequest.promise.then(resolve, reject)
      }),
      register: (_blob, isCurrent) => {
        if (!isCurrent()) throw new DicomDownloadCancelledError()
        return oldRegister()
      },
    })
    const oldCancelled = expect(oldLoad).rejects.toBeInstanceOf(DicomDownloadCancelledError)

    const newLoad = newQueue.load('instance', 'foreground', contextFor(newScope), {
      download: async () => new Blob(),
      register: (_blob, isCurrent) => {
        if (!isCurrent()) throw new DicomDownloadCancelledError()
        return newRegister()
      },
    })

    await oldQueue.cancelAll()
    oldRequest.resolve(new Blob())
    await oldCancelled
    await expect(newLoad).resolves.toBe('new-image')
    await oldQueue.whenIdle()

    expect(oldRegister).not.toHaveBeenCalled()
    expect(newRegister).toHaveBeenCalledTimes(1)
  })

  it('preserves the concurrency cap', async () => {
    const queue = new DicomDownloadQueue(maxConcurrentDicomDownloads, () => false)
    const scopes = Array.from({ length: maxConcurrentDicomDownloads + 2 }, () => new AbortController())
    const responses = Array.from({ length: maxConcurrentDicomDownloads + 2 }, () => deferred<Blob>())
    let active = 0
    let maximumActive = 0
    const loads = scopes.map((scope, index) => queue.load(
      `instance-${index}`,
      'background',
      contextFor(scope),
      {
        download: () => {
          active += 1
          maximumActive = Math.max(maximumActive, active)
          return responses[index].promise.finally(() => { active -= 1 })
        },
        register: (_blob, isCurrent) => {
          if (!isCurrent()) throw new DicomDownloadCancelledError()
          return `image-${index}`
        },
      },
    ))

    expect(maximumActive).toBe(maxConcurrentDicomDownloads)
    responses.slice(0, maxConcurrentDicomDownloads).forEach((response) => response.resolve(new Blob()))
    await Promise.all(loads.slice(0, maxConcurrentDicomDownloads))
    await Promise.resolve()
    expect(maximumActive).toBe(maxConcurrentDicomDownloads)
    responses.slice(maxConcurrentDicomDownloads).forEach((response) => response.resolve(new Blob()))
    await Promise.all(loads)
  })

  it('suppresses expected AbortError failures but reports real viewport errors', () => {
    const warn = vi.fn()
    const abort = abortError()

    expect(reportDicomViewportLoadFailure(abort, () => true, warn)).toBe(false)
    expect(reportDicomViewportLoadFailure(new Error('stale'), () => false, warn)).toBe(false)
    expect(warn).not.toHaveBeenCalled()

    const networkError = new Error('network failed')
    expect(reportDicomViewportLoadFailure(networkError, () => true, warn)).toBe(true)
    expect(warn).toHaveBeenCalledWith('[DicomViewer] viewport load failed', networkError)
  })
})
