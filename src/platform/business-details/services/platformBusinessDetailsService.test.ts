import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ platformRequest: vi.fn() }))
vi.mock('@/platform/services/platformApiClient', () => ({ platformRequest: mocks.platformRequest }))

import { fetchPlatformBusinessDetails } from './platformBusinessDetailsService'

describe('fetchPlatformBusinessDetails', () => {
  it('retains the US Imaging plan label in tenant details', async () => {
    mocks.platformRequest.mockImplementation(async (path: string) => {
      if (path === '/api/platform/tenants/tenant-us-imaging') {
        return {
          tenantId: 'tenant-us-imaging',
          businessName: 'Ultrasound Clinic',
          status: 'Active',
          subscription: { plan: 'US Imaging', subscriptionStatus: 'Active' },
        }
      }
      if (path.endsWith('/users') || path.endsWith('/activity')) return []
      if (path.endsWith('/services')) return {}
      throw new Error(`Unexpected platform request: ${path}`)
    })

    const result = await fetchPlatformBusinessDetails('tenant-us-imaging')

    expect(result.data.plan).toBe('US Imaging')
  })
})
