// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter, useLocation } from 'react-router-dom'

const mocks = vi.hoisted(() => ({
  role: 'admin',
  productType: 'clinic',
  canManageStaff: true,
  features: { attendanceEnabled: true, medicalImagingEnabled: true },
  getStaffMembers: vi.fn(),
  getDepartments: vi.fn(),
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { role: mocks.role },
    hasPermission: () => mocks.canManageStaff,
  }),
}))
vi.mock('@/contexts/TenantContext', () => ({
  useTenant: () => ({ productType: mocks.productType }),
}))
vi.mock('@/contexts/FeatureContext', () => ({
  useFeatures: () => ({ features: mocks.features }),
}))
vi.mock('@/api/staff', () => ({
  staffService: { getStaffMembers: mocks.getStaffMembers },
}))
vi.mock('@/api/departmentService', () => ({
  departmentService: { getDepartments: mocks.getDepartments },
}))
import i18n from '@/i18n'
import AdminStaff from './Staff'

function CurrentPath() {
  const location = useLocation()
  return <output data-testid="current-path">{location.pathname}</output>
}

describe('Staff Management Work Summary entry', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.role = 'admin'
    mocks.productType = 'clinic'
    mocks.canManageStaff = true
    mocks.features = { attendanceEnabled: true, medicalImagingEnabled: true }
    mocks.getStaffMembers.mockResolvedValue([])
    mocks.getDepartments.mockResolvedValue([])
    await i18n.changeLanguage('en')
  })

  afterEach(cleanup)

  it.each([
    ['clinic', '/admin/work-summary'],
    ['business', '/business/work-summary'],
  ])('opens the manager summary for %s tenants', async (productType, expectedPath) => {
    mocks.productType = productType
    render(
      <MemoryRouter>
        <AdminStaff />
        <CurrentPath />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Work Summary' }))
    expect(screen.getByTestId('current-path')).toHaveTextContent(expectedPath)
  })

  it.each([
    ['BASIC', false, false, false],
    ['PRO', false, false, false],
    ['TRIAL', true, false, true],
    ['ENTERPRISE', false, true, true],
  ])('uses effective feature state for the %s Work Summary button', async (_plan, attendanceEnabled, medicalImagingEnabled, visible) => {
    mocks.features = { attendanceEnabled, medicalImagingEnabled }
    render(
      <MemoryRouter>
        <AdminStaff />
      </MemoryRouter>,
    )

    await screen.findByRole('heading', { name: i18n.t('admin.staff.title') })
    const button = screen.queryByRole('button', { name: 'Work Summary' })
    if (visible) expect(await screen.findByRole('button', { name: 'Work Summary' })).toBeInTheDocument()
    else expect(button).not.toBeInTheDocument()
  })

  it('requires management authorization in addition to an effective capability', async () => {
    mocks.canManageStaff = false
    render(
      <MemoryRouter>
        <AdminStaff />
        <CurrentPath />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByTestId('current-path')).toHaveTextContent('/unauthorized'))
    expect(screen.queryByRole('button', { name: i18n.t('workSummary.open') })).not.toBeInTheDocument()
  })

  it('uses the analytics icon and a distinct accent action style', async () => {
    render(
      <MemoryRouter>
        <AdminStaff />
      </MemoryRouter>,
    )

    const summaryButton = await screen.findByRole('button', { name: 'Work Summary' })
    const addButton = screen.getByRole('button', { name: i18n.t('admin.staff.addNew') })
    expect(within(summaryButton).getByTestId('work-summary-icon')).toBeInTheDocument()
    expect(summaryButton).toHaveClass('bg-indigo-50', 'hover:bg-indigo-100')
    expect(addButton).toHaveClass('btn-primary')
    expect(summaryButton).not.toHaveClass('btn-primary')
  })

  it.each([
    ['en', 'ltr'],
    ['he', 'rtl'],
    ['ar', 'rtl'],
  ])('preserves %s direction on the Work Summary action', async (language, direction) => {
    await i18n.changeLanguage(language)
    render(
      <MemoryRouter>
        <AdminStaff />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('button', { name: i18n.t('workSummary.open') })).toHaveAttribute('dir', direction)
  })

  it('does not expose self attendance or manager summary to Business staff', async () => {
    mocks.role = 'staff'
    mocks.productType = 'business'
    render(
      <MemoryRouter>
        <AdminStaff />
        <CurrentPath />
      </MemoryRouter>,
    )

    expect(screen.queryByTestId('attendance-control')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Work Summary' })).not.toBeInTheDocument()
  })

  it.each([
    ['en', 'Technician'],
    ['he', 'טכנאי'],
    ['ar', 'فني تصوير طبي'],
  ])('offers the localized Technician role in Staff Management for %s', async (language, label) => {
    await i18n.changeLanguage(language)
    render(
      <MemoryRouter>
        <AdminStaff />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: i18n.t('admin.staff.addNew') }))
    expect(await screen.findByRole('option', { name: label })).toBeInTheDocument()
  })
})
