import {
  getInstanceFile,
  getInterpretationAnnotations,
  getInterpretationCase,
  type InterpreterCase,
} from '@/api/interpreterPortal'
import type { ImagingAnnotation } from '@/api/imaging'
import {
  AnnotationLoadManager,
} from '@/components/imaging/annotationLoadManager'
import type { DicomDownloadPriority } from '@/components/imaging/dicomDownloadQueue'

const maxConcurrentDownloads = 4
const maxBackgroundDownloads = 2
const maxCachedBlobBytes = 256 * 1024 * 1024
const maxCachedBlobs = 2000
type CachePriority = 'primary' | 'secondary'

type PreloadDependencies = {
  loadCase: (requestId: string) => Promise<InterpreterCase>
  loadInstanceFile: (
    requestId: string,
    instanceId: string,
    signal: AbortSignal,
    viewerSessionToken?: string | null,
  ) => Promise<Blob>
  loadAnnotations: (requestId: string, signal: AbortSignal) => Promise<ImagingAnnotation[]>
}

type MediaJob = {
  key: string
  requestId: string
  instanceId: string
  viewerSessionToken?: string | null
  priority: DicomDownloadPriority
  cachePriority: CachePriority
  controller: AbortController
  promise: Promise<Blob>
  resolve: (blob: Blob) => void
  reject: (error: unknown) => void
  settled: boolean
  state: 'queued' | 'active'
  generation: number
}

type CachedBlobEntry = {
  kind: 'blob'
  requestId: string
  instanceId: string
  blob: Blob
  bytes: number
  priority: CachePriority
}

type CachedCaseEntry = {
  kind: 'case'
  requestId: string
  caseData: InterpreterCase
  bytes: number
  priority: 'primary'
}

type CacheEntry = CachedBlobEntry | CachedCaseEntry

type PreloadManagerOptions = {
  maxCacheBytes?: number
  maxCacheEntries?: number
}

export interface InterpreterMediaCacheDiagnostics {
  capacityBytes: number
  usedBytes: number
  entryCount: number
  requests: Array<{
    requestId: string
    reportedMediaBytes: number
    cachedBytes: number
    caseDetailsCached: boolean
    caseDetailsBytes: number
    primaryMediaBytes: number
    secondaryMediaBytes: number
    primaryInstanceIds: string[]
    secondaryInstanceIds: string[]
  }>
}

const abortError = () => new DOMException('The operation was aborted.', 'AbortError')

export class InterpreterMediaPreloadManager {
  private readonly annotationLoadManager = new AnnotationLoadManager<ImagingAnnotation>()
  private readonly caseRequests = new Map<string, Promise<InterpreterCase>>()
  private readonly mediaJobs = new Map<string, MediaJob>()
  private readonly queuedMediaJobs: MediaJob[] = []
  private readonly cachedEntries = new Map<string, CacheEntry>()
  private readonly primaryInstanceIdsByRequest = new Map<string, string>()
  private readonly reportedMediaBytesByRequest = new Map<string, number>()
  private readonly preloadedRequestIds = new Set<string>()
  private backgroundRequestIds: string[] = []
  private protectedRequestId: string | null = null
  private activePriorityRequestId: string | null = null
  private priorityGate: Promise<void> | null = null
  private releasePriorityGate: (() => void) | null = null
  private backgroundWorkerRunning = false
  private currentBackgroundRequestId: string | null = null
  private generation = 0
  private activeDownloads = 0
  private activeBackgroundDownloads = 0
  private cachedBytes = 0
  private scopeKey = ''
  private readonly maxCacheBytes: number
  private readonly maxCacheEntries: number

  constructor(
    private readonly dependencies: PreloadDependencies = {
      loadCase: getInterpretationCase,
      loadInstanceFile: getInstanceFile,
      loadAnnotations: getInterpretationAnnotations,
    },
    options: PreloadManagerOptions = {},
  ) {
    this.maxCacheBytes = options.maxCacheBytes ?? maxCachedBlobBytes
    this.maxCacheEntries = options.maxCacheEntries ?? maxCachedBlobs
  }

  setScope(userId: string | null | undefined, tenantId: string | null | undefined): void {
    if (!userId || !tenantId) {
      this.clear()
      return
    }

    const nextScope = JSON.stringify([userId, tenantId])
    if (this.scopeKey === nextScope) return

    this.resetState()
    this.scopeKey = nextScope
  }

  getAnnotationLoadManager(): AnnotationLoadManager<ImagingAnnotation> {
    return this.annotationLoadManager
  }

  getCase(requestId: string): Promise<InterpreterCase> {
    const existing = this.caseRequests.get(requestId)
    if (existing) return existing

    const generation = this.generation
    const request = this.dependencies.loadCase(requestId).then((caseData) => {
      if (generation !== this.generation) throw abortError()
      this.rememberCaseData(caseData)
      return caseData
    })
    this.caseRequests.set(requestId, request)
    void request.finally(() => {
      if (this.caseRequests.get(requestId) === request) {
        this.caseRequests.delete(requestId)
      }
    }).catch(() => undefined)
    return request
  }

  getCaseForViewer(requestId: string): Promise<InterpreterCase> {
    const key = this.createCaseKey(requestId)
    const cached = this.cachedEntries.get(key)
    if (cached?.kind === 'case') {
      this.touchCacheEntry(key, cached)
      return Promise.resolve(cached.caseData)
    }
    return this.getCase(requestId)
  }

  consumeCase(requestId: string): void {
    const key = this.createCaseKey(requestId)
    if (this.cachedEntries.get(key)?.kind === 'case') {
      this.removeCacheEntry(key)
    }
  }

  getInstanceFile(
    requestId: string,
    instanceId: string,
    viewerSessionToken?: string | null,
    signal?: AbortSignal,
    priority: DicomDownloadPriority = 'foreground',
    cachePriority?: CachePriority,
  ): Promise<Blob> {
    if (signal?.aborted) return Promise.reject(abortError())
    if (!this.scopeKey) {
      return this.dependencies.loadInstanceFile(
        requestId,
        instanceId,
        signal ?? new AbortController().signal,
        viewerSessionToken,
      )
    }

    const key = this.createMediaKey(requestId, instanceId)
    const cached = this.cachedEntries.get(key)
    if (cached?.kind === 'blob') {
      this.touchCacheEntry(key, cached)
      return this.withAbortSignal(Promise.resolve(cached.blob), signal)
    }

    let job = this.mediaJobs.get(key)
    if (job) {
      if (priority === 'foreground') job.priority = 'foreground'
      if (
        cachePriority === 'primary'
        || this.primaryInstanceIdsByRequest.get(requestId) === instanceId
      ) {
        job.cachePriority = 'primary'
      }
    } else {
      let resolveJob!: (blob: Blob) => void
      let rejectJob!: (error: unknown) => void
      const promise = new Promise<Blob>((resolve, reject) => {
        resolveJob = resolve
        rejectJob = reject
      })
      job = {
        key,
        requestId,
        instanceId,
        viewerSessionToken,
        priority,
        cachePriority: cachePriority
          ?? (this.primaryInstanceIdsByRequest.get(requestId) === instanceId ? 'primary' : 'secondary'),
        controller: new AbortController(),
        promise,
        resolve: resolveJob,
        reject: rejectJob,
        settled: false,
        state: 'queued',
        generation: this.generation,
      }
      this.mediaJobs.set(key, job)
      this.queuedMediaJobs.push(job)
    }

    this.pumpMediaQueue()
    return this.withAbortSignal(job.promise, signal)
  }

  prioritize(requestId: string): void {
    this.protectedRequestId = requestId
    if (this.activePriorityRequestId !== requestId) {
      if (!this.activePriorityRequestId) {
        this.priorityGate = new Promise<void>((resolve) => {
          this.releasePriorityGate = resolve
        })
      }
      this.activePriorityRequestId = requestId
    }
    this.pumpMediaQueue()
  }

  releasePriority(requestId: string): void {
    if (this.activePriorityRequestId !== requestId) return
    this.activePriorityRequestId = null
    const release = this.releasePriorityGate
    this.priorityGate = null
    this.releasePriorityGate = null
    release?.()
    this.pumpMediaQueue()
  }

  deactivate(requestId: string): void {
    if (this.protectedRequestId === requestId) this.protectedRequestId = null
    this.releasePriority(requestId)
  }

  startBackgroundQueue(requestIds: string[]): void {
    if (!this.scopeKey) return

    const uniqueRequestIds = [...new Set(requestIds)]
    this.backgroundRequestIds = uniqueRequestIds.filter(
      (requestId) =>
        !this.preloadedRequestIds.has(requestId)
        && requestId !== this.currentBackgroundRequestId,
    )
    void this.runBackgroundQueue()
  }

  clear(): void {
    this.resetState()
    this.scopeKey = ''
  }

  getCacheDiagnostics(): InterpreterMediaCacheDiagnostics {
    const requests = new Map<string, InterpreterMediaCacheDiagnostics['requests'][number]>()
    for (const [requestId, reportedMediaBytes] of this.reportedMediaBytesByRequest) {
      requests.set(requestId, {
        requestId,
        reportedMediaBytes,
        cachedBytes: 0,
        caseDetailsCached: false,
        caseDetailsBytes: 0,
        primaryMediaBytes: 0,
        secondaryMediaBytes: 0,
        primaryInstanceIds: [],
        secondaryInstanceIds: [],
      })
    }
    for (const entry of this.cachedEntries.values()) {
      let request = requests.get(entry.requestId)
      if (!request) {
        request = {
          requestId: entry.requestId,
          reportedMediaBytes: this.reportedMediaBytesByRequest.get(entry.requestId) ?? 0,
          cachedBytes: 0,
          caseDetailsCached: false,
          caseDetailsBytes: 0,
          primaryMediaBytes: 0,
          secondaryMediaBytes: 0,
          primaryInstanceIds: [],
          secondaryInstanceIds: [],
        }
        requests.set(entry.requestId, request)
      }
      request.cachedBytes += entry.bytes
      if (entry.kind === 'case') {
        request.caseDetailsCached = true
        request.caseDetailsBytes += entry.bytes
      } else if (entry.priority === 'primary') {
        request.primaryInstanceIds.push(entry.instanceId)
        request.primaryMediaBytes += entry.bytes
      } else {
        request.secondaryInstanceIds.push(entry.instanceId)
        request.secondaryMediaBytes += entry.bytes
      }
    }

    return {
      capacityBytes: this.maxCacheBytes,
      usedBytes: this.cachedBytes,
      entryCount: this.cachedEntries.size,
      requests: [...requests.values()],
    }
  }

  private resetState(): void {
    this.generation += 1
    this.caseRequests.clear()
    this.preloadedRequestIds.clear()
    this.backgroundRequestIds = []
    this.currentBackgroundRequestId = null
    this.backgroundWorkerRunning = false
    this.protectedRequestId = null
    this.activeDownloads = 0
    this.activeBackgroundDownloads = 0
    this.cachedEntries.clear()
    this.primaryInstanceIdsByRequest.clear()
    this.reportedMediaBytesByRequest.clear()
    this.cachedBytes = 0
    this.queuedMediaJobs.splice(0)
    for (const job of this.mediaJobs.values()) {
      job.controller.abort()
      this.rejectJob(job, abortError())
    }
    this.mediaJobs.clear()
    this.annotationLoadManager.clear()
    const release = this.releasePriorityGate
    this.priorityGate = null
    this.releasePriorityGate = null
    this.activePriorityRequestId = null
    release?.()
  }

  private async runBackgroundQueue(): Promise<void> {
    if (this.backgroundWorkerRunning || !this.scopeKey) return
    this.backgroundWorkerRunning = true
    const generation = this.generation

    try {
      while (generation === this.generation && this.backgroundRequestIds.length > 0) {
        await this.waitForPriority(generation)
        if (generation !== this.generation) return

        const requestId = this.backgroundRequestIds.shift()
        if (!requestId) continue
        if (this.preloadedRequestIds.has(requestId)) continue

        this.currentBackgroundRequestId = requestId
        const completed = await this.preloadRequest(requestId, generation)
        if (generation !== this.generation) return
        if (completed) this.preloadedRequestIds.add(requestId)
        this.currentBackgroundRequestId = null
      }
    } finally {
      if (generation === this.generation) {
        this.currentBackgroundRequestId = null
        this.backgroundWorkerRunning = false
        if (this.backgroundRequestIds.length > 0 && !this.activePriorityRequestId) {
          void this.runBackgroundQueue()
        }
      }
    }
  }

  private async waitForPriority(generation: number): Promise<void> {
    while (generation === this.generation && this.activePriorityRequestId) {
      const gate = this.priorityGate
      if (!gate) return
      await gate
    }
  }

  private async preloadRequest(requestId: string, generation: number): Promise<boolean> {
    try {
      const caseData = await this.getCase(requestId)
      if (generation !== this.generation) return false

      const allInstances = caseData.series.flatMap((series) => series.instances)
      if (allInstances.length === 0) return true

      const firstInstance = allInstances[0]
      const attempted = new Set<string>()
      const download = async (instanceId: string): Promise<void> => {
        if (generation !== this.generation) return
        if (attempted.has(instanceId)) return
        attempted.add(instanceId)
        try {
          await this.getInstanceFile(
            requestId,
            instanceId,
            caseData.viewerSessionToken,
            undefined,
            'background',
            instanceId === firstInstance.id ? 'primary' : undefined,
          )
        } catch (error) {
          if (generation === this.generation) {
            console.warn('[InterpreterMediaPreload] media download failed', {
              requestId,
              instanceId,
              error,
            })
          }
        }
      }

      await download(firstInstance.id)
      const firstInEachSeries = caseData.series
        .map((series) => series.instances[0]?.id)
        .filter((instanceId): instanceId is string => !!instanceId)
      await this.downloadInChunks(
        firstInEachSeries.filter((instanceId) => !attempted.has(instanceId)),
        download,
      )

      const remainingInstanceIds = allInstances
        .map((instance) => instance.id)
        .filter((instanceId) => !attempted.has(instanceId))
      await this.downloadInChunks(remainingInstanceIds, download)
      if (generation !== this.generation) return false

      try {
        await this.annotationLoadManager.preloadRequest(
          requestId,
          (signal) => this.dependencies.loadAnnotations(requestId, signal),
          (annotation) => ({
            instanceId: annotation.imagingInstanceId,
            frameNumber: annotation.frameNumber,
          }),
        )
      } catch (error) {
        if (generation === this.generation) {
          console.warn('[InterpreterMediaPreload] annotation batch preload failed', {
            requestId,
            error,
          })
        }
      }
      return true
    } catch (error) {
      if (generation === this.generation) {
        console.warn('[InterpreterMediaPreload] examination preload failed', {
          requestId,
          error,
        })
      }
      return false
    }
  }

  private async downloadInChunks(
    instanceIds: string[],
    download: (instanceId: string) => Promise<void>,
  ): Promise<void> {
    for (let index = 0; index < instanceIds.length; index += maxBackgroundDownloads) {
      await Promise.all(
        instanceIds.slice(index, index + maxBackgroundDownloads).map(download),
      )
    }
  }

  private pumpMediaQueue(): void {
    while (this.activeDownloads < maxConcurrentDownloads) {
      this.queuedMediaJobs.sort((left, right) => {
        const leftForeground = this.isForeground(left)
        const rightForeground = this.isForeground(right)
        return leftForeground === rightForeground ? 0 : leftForeground ? -1 : 1
      })

      const index = this.queuedMediaJobs.findIndex((job) =>
        this.isForeground(job)
        || (!this.activePriorityRequestId
          && this.activeBackgroundDownloads < maxBackgroundDownloads),
      )
      if (index < 0) return

      const [job] = this.queuedMediaJobs.splice(index, 1)
      if (!job || job.controller.signal.aborted || job.generation !== this.generation) {
        if (job) this.rejectJob(job, abortError())
        continue
      }

      job.state = 'active'
      this.activeDownloads += 1
      const isBackground = !this.isForeground(job)
      if (isBackground) this.activeBackgroundDownloads += 1
      void this.executeMediaJob(job, isBackground)
    }
  }

  private async executeMediaJob(job: MediaJob, isBackground: boolean): Promise<void> {
    try {
      const blob = await this.dependencies.loadInstanceFile(
        job.requestId,
        job.instanceId,
        job.controller.signal,
        job.viewerSessionToken,
      )
      if (job.controller.signal.aborted || job.generation !== this.generation) {
        throw abortError()
      }

      this.cacheBlob(job, blob)
      this.resolveJob(job, blob)
    } catch (error) {
      this.rejectJob(job, error)
    } finally {
      if (this.mediaJobs.get(job.key) === job) this.mediaJobs.delete(job.key)
      if (job.generation === this.generation) {
        this.activeDownloads -= 1
        if (isBackground) this.activeBackgroundDownloads -= 1
      }
      this.pumpMediaQueue()
    }
  }

  private isForeground(job: MediaJob): boolean {
    return job.priority === 'foreground' || job.requestId === this.activePriorityRequestId
  }

  private rememberCaseData(caseData: InterpreterCase): void {
    const instances = caseData.series.flatMap((series) => series.instances)
    const firstInstanceId = instances[0]?.id
    if (firstInstanceId) {
      this.primaryInstanceIdsByRequest.set(caseData.requestId, firstInstanceId)
    }
    this.reportedMediaBytesByRequest.set(
      caseData.requestId,
      instances.reduce((total, instance) => total + Math.max(0, instance.fileSizeBytes ?? 0), 0),
    )
    const serialized = JSON.stringify(caseData)
    const key = this.createCaseKey(caseData.requestId)
    this.storeCacheEntry(key, {
      kind: 'case',
      requestId: caseData.requestId,
      caseData,
      bytes: new TextEncoder().encode(serialized).byteLength,
      priority: 'primary',
    })
  }

  private cacheBlob(job: MediaJob, blob: Blob): void {
    this.storeCacheEntry(job.key, {
      kind: 'blob',
      requestId: job.requestId,
      instanceId: job.instanceId,
      blob,
      bytes: blob.size,
      priority: job.cachePriority,
    })
  }

  private storeCacheEntry(key: string, entry: CacheEntry): void {
    if (entry.bytes > this.maxCacheBytes || this.maxCacheEntries < 1) return
    this.removeCacheEntry(key)

    while (
      this.cachedBytes + entry.bytes > this.maxCacheBytes
      || this.cachedEntries.size + 1 > this.maxCacheEntries
    ) {
      const evictionKey = this.findEvictionCandidate(entry.priority)
      if (!evictionKey) return
      this.removeCacheEntry(evictionKey)
    }

    this.cachedEntries.set(key, entry)
    this.cachedBytes += entry.bytes
  }

  private findEvictionCandidate(incomingPriority: CachePriority): string | undefined {
    const entries = [...this.cachedEntries.entries()]
    const inactiveSecondary = entries.find(([, entry]) =>
      entry.priority === 'secondary' && entry.requestId !== this.protectedRequestId,
    )
    if (inactiveSecondary) return inactiveSecondary[0]
    if (incomingPriority === 'secondary') return undefined

    const inactivePrimary = entries.find(([, entry]) =>
      entry.priority === 'primary' && entry.requestId !== this.protectedRequestId,
    )
    if (inactivePrimary) return inactivePrimary[0]

    return entries.find(([, entry]) =>
      entry.priority === 'secondary',
    )?.[0] ?? entries.find(([, entry]) => entry.priority === 'primary')?.[0]
  }

  private touchCacheEntry(key: string, entry: CacheEntry): void {
    this.cachedEntries.delete(key)
    this.cachedEntries.set(key, entry)
  }

  private removeCacheEntry(key: string): void {
    const entry = this.cachedEntries.get(key)
    if (!entry) return
    this.cachedEntries.delete(key)
    this.cachedBytes -= entry.bytes
  }

  private createMediaKey(requestId: string, instanceId: string): string {
    return JSON.stringify([this.scopeKey, requestId, instanceId])
  }

  private createCaseKey(requestId: string): string {
    return JSON.stringify([this.scopeKey, requestId, 'case'])
  }

  private withAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise
    if (signal.aborted) return Promise.reject(abortError())

    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort)
        reject(abortError())
      }
      signal.addEventListener('abort', onAbort, { once: true })
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }

  private resolveJob(job: MediaJob, blob: Blob): void {
    if (job.settled) return
    job.settled = true
    job.resolve(blob)
  }

  private rejectJob(job: MediaJob, error: unknown): void {
    if (job.settled) return
    job.settled = true
    job.reject(error)
  }
}

let sharedInterpreterMediaPreloadManager: InterpreterMediaPreloadManager | null = null

export const getInterpreterMediaPreloadManager = (): InterpreterMediaPreloadManager => {
  if (!sharedInterpreterMediaPreloadManager) {
    sharedInterpreterMediaPreloadManager = new InterpreterMediaPreloadManager()
  }
  return sharedInterpreterMediaPreloadManager
}
