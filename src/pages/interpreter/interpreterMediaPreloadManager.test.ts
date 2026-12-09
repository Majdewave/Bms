import { describe, expect, it, vi } from 'vitest'
import type { InterpreterCase } from '@/api/interpreterPortal'
import { InterpreterMediaPreloadManager } from './interpreterMediaPreloadManager'

const createCase = (requestId: string): InterpreterCase => ({
  requestId,
  status: 'Pending',
  requestedAt: '2026-12-01T10:00:00.000Z',
  startedAt: null,
  completedAt: null,
  clientId: `client-${requestId}`,
  clientDisplayName: `Patient ${requestId}`,
  imagingOrderId: `order-${requestId}`,
  accessionNumber: `accession-${requestId}`,
  modality: 'DX',
  scheduledStartTime: '2026-12-01T10:00:00.000Z',
  referringDoctorName: null,
  technicianNotes: null,
  imagingStudyId: `study-${requestId}`,
  studyInstanceUID: `study-uid-${requestId}`,
  studyStatus: 'Completed',
  receivedAt: '2026-12-01T10:00:00.000Z',
  referral: null,
  series: [
    {
      id: `series-a-${requestId}`,
      seriesInstanceUID: `series-uid-a-${requestId}`,
      modality: 'DX',
      seriesNumber: 1,
      seriesDescription: null,
      instances: [
        {
          id: `first-${requestId}`,
          sopInstanceUID: `sop-first-${requestId}`,
          sopClassUID: 'class',
          instanceNumber: 1,
          fileSizeBytes: 10,
        },
        {
          id: `second-${requestId}`,
          sopInstanceUID: `sop-second-${requestId}`,
          sopClassUID: 'class',
          instanceNumber: 2,
          fileSizeBytes: 10,
        },
      ],
    },
    {
      id: `series-b-${requestId}`,
      seriesInstanceUID: `series-uid-b-${requestId}`,
      modality: 'DX',
      seriesNumber: 2,
      seriesDescription: null,
      instances: [
        {
          id: `third-${requestId}`,
          sopInstanceUID: `sop-third-${requestId}`,
          sopClassUID: 'class',
          instanceNumber: 3,
          fileSizeBytes: 10,
        },
      ],
    },
  ],
  report: null,
  hasFinalPdf: false,
})

describe('InterpreterMediaPreloadManager', () => {
  it('shares in-flight media and clears it when the account scope changes', async () => {
    let resolveFile!: (blob: Blob) => void
    const dependencies = {
      loadCase: vi.fn(async () => createCase('request-a')),
      loadInstanceFile: vi.fn(() => new Promise<Blob>((resolve) => {
        resolveFile = resolve
      })),
      loadAnnotations: vi.fn(async () => []),
    }
    const manager = new InterpreterMediaPreloadManager(dependencies)
    manager.setScope('user-a', 'tenant-a')

    const first = manager.getInstanceFile('request-a', 'instance-a', 'viewer-token')
    const second = manager.getInstanceFile('request-a', 'instance-a', 'viewer-token')
    expect(dependencies.loadInstanceFile).toHaveBeenCalledTimes(1)

    const blob = new Blob(['dicom'])
    resolveFile(blob)
    await expect(first).resolves.toBe(blob)
    await expect(second).resolves.toBe(blob)

    manager.setScope('user-b', 'tenant-a')
    const third = manager.getInstanceFile('request-a', 'instance-a', 'viewer-token')
    const refreshedBlob = new Blob(['fresh'])
    resolveFile(refreshedBlob)
    await expect(third).resolves.toBe(refreshedBlob)
    expect(dependencies.loadInstanceFile).toHaveBeenCalledTimes(2)
  })

  it('loads each new examination in order, starting with its first image and annotations last', async () => {
    const calls: string[] = []
    const dependencies = {
      loadCase: vi.fn(async (requestId: string) => {
        calls.push(`case:${requestId}`)
        return createCase(requestId)
      }),
      loadInstanceFile: vi.fn(async (requestId: string, instanceId: string) => {
        calls.push(`file:${requestId}:${instanceId}`)
        return new Blob([instanceId])
      }),
      loadAnnotations: vi.fn(async (requestId: string) => {
        calls.push(`annotations:${requestId}`)
        return []
      }),
    }
    const manager = new InterpreterMediaPreloadManager(dependencies)
    manager.setScope('user-a', 'tenant-a')

    manager.startBackgroundQueue(['new-first', 'new-second'])
    await vi.waitFor(() => expect(calls).toContain('annotations:new-second'))

    expect(calls.indexOf('file:new-first:first-new-first'))
      .toBeLessThan(calls.indexOf('file:new-first:third-new-first'))
    expect(calls.indexOf('file:new-first:second-new-first'))
      .toBeLessThan(calls.indexOf('annotations:new-first'))
    expect(calls.indexOf('annotations:new-first'))
      .toBeLessThan(calls.indexOf('case:new-second'))
  })

  it('pauses subsequent background requests while a selected examination has priority', async () => {
    let resolveBackgroundFile!: (blob: Blob) => void
    const calls: string[] = []
    const dependencies = {
      loadCase: vi.fn(async (requestId: string) => {
        calls.push(`case:${requestId}`)
        return createCase(requestId)
      }),
      loadInstanceFile: vi.fn((requestId: string, instanceId: string) => {
        calls.push(`file:${requestId}:${instanceId}`)
        if (requestId === 'new-first' && instanceId === 'first-new-first') {
          return new Promise<Blob>((resolve) => {
            resolveBackgroundFile = resolve
          })
        }
        return Promise.resolve(new Blob([instanceId]))
      }),
      loadAnnotations: vi.fn(async () => []),
    }
    const manager = new InterpreterMediaPreloadManager(dependencies)
    manager.setScope('user-a', 'tenant-a')
    manager.startBackgroundQueue(['new-first', 'new-second'])
    await vi.waitFor(() => expect(calls).toContain('file:new-first:first-new-first'))

    manager.prioritize('selected')
    await manager.getInstanceFile('selected', 'selected-first', 'token', undefined, 'foreground')
    expect(calls).not.toContain('case:new-second')

    manager.releasePriority('selected')
    resolveBackgroundFile(new Blob(['first']))
    await vi.waitFor(() => expect(calls).toContain('case:new-second'))
  })

  it('keeps every examination first image ahead of secondary media within the cache budget', async () => {
    const requestIds = ['req-a', 'req-b', 'req-c']
    const caseDataSizes = requestIds.map((requestId) =>
      new TextEncoder().encode(JSON.stringify(createCase(requestId))).byteLength,
    )
    const firstImageBytes = 1024
    const cacheBudget = Math.max(...caseDataSizes) * requestIds.length
      + firstImageBytes * requestIds.length
      + 128
    const loadInstanceFile = vi.fn(async (_requestId: string, instanceId: string) => {
      const size = instanceId.startsWith('first-') ? firstImageBytes : 4096
      return new Blob([new Uint8Array(size)])
    })
    const dependencies = {
      loadCase: vi.fn(async (requestId: string) => createCase(requestId)),
      loadInstanceFile,
      loadAnnotations: vi.fn(async () => []),
    }
    const manager = new InterpreterMediaPreloadManager(dependencies, {
      maxCacheBytes: cacheBudget,
    })
    manager.setScope('user-a', 'tenant-a')

    manager.startBackgroundQueue(requestIds)
    await vi.waitFor(() => expect(dependencies.loadAnnotations).toHaveBeenCalledWith('req-c', expect.anything()))

    const diagnostics = manager.getCacheDiagnostics()
    expect(diagnostics.usedBytes).toBeLessThanOrEqual(cacheBudget)
    expect(diagnostics.requests.map((request) => request.primaryInstanceIds)).toEqual([
      ['first-req-a'],
      ['first-req-b'],
      ['first-req-c'],
    ])
    expect(diagnostics.requests.every((request) => request.caseDetailsCached)).toBe(true)
    expect(diagnostics.requests.every((request) => request.primaryMediaBytes === firstImageBytes)).toBe(true)
    expect(diagnostics.requests.every((request) => request.secondaryInstanceIds.length === 0)).toBe(true)

    const fileRequestCount = loadInstanceFile.mock.calls.length
    const cachedFirstImage = await manager.getInstanceFile('req-b', 'first-req-b', 'token')
    expect(cachedFirstImage.size).toBe(firstImageBytes)
    expect(loadInstanceFile).toHaveBeenCalledTimes(fileRequestCount)

    const viewerCase = await manager.getCaseForViewer('req-b')
    expect(viewerCase.requestId).toBe('req-b')
    manager.consumeCase('req-b')
    expect(manager.getCacheDiagnostics().requests.find((request) => request.requestId === 'req-b')?.caseDetailsCached)
      .toBe(false)

    manager.startBackgroundQueue(requestIds)
    await Promise.resolve()
    expect(loadInstanceFile).toHaveBeenCalledTimes(fileRequestCount)
  })

  it('reuses the first file of an examination that exceeds its cache budget and fetches only a missing file', async () => {
    const requestId = 'large-study'
    const caseDataBytes = new TextEncoder().encode(JSON.stringify(createCase(requestId))).byteLength
    const firstImageBytes = 1024
    const cacheBudget = caseDataBytes + firstImageBytes + 128
    const loadInstanceFile = vi.fn(async (_id: string, instanceId: string) => {
      const size = instanceId.startsWith('first-') ? firstImageBytes : 4096
      return new Blob([new Uint8Array(size)])
    })
    const dependencies = {
      loadCase: vi.fn(async () => createCase(requestId)),
      loadInstanceFile,
      loadAnnotations: vi.fn(async () => []),
    }
    const manager = new InterpreterMediaPreloadManager(dependencies, {
      maxCacheBytes: cacheBudget,
    })
    manager.setScope('user-a', 'tenant-a')

    manager.startBackgroundQueue([requestId])
    await vi.waitFor(() => expect(dependencies.loadAnnotations).toHaveBeenCalled())

    const fileRequestCount = loadInstanceFile.mock.calls.length
    expect(manager.getCacheDiagnostics().requests[0].primaryInstanceIds)
      .toEqual(['first-large-study'])
    expect(manager.getCacheDiagnostics().requests[0].reportedMediaBytes).toBe(30)

    await manager.getInstanceFile(requestId, 'first-large-study', 'token')
    expect(loadInstanceFile).toHaveBeenCalledTimes(fileRequestCount)

    await manager.getInstanceFile(requestId, 'second-large-study', 'token')
    expect(loadInstanceFile).toHaveBeenCalledTimes(fileRequestCount + 1)
    expect(manager.getCacheDiagnostics().requests[0].primaryInstanceIds)
      .toEqual(['first-large-study'])
    expect(manager.getCacheDiagnostics().requests[0].secondaryInstanceIds).toEqual([])
  })
})
