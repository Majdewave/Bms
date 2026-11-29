// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'

const mocks = vi.hoisted(() => ({
  getInterpretationOverview: vi.fn(),
  getInterpretationOverviewInterpreters: vi.fn(),
  getClinicInterpretationPdf: vi.fn(),
}))

vi.mock('@/api/interpretationOverview', () => ({
  getInterpretationOverview: mocks.getInterpretationOverview,
  getInterpretationOverviewInterpreters: mocks.getInterpretationOverviewInterpreters,
}))
vi.mock('@/api/imagingInterpretations', () => ({
  getClinicInterpretationPdf: mocks.getClinicInterpretationPdf,
}))

import i18n from '@/i18n'
import InterpretationOverviewPage from './InterpretationOverview'

const pendingItem = {
  imagingOrderId: 'order-1',
  imagingStudyId: 'study-1',
  accessionNumber: 'ACC-1',
  clientId: 'client-1',
  clientFullName: 'Alex Client',
  clientIdNumber: '123456789',
  modality: 'US',
  receivedAt: '2026-03-08T09:00:00Z',
  overviewStatus: 'Pending' as const,
  interpretationRequestId: 'request-1',
  actualInterpretationStatus: 'InProgress',
  requestedAt: '2026-03-08T10:00:00Z',
  interpreterId: 'interpreter-1',
  interpreterName: null,
  completedAt: null,
  sentToClientAt: null,
  hasReportPdf: true,
}

const response = {
  summary: { totalExams: 3, notSentCount: 1, pendingCount: 1, completedCount: 1 },
  items: [pendingItem],
  pagination: { page: 1, pageSize: 25, totalCount: 1 },
}

const renderPage = () => render(
  <MemoryRouter>
    <InterpretationOverviewPage />
  </MemoryRouter>,
)

describe('Interpretation Overview page', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:report'),
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    })
    await i18n.changeLanguage('en')
    mocks.getInterpretationOverview.mockResolvedValue(response)
    mocks.getInterpretationOverviewInterpreters.mockResolvedValue([
      { userId: 'interpreter-1', fullName: 'Taylor Interpreter' },
    ])
    mocks.getClinicInterpretationPdf.mockResolvedValue(new Blob(['report'], { type: 'application/pdf' }))
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(URL, 'createObjectURL')
    Reflect.deleteProperty(URL, 'revokeObjectURL')
  })

  it('loads received exams, maps InProgress to the single Pending label, and links to the client profile', async () => {
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Interpretation Overview' })).toBeInTheDocument()
    const result = await screen.findByRole('article', { name: 'Alex Client ACC-1' })
    expect(within(result).getByText('Pending interpretation')).toBeInTheDocument()
    expect(within(result).queryByText('InProgress')).not.toBeInTheDocument()
    expect(within(result).getAllByText('-').length).toBeGreaterThan(0)
    expect(within(result).getByRole('link', { name: 'Alex Client' })).toHaveAttribute('href', '/admin/clients/client-1')
    expect(mocks.getInterpretationOverview).toHaveBeenCalledWith({
      period: 'today',
      page: 1,
      pageSize: 25,
    })
    expect(screen.queryByLabelText('Modality')).not.toBeInTheDocument()
  })

  it('uses semantic summary card colors and icons', async () => {
    renderPage()
    await screen.findByRole('article', { name: 'Alex Client ACC-1' })

    const summary = screen.getByRole('region', { name: 'Interpretation overview summary' })
    const total = within(summary).getByRole('button', { name: /Total exams3/ })
    const notSent = within(summary).getByRole('button', { name: /Not sent for interpretation1/ })
    const pending = within(summary).getByRole('button', { name: /Pending interpretation1/ })
    const completed = within(summary).getByRole('button', { name: /Interpretation completed1/ })

    expect(total).toHaveClass('border-blue-300', 'bg-blue-50', 'text-blue-700')
    expect(total.querySelector('svg')).toHaveClass('lucide-layers')
    expect(notSent).toHaveClass('border-red-300', 'bg-red-50', 'text-red-700')
    expect(notSent.querySelector('svg')).toHaveClass('lucide-send')
    expect(pending).toHaveClass('border-orange-300', 'bg-orange-50', 'text-orange-700')
    expect(pending.querySelector('svg')).toHaveClass('lucide-clock')
    expect(completed).toHaveClass('border-green-300', 'bg-green-50', 'text-green-700')
    expect(completed.querySelector('svg')).toHaveClass('lucide-check-circle')
    expect(total).toHaveAttribute('aria-pressed', 'true')
  })

  it('uses the pink reset-filter control and restores the default filters', async () => {
    renderPage()
    await screen.findByRole('article', { name: 'Alex Client ACC-1' })

    fireEvent.change(screen.getByLabelText('Client full name'), { target: { value: 'Alex' } })
    const resetButton = screen.getByRole('button', { name: 'Clear filters' })
    expect(resetButton).toHaveClass('border-pink-200', 'bg-pink-50', 'text-pink-700')
    expect(resetButton.querySelector('svg')).toHaveClass('lucide-filter-x')

    fireEvent.click(resetButton)
    expect(screen.getByLabelText('Client full name')).toHaveValue('')
    await waitFor(() => expect(mocks.getInterpretationOverview).toHaveBeenLastCalledWith({
      period: 'today',
      page: 1,
      pageSize: 25,
    }))
  })

  it('combines client and status filters while summary cards retain all status counts', async () => {
    renderPage()
    await screen.findByRole('article', { name: 'Alex Client ACC-1' })

    fireEvent.change(screen.getByLabelText('Client full name'), { target: { value: 'Alex' } })
    fireEvent.change(screen.getByLabelText('Interpretation status'), { target: { value: 'Pending' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))

    await waitFor(() => expect(mocks.getInterpretationOverview).toHaveBeenLastCalledWith({
      period: 'today',
      page: 1,
      pageSize: 25,
      clientName: 'Alex',
      status: 'Pending',
    }))
    const summary = screen.getByRole('region', { name: 'Interpretation overview summary' })
    expect(within(summary).getByRole('button', { name: /Not sent for interpretation1/ })).toBeInTheDocument()
    expect(within(summary).getByRole('button', { name: /Pending interpretation1/ }))
      .toHaveAttribute('aria-pressed', 'true')
    expect(within(summary).getByRole('button', { name: /Pending interpretation1/ }))
      .toHaveClass('ring-orange-200')
    expect(within(summary).getByRole('button', { name: /Interpretation completed1/ })).toBeInTheDocument()
  })

  it('validates custom date ranges and supports server pagination', async () => {
    renderPage()
    await screen.findByRole('article', { name: 'Alex Client ACC-1' })
    fireEvent.change(screen.getByLabelText('Received date'), { target: { value: 'custom' } })
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-03-10' } })
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-03-09' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a valid date range')
    expect(mocks.getInterpretationOverview).toHaveBeenCalledOnce()

    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-03-08' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await waitFor(() => expect(mocks.getInterpretationOverview).toHaveBeenLastCalledWith({
      period: 'custom',
      fromDate: '2026-03-08',
      toDate: '2026-03-09',
      page: 1,
      pageSize: 25,
    }))
  })

  it('opens the report through the authenticated blob helper and supports pagination', async () => {
    mocks.getInterpretationOverview.mockResolvedValue({
      ...response,
      pagination: { page: 1, pageSize: 25, totalCount: 26 },
    })
    renderPage()
    await screen.findByRole('article', { name: 'Alex Client ACC-1' })

    const pdfButton = screen.getByRole('button', { name: 'View report PDF' })
    expect(pdfButton).toHaveClass('border-green-300', 'bg-green-50', 'text-green-700', 'hover:bg-green-100')
    expect(pdfButton.querySelector('svg')).toHaveClass('lucide-eye')
    fireEvent.click(pdfButton)
    await screen.findByRole('dialog', { name: 'Interpretation report' })
    expect(mocks.getClinicInterpretationPdf).toHaveBeenCalledWith('request-1')

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(mocks.getInterpretationOverview).toHaveBeenLastCalledWith({
      period: 'today',
      page: 2,
      pageSize: 25,
    }))
  })

  it.each([
    ['he', 'טוען נתונים...'],
    ['en', 'Loading data...'],
    ['ar', 'جارٍ تحميل البيانات...'],
  ])('shows the translated loading message in %s', async (language, loadingText) => {
    await i18n.changeLanguage(language)
    let resolveOverview: ((value: typeof response) => void) | undefined
    mocks.getInterpretationOverview.mockImplementationOnce(
      () => new Promise((resolve) => { resolveOverview = resolve }),
    )

    renderPage()

    expect(await screen.findByRole('status')).toHaveTextContent(loadingText)
    expect(screen.queryByText('interpretationOverview.loading')).not.toBeInTheDocument()
    resolveOverview?.(response)
    await screen.findByRole('article', { name: 'Alex Client ACC-1' })
  })

  it.each([
    ['he', 'סקירת פענוח בדיקות דימות', 'rtl'],
    ['ar', 'نظرة عامة على التفسيرات', 'rtl'],
    ['en', 'Interpretation Overview', 'ltr'],
  ])('localizes the page and direction for %s', async (language, title, direction) => {
    await i18n.changeLanguage(language)
    renderPage()
    const main = await screen.findByRole('main')
    expect(main).toHaveAttribute('dir', direction)
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument()
  })
})
