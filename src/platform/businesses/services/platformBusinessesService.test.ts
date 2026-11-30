import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ platformRequest: vi.fn() }))
vi.mock('@/platform/services/platformApiClient', () => ({ platformRequest: mocks.platformRequest }))

import { fetchPlatformBusinesses } from './platformBusinessesService'

describe('fetchPlatformBusinesses', () => {
  it('passes the US Imaging plan filter and preserves the returned plan label', async () => {
    mocks.platformRequest.mockResolvedValue({
      items: [{
        tenantId: 'tenant-us-imaging',
        name: 'Ultrasound Clinic',
        productType: 'Clinic',
        plan: 'US Imaging',
        subscriptionStatus: 'Active',
        approvalStatus: 'Approved',
        createdAt: '2026-01-01T00:00:00Z',
        submittedDocuments: {},
      }],
      total: 1,
      page: 1,
      pageSize: 20,
    })

    const result = await fetchPlatformBusinesses({
      page: 1,
      pageSize: 20,
      searchName: '',
      searchOwner: '',
      registrationDate: 'all',
      businessType: 'all',
      status: 'all',
      plan: 'US Imaging',
      trial: 'all',
      sort: 'newest',
    })

    expect(mocks.platformRequest).toHaveBeenCalledWith(
      expect.stringContaining('plan=US+Imaging'),
      expect.objectContaining({ method: 'GET' }),
    )
    expect(result.items[0].plan).toBe('US Imaging')
  })
})
