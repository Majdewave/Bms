// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'

const mocks = vi.hoisted(() => ({
  connectionHandlers: new Map<string, (...args: unknown[]) => void>(),
  getAppointments: vi.fn(),
  updateAppointment: vi.fn(),
  startConnection: vi.fn(),
  hasPermission: vi.fn(() => true),
  navigate: vi.fn(),
  getDepartmentFeatureEnabled: vi.fn(),
}))

vi.mock('@/api/appointmentsService', () => ({
  appointmentsService: {
    getAppointments: mocks.getAppointments,
    updateAppointment: mocks.updateAppointment,
    reorderWaitingQueue: vi.fn(),
    markNotDocumented: vi.fn(),
    deleteAppointment: vi.fn(),
  },
}))
vi.mock('@/lib/signalr', () => ({
  connection: {
    state: 'Connected',
    start: mocks.startConnection,
    on: (event: string, handler: (...args: unknown[]) => void) =>
      mocks.connectionHandlers.set(event, handler),
    off: (event: string) => mocks.connectionHandlers.delete(event),
  },
}))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ hasPermission: mocks.hasPermission }),
}))
vi.mock('@/contexts/TenantContext', () => ({
  useTenant: () => ({ tenant: null }),
}))
vi.mock('@/contexts/FeatureContext', () => ({
  useFeatures: () => ({ features: {} }),
}))
vi.mock('@/api/departmentFeatureCheck', () => ({
  getDepartmentFeatureEnabled: mocks.getDepartmentFeatureEnabled,
}))
vi.mock('@/api/queueDisplay', () => ({
  queueDisplayApi: { getAccessLink: vi.fn() },
}))
vi.mock('@/utils/appointmentTicketPrint', () => ({
  scheduleAppointmentTicketPrint: vi.fn(),
}))
vi.mock('@/components', () => ({
  AppointmentTicket: () => null,
  CreateAppointmentModal: () => null,
  SignConsentModal: () => null,
}))
vi.mock('react-router-dom', () => ({
  useNavigate: () => mocks.navigate,
}))

import type { Appointment } from '@/api/appointmentsService'
import i18n from '@/i18n'
import AdminAppointments from '@/pages/admin/Appointments'
import StaffAppointments from '@/pages/staff/Appointments'

const appointment: Appointment = {
  id: 'appointment-1',
  clientId: 'client-1',
  clientName: 'Client One',
  startTime: '2026-12-01T10:00:00Z',
  endTime: '2026-12-01T10:30:00Z',
  status: 'Scheduled',
  isDocumented: true,
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

describe.each([
  ['admin', AdminAppointments],
  ['staff', StaffAppointments],
])('%s appointments page refresh', (_name, Page) => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.connectionHandlers.clear()
    mocks.getAppointments.mockResolvedValue({ forbidden: false, data: [appointment] })
    mocks.getDepartmentFeatureEnabled.mockResolvedValue(false)
    await i18n.changeLanguage('en')
  })

  afterEach(cleanup)

  it('keeps the initial loader but refreshes from SignalR without replacing the table', async () => {
    const initialResponse = deferred<{ forbidden: boolean; data: Appointment[] }>()
    mocks.getAppointments.mockReturnValueOnce(initialResponse.promise)
    const { container, getAllByText } = render(<Page />)

    expect(container.querySelector('.p-12.text-center .animate-spin')).not.toBeNull()
    await waitFor(() => expect(mocks.connectionHandlers.has('AppointmentUpdated')).toBe(true))
    expect(mocks.getAppointments).toHaveBeenCalledTimes(1)

    await act(async () => {
      initialResponse.resolve({ forbidden: false, data: [appointment] })
    })
    await waitFor(() => expect(getAllByText('Client One').length).toBeGreaterThan(0))
    expect(container.querySelector('.p-12.text-center .animate-spin')).toBeNull()

    const firstBackgroundResponse = deferred<{ forbidden: boolean; data: Appointment[] }>()
    const followUpResponse = deferred<{ forbidden: boolean; data: Appointment[] }>()
    mocks.getAppointments
      .mockReturnValueOnce(firstBackgroundResponse.promise)
      .mockReturnValueOnce(followUpResponse.promise)

    act(() => {
      mocks.connectionHandlers.get('AppointmentUpdated')?.()
    })
    expect(mocks.getAppointments).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(container.querySelector('.p-12.text-center .animate-spin')).toBeNull()
    expect(getAllByText('Client One').length).toBeGreaterThan(0)

    act(() => {
      mocks.connectionHandlers.get('AppointmentUpdated')?.()
      mocks.connectionHandlers.get('QueueReordered')?.()
    })
    expect(mocks.getAppointments).toHaveBeenCalledTimes(2)

    await act(async () => {
      firstBackgroundResponse.resolve({
        forbidden: false,
        data: [{ ...appointment, status: 'Waiting' }],
      })
      await firstBackgroundResponse.promise
    })
    await waitFor(() => expect(mocks.getAppointments).toHaveBeenCalledTimes(3))
    expect(container.querySelector('.p-12.text-center .animate-spin')).toBeNull()

    await act(async () => {
      followUpResponse.resolve({
        forbidden: false,
        data: [{ ...appointment, status: 'InProgress' }],
      })
    })
    await waitFor(() => expect(container.querySelector('[aria-busy="true"]')).toBeNull())
    expect(container.querySelector('.p-12.text-center .animate-spin')).toBeNull()
  })

  it('updates only successful rows locally while keeping other rows actionable', async () => {
    const secondAppointment = { ...appointment, id: 'appointment-2', clientName: 'Client Two' }
    mocks.getAppointments.mockResolvedValueOnce({
      forbidden: false,
      data: [appointment, secondAppointment],
    })
    const firstUpdate = deferred<Appointment>()
    const secondUpdate = deferred<Appointment>()
    mocks.updateAppointment.mockImplementation((id: string) =>
      id === appointment.id ? firstUpdate.promise : secondUpdate.promise)
    const { getAllByRole } = render(<Page />)

    await waitFor(() => expect(mocks.getAppointments).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(getAllByRole('button', { name: 'Arrived' })).toHaveLength(4))

    const initialArrivedButtons = getAllByRole('button', { name: 'Arrived' })
    fireEvent.click(initialArrivedButtons[0])

    expect(mocks.updateAppointment).toHaveBeenCalledTimes(1)
    const pendingArrivedButtons = getAllByRole('button', { name: 'Arrived' })
    expect(pendingArrivedButtons[0]).toBeDisabled()
    expect(pendingArrivedButtons[0].querySelector('svg.animate-spin')).not.toBeNull()
    expect(pendingArrivedButtons[2]).toBeDisabled()
    expect(pendingArrivedButtons[1]).toBeEnabled()
    expect(pendingArrivedButtons[3]).toBeEnabled()

    fireEvent.click(pendingArrivedButtons[2])
    expect(mocks.updateAppointment).toHaveBeenCalledTimes(1)
    fireEvent.click(pendingArrivedButtons[1])
    expect(mocks.updateAppointment).toHaveBeenCalledTimes(2)

    await act(async () => {
      firstUpdate.resolve({ ...appointment, status: 'Waiting', queueNumber: 1 })
      secondUpdate.resolve({ ...secondAppointment, status: 'Waiting', queueNumber: 2 })
      await Promise.all([firstUpdate.promise, secondUpdate.promise])
    })

    expect(mocks.getAppointments).toHaveBeenCalledTimes(1)
    expect(getAllByRole('button', { name: 'Start Treatment' })).toHaveLength(4)
  })
})
