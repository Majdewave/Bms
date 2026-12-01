// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./sessionManager', () => ({
  updateLastActivity: vi.fn(),
  isSessionExpired: vi.fn(() => false),
}))
vi.mock('./auth', () => ({ logout: vi.fn() }))
vi.mock('react-toastify', () => ({
  toast: { isActive: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/apiBaseUrl', () => ({
  getApiBaseUrl: () => 'https://api.test',
}))

import { ApiError } from './apiClient'
import {
  getInstanceAnnotations,
  getInstanceFile,
  getInterpretationRequests,
  saveInterpretationReport,
} from './interpreterPortal'

describe('getInterpretationRequests', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('returns an empty array as a valid empty result', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify([]), { status: 200 }))

    await expect(getInterpretationRequests()).resolves.toEqual([])
  })

  it('passes the Viewer cancellation signal through the authenticated file request', async () => {
    const controller = new AbortController()
    fetchMock.mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['DICOM']),
    })

    await getInstanceFile('request-1', 'instance-1', controller.signal, 'opaque-viewer-token')

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.test/api/interpreter/interpretation-requests/request-1/instances/instance-1/file',
      expect.objectContaining({
        method: 'GET',
        signal: controller.signal,
        headers: expect.objectContaining({
          'X-Clienta-Viewer-Session': 'opaque-viewer-token',
        }),
      }),
    )
  })

  it('passes the Viewer cancellation signal through interpreter annotation requests', async () => {
    const controller = new AbortController()
    fetchMock.mockResolvedValue(new Response(JSON.stringify([]), { status: 200 }))

    await getInstanceAnnotations('request-1', 'instance-1', 3, controller.signal)

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.test/api/interpreter/interpretation-requests/request-1/instances/instance-1/annotations?frameNumber=3',
      expect.objectContaining({ method: 'GET', signal: controller.signal }),
    )
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('X-Clienta-Viewer-Session')
  })

  it('saves rich report content together with its explicit format', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      id: 'report-1',
      content: '<table><tbody><tr><td>72</td></tr></tbody></table>',
      contentFormat: 'Html',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: null,
    }), { status: 200 }))

    await saveInterpretationReport(
      'request-1',
      '<table><tbody><tr><td>72</td></tr></tbody></table>',
      'Html',
    )

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.test/api/interpreter/interpretation-requests/request-1/report',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          content: '<table><tbody><tr><td>72</td></tr></tbody></table>',
          contentFormat: 'Html',
        }),
      }),
    )
  })

  it('returns an array response for the normal queue', async () => {
    const request = {
      id: 'request-1',
      imagingOrderId: 'order-1',
      imagingStudyId: 'study-1',
      accessionNumber: 'DX-1001',
      modality: 'DX',
      clientId: 'client-1',
      clientDisplayName: 'Alex Cohen',
      status: 'Pending',
      requestedAt: '2026-03-20T10:00:00Z',
      startedAt: null,
      completedAt: null,
    }
    fetchMock.mockResolvedValue(new Response(JSON.stringify([request]), { status: 200 }))

    await expect(getInterpretationRequests()).resolves.toEqual([request])
  })

  it('rejects a forbidden sentinel with its 403 status and response code', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: 'medical_imaging_unavailable' }), { status: 403 }),
    )

    const error = await getInterpretationRequests().catch(caught => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 403,
      response: { forbidden: true, error: 'medical_imaging_unavailable' },
    })
  })

  it('rejects unexpected non-array success payloads rather than returning them as requests', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ requests: [] }), { status: 200 }))

    await expect(getInterpretationRequests()).rejects.toMatchObject({
      name: 'ApiError',
      status: 502,
    })
  })
})
