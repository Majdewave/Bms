// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  useAuth: vi.fn(),
}))

vi.mock('@/api/apiClient', () => ({ get: mocks.get }))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: mocks.useAuth }))

import { FeatureProvider, useFeatures } from './FeatureContext'

const featureResponse = (medicalImagingEnabled: boolean) => ({
  reportsEnabled: true,
  invoicesEnabled: false,
  quotesEnabled: false,
  prescriptionsEnabled: false,
  drugsEnabled: false,
  beforeAfterPhotosEnabled: false,
  visitSummariesEnabled: false,
  teamChatEnabled: false,
  queueDisplayEnabled: false,
  whatsAppEnabled: false,
  notDocumentedEnabled: false,
  medicalImagingEnabled,
})

function FeatureState() {
  const { features, loading } = useFeatures()
  return (
    <div>
      <span>{loading ? 'loading' : 'ready'}</span>
      <span>{features ? String(features.medicalImagingEnabled) : 'no features'}</span>
    </div>
  )
}

describe('FeatureProvider tenant cache', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    localStorage.clear()
  })

  it('reloads capabilities when the same global user selects another tenant and ignores stale responses', async () => {
    let resolveTenantA!: (value: ReturnType<typeof featureResponse>) => void
    let resolveTenantB!: (value: ReturnType<typeof featureResponse>) => void
    mocks.get
      .mockReturnValueOnce(new Promise((resolve) => { resolveTenantA = resolve }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveTenantB = resolve }))
    mocks.useAuth.mockReturnValue({
      user: { id: 'same-user', businessId: 'tenant-a' },
      loading: false,
    })

    const { rerender } = render(
      <FeatureProvider><FeatureState /></FeatureProvider>,
    )
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1))

    mocks.useAuth.mockReturnValue({
      user: { id: 'same-user', businessId: 'tenant-b' },
      loading: false,
    })
    rerender(<FeatureProvider><FeatureState /></FeatureProvider>)
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2))
    expect(screen.getByText('no features')).toBeInTheDocument()

    await act(async () => resolveTenantA(featureResponse(false)))
    expect(screen.getByText('no features')).toBeInTheDocument()
    expect(screen.getByText('loading')).toBeInTheDocument()

    await act(async () => resolveTenantB(featureResponse(true)))
    expect(await screen.findByText('true')).toBeInTheDocument()
    expect(screen.getByText('ready')).toBeInTheDocument()
  })
})
