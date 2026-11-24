// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'

const mocks = vi.hoisted(() => ({
  getWorkSummaryOverview: vi.fn(),
  getInterpreterRates: vi.fn(),
  getTechnicianRates: vi.fn(),
  getStaffHours: vi.fn(),
  updateStaffPayrollSettings: vi.fn(),
  getInterpreterWork: vi.fn(),
  getTechnicianWork: vi.fn(),
  getStaffAttendanceRoster: vi.fn(),
  getTechnicianAttendanceRoster: vi.fn(),
  startStaffAttendance: vi.fn(),
  endStaffAttendance: vi.fn(),
  startTechnicianAttendance: vi.fn(),
  endTechnicianAttendance: vi.fn(),
  getTechnicianPayrollSettings: vi.fn(),
  updateTechnicianPayrollSettings: vi.fn(),
  correctUserSession: vi.fn(),
  setInterpreterRate: vi.fn(),
  setTechnicianRate: vi.fn(),
  deactivateInterpreterRate: vi.fn(),
  deactivateTechnicianRate: vi.fn(),
  features: { attendanceEnabled: true, medicalImagingEnabled: true },
}))

vi.mock('@/api/workSummary', () => mocks)
vi.mock('@/contexts/TenantContext', () => ({
  useTenant: () => ({ productType: 'clinic' }),
}))
vi.mock('@/contexts/FeatureContext', () => ({
  useFeatures: () => ({ features: mocks.features }),
}))

import i18n from '@/i18n'
import WorkSummaryPage from './WorkSummary'

const overview = {
  fromUtc: '2026-03-08T00:00:00.000Z',
  toUtc: '2026-03-09T00:00:00.000Z',
  memberCount: 3,
  workingDays: 1,
  completedSessions: 1,
  totalWorkedMinutes: 120,
  totalInterpretations: 1,
  interpretationsWithRate: 0,
  interpretationsWithoutRate: 1,
  payableByCurrency: [],
  members: [
    {
      userId: 'staff-1',
      fullName: 'Alex Staff',
      role: 'Staff',
      roleLabel: 'Nurse',
      workingDays: 1,
      completedSessions: 1,
      totalWorkedMinutes: 120,
      isClockedIn: true,
      clockInAt: '2026-03-08T09:30:00Z',
      totalInterpretations: null,
      interpretationsWithRate: null,
      interpretationsWithoutRate: null,
      xRayCount: null,
      usCount: null,
      payableByCurrency: [],
    },
    {
      userId: 'interpreter-1',
      fullName: 'Taylor Interpreter',
      role: 'Interpreter',
      workingDays: null,
      completedSessions: null,
      totalWorkedMinutes: null,
      isClockedIn: null,
      clockInAt: null,
      totalInterpretations: 1,
      interpretationsWithRate: 0,
      interpretationsWithoutRate: 1,
      xRayCount: 0,
      usCount: 1,
      payableByCurrency: [],
    },
    {
      userId: 'technician-1',
      fullName: 'Jordan Technician',
      role: 'Technician',
      workingDays: null,
      completedSessions: null,
      totalWorkedMinutes: null,
      isClockedIn: null,
      clockInAt: null,
      totalInterpretations: null,
      interpretationsWithRate: null,
      interpretationsWithoutRate: null,
      xRayCount: 1,
      usCount: 1,
      payableByCurrency: [{ currency: 'ILS', amount: 20 }],
      totalExaminations: 2,
      examinationsWithRate: 1,
      examinationsWithoutRate: 1,
      paymentMethod: 'PerExam',
      hourlyRate: null,
      hourlyRateCurrency: 'ILS',
      completedWorkMinutes: 0,
    },
  ],
}

const staffHours = {
  staffUserId: 'staff-1',
  fromUtc: overview.fromUtc,
  toUtc: overview.toUtc,
  sessions: [{
    sessionId: 'session-1',
    sessionDate: '2026-03-08',
    clockInAt: '2026-03-08T09:00:00Z',
    clockOutAt: '2026-03-08T11:00:00Z',
    workedMinutesInRange: 120,
  }],
  completedSessions: 1,
  workingDays: 1,
  totalWorkedMinutes: 120,
  hourlyRate: 30,
  hourlyRateCurrency: 'ILS',
  payableByCurrency: [{ currency: 'ILS', amount: 60 }],
}

const interpreterWork = {
  interpreterUserId: 'interpreter-1',
  fromUtc: overview.fromUtc,
  toUtc: overview.toUtc,
  items: [{
    id: 'item-1',
    interpretationRequestId: 'request-1',
    imagingOrderId: 'order-1',
    imagingStudyId: 'study-1',
    completedAt: '2026-03-08T13:00:00Z',
    accessionNumber: 'NOT-DISPLAYED',
    originalModality: 'US',
    payrollModality: 'US',
    rateAmount: null,
    currency: 'ILS',
  }],
  totalInterpretations: 1,
  interpretationsWithRate: 0,
  interpretationsWithoutRate: 1,
  countsByPayrollModality: [{ payrollModality: 'US', count: 1 }],
  payableByCurrency: [],
}

const activeRate = {
  id: 'rate-1',
  interpreterUserId: 'interpreter-1',
  interpreterName: 'Taylor Interpreter',
  modality: 'XRay',
  amount: 25,
  currency: 'ILS',
  isActive: true,
  createdAt: overview.fromUtc,
  updatedAt: overview.fromUtc,
}

const technicianWork = {
  technicianUserId: 'technician-1',
  fromUtc: overview.fromUtc,
  toUtc: overview.toUtc,
  paymentMethod: 'PerExam',
  hourlyRate: null,
  hourlyRateCurrency: 'ILS',
  completedWorkMinutes: 0,
  items: [{
    id: 'technician-item-1',
    imagingOrderId: 'order-1',
    imagingStudyId: 'study-1',
    performedAt: '2026-03-08T13:00:00Z',
    accessionNumber: 'NOT-DISPLAYED',
    originalModality: 'DX',
    payrollModality: 'XRay',
    rateAmount: 20,
    currency: 'ILS',
  }],
  totalExaminations: 2,
  examinationsWithRate: 1,
  examinationsWithoutRate: 1,
  countsByPayrollModality: [
    { payrollModality: 'XRay', count: 1 },
    { payrollModality: 'US', count: 1 },
  ],
  payableByCurrency: [{ currency: 'ILS', amount: 20 }],
}

const activeTechnicianRate = {
  id: 'technician-rate-1',
  technicianUserId: 'technician-1',
  technicianName: 'Jordan Technician',
  modality: 'XRay',
  amount: 20,
  currency: 'ILS',
  isActive: true,
  createdAt: overview.fromUtc,
  updatedAt: overview.fromUtc,
}

const renderPage = () => render(
  <MemoryRouter>
    <WorkSummaryPage />
  </MemoryRouter>,
)

describe('Work Summary manager page', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.features = { attendanceEnabled: true, medicalImagingEnabled: true }
    await i18n.changeLanguage('en')
    mocks.getWorkSummaryOverview.mockResolvedValue(overview)
    mocks.getInterpreterRates.mockResolvedValue([])
    mocks.getTechnicianRates.mockResolvedValue([activeTechnicianRate])
    mocks.getStaffHours.mockResolvedValue(staffHours)
    mocks.updateStaffPayrollSettings.mockResolvedValue({
      staffUserId: 'staff-1', hourlyRate: 30, currency: 'ILS', effectiveAt: overview.fromUtc,
    })
    mocks.getInterpreterWork.mockResolvedValue(interpreterWork)
    mocks.getTechnicianWork.mockResolvedValue(technicianWork)
    mocks.getStaffAttendanceRoster.mockResolvedValue([{
      userId: 'staff-1', fullName: 'Alex Staff', role: 'Staff', isWorking: true,
      workingSince: '2026-03-08T09:30:00Z', openSessionId: 'open-1', todayCompletedMinutes: 60,
    }])
    mocks.getTechnicianAttendanceRoster.mockResolvedValue([{
      userId: 'technician-1', fullName: 'Jordan Technician', role: 'Technician', isWorking: false,
      workingSince: null, openSessionId: null, todayCompletedMinutes: 30,
    }])
    mocks.getTechnicianPayrollSettings.mockResolvedValue({
      technicianUserId: 'technician-1', paymentMethod: 'PerExam', hourlyRate: null,
      currency: 'ILS', effectiveAt: null,
    })
    mocks.updateTechnicianPayrollSettings.mockResolvedValue({
      technicianUserId: 'technician-1', paymentMethod: 'Hourly', hourlyRate: 40,
      currency: 'ILS', effectiveAt: overview.fromUtc,
    })
    mocks.startStaffAttendance.mockResolvedValue({})
    mocks.endStaffAttendance.mockResolvedValue({})
    mocks.startTechnicianAttendance.mockResolvedValue({})
    mocks.endTechnicianAttendance.mockResolvedValue({})
    mocks.correctUserSession.mockResolvedValue({})
    mocks.setInterpreterRate.mockResolvedValue(activeRate)
    mocks.setTechnicianRate.mockResolvedValue(activeTechnicianRate)
    mocks.deactivateInterpreterRate.mockResolvedValue(undefined)
    mocks.deactivateTechnicianRate.mockResolvedValue(undefined)
  })

  afterEach(cleanup)

  it('loads team totals and shows current open attendance without adding it to completed hours', async () => {
    renderPage()

    expect(await screen.findAllByText('Alex Staff')).not.toHaveLength(0)
    expect(screen.getAllByText('2h 0m').length).toBeGreaterThan(0)
    expect(screen.getByText(/Clocked in ·/)).toBeInTheDocument()
    expect(mocks.getWorkSummaryOverview).toHaveBeenCalledOnce()
    expect(mocks.getInterpreterRates).not.toHaveBeenCalled()
    const attendance = await screen.findByRole('region', { name: 'Employee attendance' })
    expect(within(attendance).getByText('Alex Staff')).toBeInTheDocument()
    expect(within(attendance).getByText('Jordan Technician')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Staff attendance' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Technician attendance' })).not.toBeInTheDocument()
    expect(screen.getAllByText('Nurse').length).toBeGreaterThan(0)
    expect(screen.queryByText('Taylor Interpreter', { selector: 'p' })).not.toBeInTheDocument()
  })

  it('renders normal Staff without Technician or Interpreter APIs and tolerates missing sessions', async () => {
    mocks.features = { attendanceEnabled: true, medicalImagingEnabled: false }
    mocks.getWorkSummaryOverview.mockResolvedValue({
      ...overview,
      members: overview.members.filter(member => member.role === 'Staff'),
    })
    mocks.getStaffHours.mockResolvedValue({
      ...staffHours,
      sessions: undefined,
    } as unknown as typeof staffHours)
    renderPage()

    fireEvent.click(await screen.findByTestId('work-summary-member-card'))

    expect(await screen.findByText('No completed sessions in this period.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End work' })).toBeInTheDocument()
    expect(mocks.getStaffHours).toHaveBeenCalledOnce()
    expect(mocks.getTechnicianRates).not.toHaveBeenCalled()
    expect(mocks.getTechnicianWork).not.toHaveBeenCalled()
    expect(mocks.getTechnicianPayrollSettings).not.toHaveBeenCalled()
    expect(mocks.getInterpreterRates).not.toHaveBeenCalled()
    expect(mocks.getInterpreterWork).not.toHaveBeenCalled()
    expect(mocks.getTechnicianAttendanceRoster).not.toHaveBeenCalled()
  })

  it('keeps the combined roster usable when the optional Technician attendance request is forbidden', async () => {
    mocks.getTechnicianAttendanceRoster.mockRejectedValue(new Error('403 Forbidden'))
    renderPage()

    expect(await screen.findByRole('region', { name: 'Employee attendance' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End work' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load attendance.')
  })

  it('lets managers start and end work for Staff and Technicians in one roster', async () => {
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'End work' }))
    await waitFor(() => expect(mocks.endStaffAttendance).toHaveBeenCalledWith('staff-1'))
    fireEvent.click(screen.getByRole('button', { name: 'Start work' }))
    await waitFor(() => expect(mocks.startTechnicianAttendance).toHaveBeenCalledWith('technician-1'))
  })

  it('keeps technician attendance available when General Attendance is not entitled', async () => {
    mocks.features = { attendanceEnabled: false, medicalImagingEnabled: true }
    renderPage()

    expect(await screen.findByRole('region', { name: 'Employee attendance' })).toBeInTheDocument()
    expect(mocks.getTechnicianAttendanceRoster).toHaveBeenCalledOnce()
    expect(mocks.getStaffAttendanceRoster).not.toHaveBeenCalled()
  })

  it('shows only Staff/Attendance sections when only the effective Attendance capability is enabled', async () => {
    mocks.features = { attendanceEnabled: true, medicalImagingEnabled: false }
    renderPage()

    expect(await screen.findAllByText('Alex Staff')).not.toHaveLength(0)
    expect(screen.queryByText('Taylor Interpreter')).not.toBeInTheDocument()
    expect(screen.queryByText('Jordan Technician')).not.toBeInTheDocument()
    expect(screen.queryByText('Completed interpretations')).not.toBeInTheDocument()
    expect(screen.queryByText('Technician rates per examination')).not.toBeInTheDocument()
    expect(mocks.getInterpreterRates).not.toHaveBeenCalled()
    expect(mocks.getTechnicianRates).not.toHaveBeenCalled()
  })

  it('displays the rounded full elapsed duration for an overnight session', async () => {
    mocks.getStaffHours.mockResolvedValue({
      ...staffHours,
      sessions: [{
        ...staffHours.sessions[0],
        clockInAt: '2026-11-21T21:22:20Z',
        clockOutAt: '2026-11-21T22:36:09Z',
        workedMinutesInRange: 74,
      }],
      totalWorkedMinutes: 74,
      payableByCurrency: [{ currency: 'ILS', amount: 73.82 }],
    })
    renderPage()

    fireEvent.click((await screen.findAllByTestId('work-summary-member-card'))[0])

    expect(await screen.findByText(/Duration: 1h 14m/)).toBeInTheDocument()
  })

  it('lets a manager correct a completed session with a required reason', async () => {
    renderPage()
    fireEvent.click((await screen.findAllByTestId('work-summary-member-row'))[0])
    fireEvent.click(await screen.findByRole('button', { name: 'Correct' }))

    fireEvent.change(screen.getByLabelText('Clock in'), { target: { value: '2026-03-08T09:15' } })
    fireEvent.change(screen.getByLabelText('Clock out'), { target: { value: '2026-03-08T11:15' } })
    fireEvent.change(screen.getByLabelText('Correction reason'), { target: { value: 'Approved adjustment' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }))

    await waitFor(() => expect(mocks.correctUserSession).toHaveBeenCalledWith(
      'staff-1',
      'session-1',
      new Date('2026-03-08T09:15').toISOString(),
      new Date('2026-03-08T11:15').toISOString(),
      'Approved adjustment',
    ))
  })

  it('shows and saves optional hourly payroll for normal Staff', async () => {
    renderPage()
    fireEvent.click((await screen.findAllByTestId('work-summary-member-card'))[0])

    expect(await screen.findByText('Staff hourly payroll')).toBeInTheDocument()
    const rate = screen.getByLabelText('Hourly rate (ILS)')
    expect(rate).toHaveValue(30)
    fireEvent.change(rate, { target: { value: '35' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save payroll settings' }))

    await waitFor(() => expect(mocks.updateStaffPayrollSettings).toHaveBeenCalledWith('staff-1', 35))
    expect(await screen.findByText('Staff hourly rate saved for future work.')).toBeInTheDocument()
  })

  it('lets the entire desktop staff row and mobile card select the member', async () => {
    renderPage()

    const row = (await screen.findAllByTestId('work-summary-member-row'))[0]
    fireEvent.click(row)
    expect(await screen.findByRole('region', { name: 'Member details' })).toBeInTheDocument()

    const card = (await screen.findAllByTestId('work-summary-member-card'))[1]
    fireEvent.click(within(card).getByText('Taylor Interpreter'))
    expect(await screen.findByText('Completed interpretation work')).toBeInTheDocument()
  })

  it('shows missing historical rates as not configured and allows future rate management', async () => {
    renderPage()
    fireEvent.click((await screen.findAllByTestId('work-summary-member-card'))[1])

    expect(await screen.findByText('Completed interpretation work')).toBeInTheDocument()
    expect(screen.getAllByText('Not configured').length).toBeGreaterThan(0)
    expect(screen.queryByText(/\$0\.00/)).not.toBeInTheDocument()
    expect(screen.queryByText('NOT-DISPLAYED')).not.toBeInTheDocument()

    const amounts = screen.getAllByLabelText('Amount per interpretation')
    fireEvent.change(amounts[0], { target: { value: '25' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Save rate' })[0])

    await waitFor(() => expect(mocks.setInterpreterRate).toHaveBeenCalledWith('interpreter-1', 'XRay', 25))
    expect(await screen.findByText('Rate saved for future completed work.')).toBeInTheDocument()
  })

  it('shows technician examination/payable metrics and manages per-examination rates', async () => {
    renderPage()
    fireEvent.click((await screen.findAllByTestId('work-summary-member-card'))[2])

    expect(await screen.findByRole('heading', { name: 'Completed examinations' })).toBeInTheDocument()
    expect(screen.getByText('Technician rates per examination')).toBeInTheDocument()
    expect(screen.getByText('examinations have no configured rate.')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Payable totals' })).getByText('₪20.00')).toBeInTheDocument()
    expect(screen.queryByText('NOT-DISPLAYED')).not.toBeInTheDocument()

    const amounts = screen.getAllByLabelText('Rate per examination')
    fireEvent.change(amounts[0], { target: { value: '25' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Save rate' })[0])

    await waitFor(() => expect(mocks.setTechnicianRate).toHaveBeenCalledWith(
      'technician-1',
      'XRay',
      25,
    ))
  })

  it('renders Technician details when the optional Technician rates request is forbidden', async () => {
    mocks.getTechnicianRates.mockRejectedValue(new Error('403 Forbidden'))
    renderPage()
    fireEvent.click((await screen.findAllByTestId('work-summary-member-card'))[2])

    expect(await screen.findByRole('heading', { name: 'Completed examinations' })).toBeInTheDocument()
    expect(mocks.getTechnicianRates).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('renders hourly completed minutes and hourly payroll without per-exam rate controls', async () => {
    mocks.getTechnicianPayrollSettings.mockResolvedValue({
      technicianUserId: 'technician-1', paymentMethod: 'Hourly', hourlyRate: 40,
      currency: 'ILS', effectiveAt: overview.fromUtc,
    })
    mocks.getTechnicianWork.mockResolvedValue({
      ...technicianWork,
      paymentMethod: 'Hourly',
      hourlyRate: 40,
      hourlyRateCurrency: 'ILS',
      completedWorkMinutes: 90,
    })
    renderPage()
    fireEvent.click((await screen.findAllByTestId('work-summary-member-card'))[2])

    expect(await screen.findByText('1h 30m')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Payment method' })).toBeInTheDocument()
    expect(screen.getAllByText('Hourly rate').length).toBeGreaterThan(0)
    expect(screen.queryByText('Technician rates per examination')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Completed examinations' })).toBeInTheDocument()
  })

  it.each([
    ['he', 'סיכום עבודה', 'rtl'],
    ['ar', 'ملخص العمل', 'rtl'],
    ['en', 'Work Summary', 'ltr'],
  ])('localizes the page and direction for %s', async (language, title, direction) => {
    await i18n.changeLanguage(language)
    renderPage()

    const main = await screen.findByRole('main')
    expect(main).toHaveAttribute('dir', direction)
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument()
  })

  it('uses the medical interpreter role terminology in Hebrew', async () => {
    await i18n.changeLanguage('he')
    renderPage()

    expect(await screen.findAllByText('מפענח')).not.toHaveLength(0)
    expect(screen.queryByText('מתורגמן')).not.toBeInTheDocument()
  })
})
