// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ get: vi.fn(), getBlob: vi.fn(), fetch: vi.fn() }))
vi.mock('./apiClient', () => ({ get: mocks.get, getBlob: mocks.getBlob }))

import { exportStudyMedia, getImagingAnnotations, getInstanceFileBlob } from './imaging'

describe('imaging media export', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.get.mockResolvedValue([])
    mocks.getBlob.mockResolvedValue(new Blob())
    mocks.fetch.mockResolvedValue({
      ok: true,
      blob: vi.fn().mockResolvedValue(new Blob(['DICOM'], { type: 'application/dicom' })),
    })
    vi.stubGlobal('fetch', mocks.fetch)
  })

  afterEach(() => vi.unstubAllGlobals())

  it('retrieves renderable instances from the viewer file endpoint', async () => {
    await getInstanceFileBlob('instance-1')

    expect(mocks.fetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/imaging\/instances\/instance-1\/file$/),
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('passes the Viewer cancellation signal to the instance file request', async () => {
    const controller = new AbortController()
    await getInstanceFileBlob('instance-1', controller.signal)

    expect(mocks.fetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/imaging\/instances\/instance-1\/file$/),
      expect.objectContaining({ signal: controller.signal }),
    )
  })

  it('sends the Client Viewer session token with instance file requests', async () => {
    await getInstanceFileBlob('instance-1', undefined, 'opaque-session-token')

    expect(mocks.fetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/imaging\/instances\/instance-1\/file$/),
      expect.objectContaining({
        headers: expect.objectContaining({
          'X-Clienta-Viewer-Session': 'opaque-session-token',
        }),
      }),
    )
  })

  it('passes the Viewer cancellation signal to annotation requests', async () => {
    const controller = new AbortController()
    await getImagingAnnotations('instance-1', 3, controller.signal)

    expect(mocks.get).toHaveBeenCalledWith(
      '/api/imaging/instances/instance-1/annotations?frameNumber=3',
      { signal: controller.signal },
    )
  })

  it('keeps CD/USB export on its existing medical media endpoint', async () => {
    await exportStudyMedia('study-1')

    expect(mocks.getBlob).toHaveBeenCalledWith('/api/imaging/studies/study-1/export-media')
  })
})
