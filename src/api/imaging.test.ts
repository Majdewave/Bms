// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getBlob: vi.fn(), fetch: vi.fn() }))
vi.mock('./apiClient', () => ({ getBlob: mocks.getBlob }))

import { exportStudyMedia, getInstanceFileBlob } from './imaging'

describe('imaging media export', () => {
  beforeEach(() => {
    vi.clearAllMocks()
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

  it('keeps CD/USB export on its existing medical media endpoint', async () => {
    await exportStudyMedia('study-1')

    expect(mocks.getBlob).toHaveBeenCalledWith('/api/imaging/studies/study-1/export-media')
  })
})
