// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getMock, postMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
}))

vi.mock('./apiClient', () => ({
  get: getMock,
  post: postMock,
}))

import { login, selectMembership } from './auth'

describe('membership login API', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps the selection ticket in memory and does not persist it as an application token', async () => {
    localStorage.setItem('token', 'previous-tenant-jwt')
    localStorage.setItem('tenantId', 'previous-tenant')
    const challenge = {
      selectionRequired: true as const,
      selectionToken: 'short-lived-selection-ticket',
      expiresAtUtc: '2026-03-20T12:03:00Z',
      memberships: [{ id: 'membership-1', tenantName: 'Clinic A', roleLabel: 'Doctor', role: 'Staff' }],
    }
    postMock.mockResolvedValue(challenge)

    await expect(login({ email: 'doctor@example.com', password: 'secret' })).resolves.toEqual(challenge)

    expect(localStorage.getItem('token')).toBeNull()
    expect(localStorage.getItem('tenantId')).toBeNull()
    expect(getMock).not.toHaveBeenCalled()
  })

  it('stores the normal token only after membership selection succeeds', async () => {
    postMock.mockResolvedValue({
      token: 'tenant-scoped-jwt',
      user: { id: 'user-1', email: 'doctor@example.com', name: 'Doctor', role: 'staff' },
    })
    getMock.mockResolvedValue({
      id: 'user-1',
      email: 'doctor@example.com',
      name: 'Doctor',
      role: 'staff',
      businessId: 'tenant-b',
    })

    await expect(selectMembership('selection-ticket', 'membership-b')).resolves.toMatchObject({
      token: 'tenant-scoped-jwt',
      user: { businessId: 'tenant-b' },
    })

    expect(postMock).toHaveBeenCalledWith('/api/auth/login/select-membership', {
      selectionToken: 'selection-ticket',
      membershipId: 'membership-b',
    })
    expect(localStorage.getItem('token')).toBe('tenant-scoped-jwt')
  })
})
