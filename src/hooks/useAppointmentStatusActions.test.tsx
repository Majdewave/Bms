// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'

const mocks = vi.hoisted(() => ({
  getAppointments: vi.fn(),
  updateAppointment: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('@/api/appointmentsService', () => ({
  appointmentsService: {
    getAppointments: mocks.getAppointments,
    updateAppointment: mocks.updateAppointment,
  },
}))
vi.mock('react-toastify', () => ({
  toast: { error: mocks.toastError },
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

import type { Appointment } from '@/api/appointmentsService'
import { useAppointmentStatusActions } from './useAppointmentStatusActions'

const appointment = (id: string, status: string): Appointment => ({
  id,
  clientId: `client-${id}`,
  clientName: `Client ${id}`,
  startTime: '2026-12-01T10:00:00Z',
  endTime: '2026-12-01T10:30:00Z',
  status,
  isDocumented: true,
})

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

const renderStatusActions = (initialAppointments: Appointment[]) =>
  renderHook(() => {
    const [appointments, setAppointments] = useState(initialAppointments)
    return {
      appointments,
      ...useAppointmentStatusActions(appointments, setAppointments),
    }
  })

describe('useAppointmentStatusActions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('locks only the affected appointment immediately and applies the returned DTO', async () => {
    const current = appointment('one', 'Scheduled')
    const other = appointment('two', 'Scheduled')
    const response = deferred<Appointment>()
    mocks.updateAppointment.mockReturnValue(response.promise)
    const { result } = renderStatusActions([current, other])

    let updatePromise!: Promise<void>
    act(() => {
      updatePromise = result.current.updateStatus('one', 'Waiting', 'arrived')
    })

    expect(result.current.isActionPending('one', 'arrived')).toBe(true)
    expect(result.current.isAppointmentPending('one')).toBe(true)
    expect(result.current.isAppointmentPending('two')).toBe(false)
    expect(mocks.updateAppointment).toHaveBeenCalledWith('one', { status: 'Waiting' })

    act(() => {
      void result.current.updateStatus('one', 'Waiting', 'arrived')
    })
    expect(mocks.updateAppointment).toHaveBeenCalledTimes(1)

    await act(async () => {
      response.resolve({ ...current, status: 'Waiting', queueNumber: 4 })
      await updatePromise
    })

    expect(result.current.appointments[0]).toMatchObject({ id: 'one', status: 'Waiting', queueNumber: 4 })
    expect(result.current.appointments[1]).toBe(other)
    expect(result.current.isAppointmentPending('one')).toBe(false)
    expect(mocks.getAppointments).not.toHaveBeenCalled()
  })

  it('keeps Start Treatment pending across both sequential PUTs and applies both DTOs', async () => {
    const current = appointment('current', 'InProgress')
    const selected = appointment('selected', 'Waiting')
    const firstResponse = deferred<Appointment>()
    const secondResponse = deferred<Appointment>()
    mocks.updateAppointment
      .mockReturnValueOnce(firstResponse.promise)
      .mockReturnValueOnce(secondResponse.promise)
    const { result } = renderStatusActions([current, selected])

    let updatePromise!: Promise<void>
    act(() => {
      updatePromise = result.current.updateStatus('selected', 'InProgress', 'start')
    })

    expect(mocks.updateAppointment).toHaveBeenNthCalledWith(1, 'current', { status: 'Completed' })
    expect(result.current.isActionPending('selected', 'start')).toBe(true)
    expect(result.current.isAppointmentPending('current')).toBe(true)

    await act(async () => {
      firstResponse.resolve({ ...current, status: 'Completed' })
      await firstResponse.promise
    })
    await waitFor(() => expect(mocks.updateAppointment).toHaveBeenCalledTimes(2))
    expect(result.current.appointments[0].status).toBe('Completed')
    expect(result.current.appointments[1].status).toBe('Waiting')
    expect(result.current.isActionPending('selected', 'start')).toBe(true)
    expect(mocks.updateAppointment).toHaveBeenNthCalledWith(2, 'selected', { status: 'InProgress' })

    await act(async () => {
      secondResponse.resolve({ ...selected, status: 'InProgress', queueNumber: 1 })
      await updatePromise
    })

    expect(result.current.appointments[1]).toMatchObject({ status: 'InProgress', queueNumber: 1 })
    expect(result.current.isAppointmentPending('selected')).toBe(false)
    expect(result.current.isAppointmentPending('current')).toBe(false)
    expect(mocks.getAppointments).not.toHaveBeenCalled()
  })

  it('retains the first Start Treatment result if the second PUT fails', async () => {
    const current = appointment('current', 'InProgress')
    const selected = appointment('selected', 'Waiting')
    mocks.updateAppointment
      .mockResolvedValueOnce({ ...current, status: 'Completed' })
      .mockRejectedValueOnce(new Error('Second PUT failed'))
    const { result } = renderStatusActions([current, selected])

    await act(async () => {
      await result.current.updateStatus('selected', 'InProgress', 'start')
    })

    expect(result.current.appointments[0].status).toBe('Completed')
    expect(result.current.appointments[1].status).toBe('Waiting')
    expect(result.current.isAppointmentPending('selected')).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('Second PUT failed')
    expect(mocks.updateAppointment).toHaveBeenCalledTimes(2)
    expect(mocks.getAppointments).not.toHaveBeenCalled()
  })

  it('clears pending state, preserves the row, and reports a failed PUT', async () => {
    const current = appointment('one', 'Scheduled')
    mocks.updateAppointment.mockRejectedValue(new Error('Request failed'))
    const { result } = renderStatusActions([current])

    await act(async () => {
      await result.current.updateStatus('one', 'Waiting', 'arrived')
    })

    expect(result.current.appointments[0]).toBe(current)
    expect(result.current.isAppointmentPending('one')).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('Request failed')
  })

  it('sends only the status for Complete', async () => {
    const current = appointment('one', 'InProgress')
    mocks.updateAppointment.mockResolvedValue({ ...current, status: 'Completed' })
    const { result } = renderStatusActions([current])

    await act(async () => {
      await result.current.updateStatus('one', 'Completed', 'complete')
    })

    expect(mocks.updateAppointment).toHaveBeenCalledOnce()
    expect(mocks.updateAppointment).toHaveBeenCalledWith('one', { status: 'Completed' })
  })
})
