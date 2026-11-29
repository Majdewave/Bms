import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('./apiClient', () => ({ get: mocks.get }))

import { getInterpretationOverview } from './interpretationOverview'

describe('interpretation overview API', () => {
  afterEach(() => vi.clearAllMocks())

  it('serializes combined filters and paging into the overview request', async () => {
    mocks.get.mockResolvedValue({
      summary: { totalExams: 0, notSentCount: 0, pendingCount: 0, completedCount: 0 },
      items: [],
      pagination: { page: 2, pageSize: 50, totalCount: 0 },
    })

    await getInterpretationOverview({
      period: 'custom',
      fromDate: '2026-03-01',
      toDate: '2026-03-08',
      clientName: 'Alex Smith',
      clientIdNumber: '123456789',
      accessionNumber: 'ACC/42',
      status: 'Pending',
      modality: 'US',
      interpreterId: 'interpreter-1',
      page: 2,
      pageSize: 50,
    })

    const requestUrl = mocks.get.mock.calls[0][0] as string
    const params = new URLSearchParams(requestUrl.split('?')[1])
    expect(requestUrl.startsWith('/api/imaging/interpretation-overview?')).toBe(true)
    expect(Object.fromEntries(params.entries())).toEqual({
      period: 'custom',
      fromDate: '2026-03-01',
      toDate: '2026-03-08',
      clientName: 'Alex Smith',
      clientIdNumber: '123456789',
      accessionNumber: 'ACC/42',
      status: 'Pending',
      modality: 'US',
      interpreterId: 'interpreter-1',
      page: '2',
      pageSize: '50',
    })
  })

  it('rejects a forbidden or malformed success-shaped response', async () => {
    mocks.get.mockResolvedValue({ forbidden: true })

    await expect(getInterpretationOverview({
      period: 'today',
      page: 1,
      pageSize: 25,
    })).rejects.toThrow('Invalid interpretation overview response')
  })
})
