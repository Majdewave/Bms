// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { unzipSync } from 'fflate'
import type { ImagingInstanceDetail, ImagingSeriesDetail, ImagingStudyHierarchy } from '@/api/imaging'
const mocks = vi.hoisted(() => ({
  getInstanceFileBlob: vi.fn(),
  ensureCornerstoneReady: vi.fn(),
  detectDicomFrameCount: vi.fn(),
}))
vi.mock('@/api/imaging', () => ({ getInstanceFileBlob: mocks.getInstanceFileBlob }))
vi.mock('./DicomViewer', () => ({
  ensureCornerstoneReady: mocks.ensureCornerstoneReady,
  detectDicomFrameCount: mocks.detectDicomFrameCount,
}))

import { createStudyImageDownload } from './studyImageDownload'

const png = () => new Blob([
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]),
], { type: 'image/png' })

const makeInstance = (id: string): ImagingInstanceDetail => ({
  id,
  sopInstanceUID: `sop-${id}`,
  sopClassUID: '1.2.3',
  instanceNumber: 1,
  storageStatus: 'LocalAndS3',
  receivedAt: '2026-01-01T00:00:00Z',
})

const makeSeries = (id: string, instances: ImagingInstanceDetail[]): ImagingSeriesDetail => ({
  id,
  seriesInstanceUID: `series-${id}`,
  modality: 'US',
  seriesNumber: 1,
  seriesDescription: 'Ultrasound',
  createdAt: '2026-01-01T00:00:00Z',
  instances,
})

const makeStudy = (series: ImagingSeriesDetail[]): ImagingStudyHierarchy => ({
  id: 'study-1',
  accessionNumber: 'ACC-123',
  studyInstanceUID: 'study-uid',
  modality: 'US',
  status: 'Completed',
  receivedAt: '2026-01-01T00:00:00Z',
  storageStatus: 'LocalAndS3',
  createdAt: '2026-01-01T00:00:00Z',
  series,
})

const makeCornerstoneRuntime = () => {
  const viewport = {
    setStack: vi.fn().mockResolvedValue(undefined),
    resetCamera: vi.fn(),
    render: vi.fn(),
  }
  const engine = {
    enableElement: vi.fn(({ element }: { element: HTMLElement }) => {
      const canvas = document.createElement('canvas')
      canvas.width = 1024
      canvas.height = 1024
      Object.defineProperty(canvas, 'toBlob', {
        value: (callback: BlobCallback) => callback(png()),
      })
      element.appendChild(canvas)
    }),
    getViewport: vi.fn(() => viewport),
    render: vi.fn(),
    destroy: vi.fn(),
  }
  const loader = {
    wadouri: {
      fileManager: {
        add: vi.fn(() => 'dicomfile:1'),
        remove: vi.fn(),
      },
    },
  }
  mocks.ensureCornerstoneReady.mockResolvedValue({
    core: {
      RenderingEngine: vi.fn(() => engine),
      Enums: { ViewportType: { STACK: 'stack' } },
    },
    loader,
  })
  return { engine, loader, viewport }
}

describe('study image download', () => {
  afterEach(() => vi.unstubAllGlobals())

  beforeEach(() => {
    vi.clearAllMocks()
    makeCornerstoneRuntime()
    mocks.getInstanceFileBlob.mockResolvedValue(new Blob(['raw DICOM'], { type: 'application/dicom' }))
    mocks.detectDicomFrameCount.mockResolvedValue(1)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
  })

  it('downloads one rendered image directly as PNG', async () => {
    const renderInstance = vi.fn().mockResolvedValue([png()])
    const result = await createStudyImageDownload(
      makeStudy([makeSeries('series-1', [makeInstance('instance-1')])]),
      renderInstance,
    )

    expect(result.fileName).toBe('imaging-study-ACC-123.png')
    expect(result.blob.type).toBe('image/png')
    expect(new Uint8Array(await result.blob.slice(0, 8).arrayBuffer())).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
    expect(renderInstance).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'instance-1' }),
      undefined,
    )
  })

  it('zips multiple rendered images into PNG-only entries with no DICOM files', async () => {
    const renderInstance = vi.fn()
      .mockResolvedValueOnce([png()])
      .mockResolvedValueOnce([png()])
    const result = await createStudyImageDownload(
      makeStudy([makeSeries('series-1', [makeInstance('instance-1'), makeInstance('instance-2')])]),
      renderInstance,
    )

    expect(result.fileName).toBe('imaging-study-ACC-123.zip')
    expect(result.blob.type).toBe('application/zip')
    const entries = unzipSync(new Uint8Array(await result.blob.arrayBuffer()))
    const paths = Object.keys(entries).sort()
    expect(paths).toEqual(['Series-0/image-001.png', 'Series-0/image-002.png'])
    expect(paths.some(path => path.toLowerCase().endsWith('.dcm'))).toBe(false)
    for (const path of paths) {
      expect(entries[path].slice(0, 8)).toEqual(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      )
    }
  })

  it('uses the viewer instance retrieval and renders every multiframe image as PNG', async () => {
    mocks.detectDicomFrameCount.mockResolvedValue(2)
    const study = {
      ...makeStudy([makeSeries('series-1', [makeInstance('instance-1')])]),
      viewerSessionToken: 'opaque-session-token',
    }
    const result = await createStudyImageDownload(
      study,
    )

    expect(mocks.getInstanceFileBlob).toHaveBeenCalledWith(
      'instance-1',
      undefined,
      'opaque-session-token',
    )
    expect(result.fileName).toBe('imaging-study-ACC-123.zip')
    const entries = unzipSync(new Uint8Array(await result.blob.arrayBuffer()))
    expect(Object.keys(entries).sort()).toEqual([
      'Series-0/image-001-frame-001.png',
      'Series-0/image-001-frame-002.png',
    ])
    expect(Object.keys(entries).some(path => path.toLowerCase().endsWith('.dcm'))).toBe(false)
  })

  it('rejects rendered output that is not PNG', async () => {
    await expect(createStudyImageDownload(
      makeStudy([makeSeries('series-1', [makeInstance('instance-1')])]),
      vi.fn().mockResolvedValue([new Blob(['raw DICOM'], { type: 'application/dicom' })]),
    )).rejects.toThrow('The rendered study image was not a PNG.')
  })
})
