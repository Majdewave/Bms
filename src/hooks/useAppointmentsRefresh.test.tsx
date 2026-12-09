// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'

const mocks = vi.hoisted(() => ({
  getAppointments: vi.fn(),
}))

vi.mock('@/api/appointmentsService', () => ({
  appointmentsService: { getAppointments: mocks.getAppointments },
}))

import type { Appointment } from '@/api/appointmentsService'
import { useAppointmentsRefresh } from './useAppointmentsRefresh'

const appointment = (id: string): Appointment => ({
  id,
  clientId: `client-${id}`,
  clientName: `Client ${id}`,
  startTime: '2026-12-01T10:00:00Z',
  endTime: '2026-12-01T10:30:00Z',
  status: 'Scheduled',
  isDocumented: true,
})

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

const renderRefresh = () =>
  renderHook(() => {
    const [appointments, setAppointments] = useState<Appointment[]>([])
    return {
      appointments,
      ...useAppointmentsRefresh(setAppointments),
    }
  })

describe('useAppointmentsRefresh', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('keeps the initial loader distinct from nonblocking background refreshes', async () => {
    const initialResponse = deferred<{ forbidden: boolean; data: Appointment[] }>()
    mocks.getAppointments.mockReturnValueOnce(initialResponse.promise)
    const { result } = renderRefresh()

    let initialLoad!: Promise<void>
    act(() => {
      initialLoad = result.current.loadData(true)
    })
    expect(result.current.initialLoading).toBe(true)
    expect(result.current.backgroundRefreshing).toBe(false)

    await act(async () => {
      initialResponse.resolve({ forbidden: false, data: [appointment('initial')] })
      await initialLoad
    })
    expect(result.current.initialLoading).toBe(false)
    expect(result.current.appointments[0].id).toBe('initial')

    const backgroundResponse = deferred<{ forbidden: boolean; data: Appointment[] }>()
    mocks.getAppointments.mockReturnValueOnce(backgroundResponse.promise)
    let backgroundLoad!: Promise<void>
    act(() => {
      backgroundLoad = result.current.loadData()
    })

    expect(result.current.initialLoading).toBe(false)
    expect(result.current.backgroundRefreshing).toBe(true)
    expect(result.current.appointments[0].id).toBe('initial')

    await act(async () => {
      backgroundResponse.resolve({ forbidden: false, data: [appointment('background')] })
      await backgroundLoad
    })
    expect(result.current.initialLoading).toBe(false)
    expect(result.current.backgroundRefreshing).toBe(false)
    expect(result.current.appointments[0].id).toBe('background')
  })

  it('coalesces overlapping refresh requests into one follow-up GET', async () => {
    mocks.getAppointments.mockResolvedValueOnce({
      forbidden: false,
      data: [appointment('initial')],
    })
    const { result } = renderRefresh()
    await act(async () => {
      await result.current.loadData(true)
    })

    const firstBackgroundResponse = deferred<{ forbidden: boolean; data: Appointment[] }>()
    const followUpResponse = deferred<{ forbidden: boolean; data: Appointment[] }>()
    mocks.getAppointments
      .mockReturnValueOnce(firstBackgroundResponse.promise)
      .mockReturnValueOnce(followUpResponse.promise)

    let refreshPromise!: Promise<void>
    act(() => {
      refreshPromise = result.current.loadData()
    })
    act(() => {
      void result.current.loadData()
      void result.current.loadData()
    })
    expect(mocks.getAppointments).toHaveBeenCalledTimes(2)
    expect(result.current.backgroundRefreshing).toBe(true)
    expect(result.current.appointments[0].id).toBe('initial')

    await act(async () => {
      firstBackgroundResponse.resolve({ forbidden: false, data: [appointment('first')] })
      await firstBackgroundResponse.promise
    })
    await waitFor(() => expect(mocks.getAppointments).toHaveBeenCalledTimes(3))
    expect(result.current.backgroundRefreshing).toBe(true)

    await act(async () => {
      followUpResponse.resolve({ forbidden: false, data: [appointment('latest')] })
      await refreshPromise
    })
    expect(result.current.appointments[0].id).toBe('latest')
    expect(result.current.backgroundRefreshing).toBe(false)
  })
})
