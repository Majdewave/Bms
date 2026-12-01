export class DicomDownloadCancelledError extends Error {
  constructor() {
    super('DICOM image load was superseded')
    this.name = 'DicomDownloadCancelledError'
  }
}

export type DicomDownloadPriority = 'foreground' | 'background'

export const maxConcurrentDicomDownloads = 8
export const foregroundDicomDownloadWorkers = 3
export const backgroundDicomDownloadWorkers = 6

export interface DicomDownloadContext {
  signal: AbortSignal
  isCurrent: () => boolean
}

interface DownloadPipeline {
  download: (signal: AbortSignal) => Promise<Blob>
  prepare?: (
    blob: Blob,
    signal: AbortSignal,
    isCurrent: () => boolean,
  ) => Promise<void>
  register: (blob: Blob, isCurrent: () => boolean) => string
}

interface DownloadConsumer {
  context: DicomDownloadContext
  isSettled: boolean
  onAbort: () => void
}

type DownloadJobState = 'queued' | 'active' | 'cancelling' | 'settled'

interface DownloadJob extends DownloadPipeline {
  key: string
  priority: DicomDownloadPriority
  state: DownloadJobState
  controller: AbortController
  consumers: Set<DownloadConsumer>
  promise: Promise<string>
  resolve: (imageId: string) => void
  reject: (error: unknown) => void
  promiseSettled: boolean
}

export const isDicomDownloadCancellation = (error: unknown): boolean => {
  if (error instanceof DicomDownloadCancelledError) return true
  return typeof error === 'object'
    && error !== null
    && 'name' in error
    && (error as { name?: unknown }).name === 'AbortError'
}

export const reportDicomViewportLoadFailure = (
  error: unknown,
  isCurrent: () => boolean,
  warn: (message: string, error: unknown) => void,
): boolean => {
  if (!isCurrent() || isDicomDownloadCancellation(error)) return false
  warn('[DicomViewer] viewport load failed', error)
  return true
}

export class DicomDownloadQueue {
  private readonly jobs = new Map<string, DownloadJob>()
  private readonly queuedJobs: DownloadJob[] = []
  private readonly activeExecutions = new Set<Promise<void>>()
  private activeCount = 0
  private disposed = false

  constructor(
    private readonly maxConcurrent: number,
    private readonly isComponentDisposed: () => boolean,
  ) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error('DICOM download concurrency must be a positive integer')
    }
  }

  load(
    key: string,
    priority: DicomDownloadPriority,
    context: DicomDownloadContext,
    pipeline: DownloadPipeline,
  ): Promise<string> {
    if (!this.isContextCurrent(context)) {
      return Promise.reject(new DicomDownloadCancelledError())
    }

    let job = this.jobs.get(key)
    if (job && (job.state === 'cancelling' || job.state === 'settled')) {
      job = undefined
    }

    if (!job) {
      let resolveJob: (imageId: string) => void = () => undefined
      let rejectJob: (error: unknown) => void = () => undefined
      const promise = new Promise<string>((resolve, reject) => {
        resolveJob = resolve
        rejectJob = reject
      })
      job = {
        ...pipeline,
        key,
        priority,
        state: 'queued',
        controller: new AbortController(),
        consumers: new Set(),
        promise,
        resolve: resolveJob,
        reject: rejectJob,
        promiseSettled: false,
      }
      this.jobs.set(key, job)
      this.queuedJobs.push(job)
    } else if (priority === 'foreground' && job.state === 'queued') {
      job.priority = 'foreground'
    }

    const result = this.subscribe(job, context)
    this.pump()
    return result
  }

  async cancelAll(): Promise<void> {
    this.disposed = true
    for (const job of [...this.jobs.values()]) {
      this.cancelJob(job, false)
    }
    await this.whenIdle()
  }

  private isContextCurrent(context: DicomDownloadContext): boolean {
    return !this.disposed
      && !this.isComponentDisposed()
      && !context.signal.aborted
      && context.isCurrent()
  }

  private isJobCurrent(job: DownloadJob): boolean {
    return (job.state === 'queued' || job.state === 'active')
      && !this.disposed
      && !this.isComponentDisposed()
      && !job.controller.signal.aborted
      && [...job.consumers].some((consumer) => this.isContextCurrent(consumer.context))
  }

  private subscribe(job: DownloadJob, context: DicomDownloadContext): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const consumer: DownloadConsumer = {
        context,
        isSettled: false,
        onAbort: () => undefined,
      }

      const settle = (error?: unknown, imageId?: string) => {
        if (consumer.isSettled) return
        consumer.isSettled = true
        context.signal.removeEventListener('abort', consumer.onAbort)
        job.consumers.delete(consumer)

        if (error !== undefined) reject(error)
        else resolve(imageId as string)

        this.cancelIfUnused(job)
      }

      consumer.onAbort = () => settle(new DicomDownloadCancelledError())
      job.consumers.add(consumer)
      context.signal.addEventListener('abort', consumer.onAbort, { once: true })

      job.promise.then(
        (imageId) => {
          if (!this.isContextCurrent(context)) {
            settle(new DicomDownloadCancelledError())
            return
          }
          settle(undefined, imageId)
        },
        (error) => {
          settle(
            !this.isContextCurrent(context) || isDicomDownloadCancellation(error)
              ? new DicomDownloadCancelledError()
              : error,
          )
        },
      )

      if (!this.isContextCurrent(context)) {
        settle(new DicomDownloadCancelledError())
      }
    })
  }

  private cancelIfUnused(job: DownloadJob): void {
    if (!this.isJobCurrent(job)) this.cancelJob(job)
  }

  private cancelJob(job: DownloadJob, pumpAfter = true): void {
    if (job.state === 'settled' || job.state === 'cancelling') return

    const wasQueued = job.state === 'queued'
    job.state = wasQueued ? 'settled' : 'cancelling'
    if (this.jobs.get(job.key) === job) this.jobs.delete(job.key)
    job.controller.abort()

    if (wasQueued) {
      const queueIndex = this.queuedJobs.indexOf(job)
      if (queueIndex >= 0) this.queuedJobs.splice(queueIndex, 1)
    }

    this.rejectJob(job, new DicomDownloadCancelledError())
    if (pumpAfter) this.pump()
  }

  private rejectJob(job: DownloadJob, error: unknown): void {
    if (job.promiseSettled) return
    job.promiseSettled = true
    job.reject(error)
  }

  private resolveJob(job: DownloadJob, imageId: string): void {
    if (job.promiseSettled) return
    job.promiseSettled = true
    job.resolve(imageId)
  }

  private pump(): void {
    if (this.disposed || this.isComponentDisposed()) {
      for (const job of [...this.queuedJobs]) this.cancelJob(job, false)
      return
    }

    while (this.activeCount < this.maxConcurrent && this.queuedJobs.length > 0) {
      this.queuedJobs.sort((left, right) =>
        left.priority === right.priority ? 0 : left.priority === 'foreground' ? -1 : 1
      )
      const job = this.queuedJobs.shift()
      if (!job) return

      if (!this.isJobCurrent(job)) {
        this.cancelJob(job, false)
        continue
      }

      job.state = 'active'
      this.activeCount += 1
      const execution = this.execute(job)
      this.activeExecutions.add(execution)
      void execution.then(
        () => this.activeExecutions.delete(execution),
        () => this.activeExecutions.delete(execution),
      )
    }
  }

  private async execute(job: DownloadJob): Promise<void> {
    try {
      const blob = await job.download(job.controller.signal)
      if (!this.isJobCurrent(job)) throw new DicomDownloadCancelledError()

      await job.prepare?.(
        blob,
        job.controller.signal,
        () => this.isJobCurrent(job),
      )
      if (!this.isJobCurrent(job)) throw new DicomDownloadCancelledError()

      const imageId = job.register(blob, () => this.isJobCurrent(job))
      this.resolveJob(job, imageId)
    } catch (error) {
      this.rejectJob(
        job,
        !this.isJobCurrent(job) || isDicomDownloadCancellation(error)
          ? new DicomDownloadCancelledError()
          : error,
      )
    } finally {
      job.state = 'settled'
      if (this.jobs.get(job.key) === job) this.jobs.delete(job.key)
      this.activeCount -= 1
      this.pump()
    }
  }

  async whenIdle(): Promise<void> {
    while (this.activeExecutions.size > 0) {
      await Promise.allSettled([...this.activeExecutions])
    }
  }
}
