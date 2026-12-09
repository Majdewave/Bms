// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { ApiError } from '@/api/apiClient'
import type { InterpreterCase, InterpreterRequestListItem } from '@/api/interpreterPortal'
import { getStructuredExamDateValue } from '@/components/interpreter/interpretationReportDraft'

const mocks = vi.hoisted(() => ({
  getInterpretationRequests: vi.fn(),
  getInterpretationCase: vi.fn(),
  getInterpretationPdf: vi.fn(),
  getReferral: vi.fn(),
  saveInterpretationReport: vi.fn(),
  completeInterpretation: vi.fn(),
}))

vi.mock('@/api/interpreterPortal', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/interpreterPortal')>()),
  getInterpretationRequests: mocks.getInterpretationRequests,
  getInterpretationCase: mocks.getInterpretationCase,
  getInterpretationPdf: mocks.getInterpretationPdf,
  getReferral: mocks.getReferral,
  saveInterpretationReport: mocks.saveInterpretationReport,
  completeInterpretation: mocks.completeInterpretation,
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { name: 'Interpreter' } }),
}))

vi.mock('@/components/interpreter/InterpretationReportEditor', () => ({
  default: (props: {
    value: { free: { content: string; contentFormat: 'Html' | 'PlainText'; templateId: string } }
    defaults?: { examDate: string; interpreterName: string }
    onChange: (draft: {
      free: { content: string; contentFormat: 'Html' | 'PlainText'; templateId: string }
    }) => void
  }) => (
    <div>
      <span data-testid="report-default-date">{props.defaults?.examDate}</span>
      <span data-testid="report-default-interpreter">{props.defaults?.interpreterName}</span>
      <textarea
        aria-label="Draft body"
        value={props.value.free.content}
        onChange={(event) => props.onChange({
          ...props.value,
          free: { ...props.value.free, content: event.target.value },
        })}
      />
    </div>
  ),
}))

import i18n from '@/i18n'
import InterpreterRequests from './Requests'
import { getInterpreterMediaPreloadManager } from './interpreterMediaPreloadManager'

const localDateIso = (dayOffset: number) => {
  const date = new Date()
  date.setHours(12, 0, 0, 0)
  date.setDate(date.getDate() + dayOffset)
  return date.toISOString()
}

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
const originalRequestFullscreen = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'requestFullscreen')

const requests: InterpreterRequestListItem[] = [
  {
    id: 'request-dx',
    imagingOrderId: 'order-dx',
    imagingStudyId: 'study-dx',
    accessionNumber: 'DX-1001',
    modality: 'DX',
    clientId: 'client-1',
    clientDisplayName: 'Gabi Cohen',
    sourceCenterName: 'North Imaging',
    patientIdNumber: '001234567',
    scheduledStartTime: localDateIso(0),
    referringDoctorName: 'Dr. Levin',
    seriesCount: 2,
    imageCount: 18,
    hasFinalPdf: false,
    hasAttachedDocuments: true,
    status: 'Pending',
    requestedAt: localDateIso(0),
    startedAt: null,
    completedAt: null,
    sentToClientAt: null,
  },
  {
    id: 'request-dr',
    imagingOrderId: 'order-dr',
    imagingStudyId: 'study-dr',
    accessionNumber: 'DR-2002',
    modality: 'DR',
    clientId: 'client-2',
    clientDisplayName: 'Gabi Levi',
    sourceCenterName: 'South Imaging',
    patientIdNumber: null,
    scheduledStartTime: localDateIso(-3),
    referringDoctorName: null,
    seriesCount: 1,
    imageCount: 4,
    hasFinalPdf: false,
    hasAttachedDocuments: false,
    status: 'InProgress',
    requestedAt: localDateIso(-3),
    startedAt: localDateIso(-2),
    completedAt: null,
    sentToClientAt: null,
  },
  {
    id: 'request-cr',
    imagingOrderId: 'order-cr',
    imagingStudyId: 'study-cr',
    accessionNumber: 'CR-3003',
    modality: 'CR',
    clientId: 'client-3',
    clientDisplayName: 'Alex Cohen',
    sourceCenterName: 'North Imaging',
    patientIdNumber: '987654321',
    scheduledStartTime: localDateIso(-5),
    referringDoctorName: 'Dr. Cohen',
    seriesCount: 3,
    imageCount: 21,
    hasFinalPdf: true,
    hasAttachedDocuments: false,
    status: 'Completed',
    requestedAt: localDateIso(-5),
    startedAt: localDateIso(-4),
    completedAt: localDateIso(-3),
    sentToClientAt: localDateIso(-2),
  },
  {
    id: 'request-us',
    imagingOrderId: 'order-us',
    imagingStudyId: 'study-us',
    accessionNumber: 'US-4004',
    modality: 'US',
    clientId: 'client-4',
    clientDisplayName: 'Mira Cohen',
    sourceCenterName: 'South Imaging',
    patientIdNumber: '234567890',
    scheduledStartTime: localDateIso(-40),
    referringDoctorName: 'Dr. Levy',
    seriesCount: 1,
    imageCount: 7,
    hasFinalPdf: false,
    hasAttachedDocuments: false,
    status: 'Pending',
    requestedAt: localDateIso(-40),
    startedAt: null,
    completedAt: null,
    sentToClientAt: null,
  },
  {
    id: 'request-ct',
    imagingOrderId: 'order-ct',
    imagingStudyId: 'study-ct',
    accessionNumber: 'CT-5005',
    modality: 'CT',
    clientId: 'client-5',
    clientDisplayName: 'Pat Davis',
    sourceCenterName: 'East Imaging',
    patientIdNumber: null,
    scheduledStartTime: localDateIso(0),
    referringDoctorName: null,
    seriesCount: 4,
    imageCount: 64,
    hasFinalPdf: false,
    hasAttachedDocuments: false,
    status: 'Pending',
    requestedAt: localDateIso(0),
    startedAt: null,
    completedAt: null,
    sentToClientAt: null,
  },
]

function caseDetails(overrides: Partial<InterpreterCase> = {}): InterpreterCase {
  return {
    requestId: 'request-dx',
    status: 'InProgress',
    requestedAt: localDateIso(0),
    startedAt: localDateIso(0),
    completedAt: null,
    clientId: 'client-1',
    clientDisplayName: 'Gabi Cohen',
    imagingOrderId: 'order-dx',
    accessionNumber: 'DX-1001',
    modality: 'DX',
    scheduledStartTime: localDateIso(0),
    referringDoctorName: 'Dr. Levin',
    technicianNotes: 'Positioning note',
    imagingStudyId: 'study-dx',
    studyInstanceUID: 'study-instance-dx',
    studyStatus: 'Completed',
    receivedAt: localDateIso(0),
    performedAt: localDateIso(0),
    referral: {
      id: 'referral-1',
      fileName: 'referral.pdf',
      contentType: 'application/pdf',
      fileSize: 1024,
    },
    series: [],
    report: null,
    hasFinalPdf: false,
    ...overrides,
  }
}

function CurrentPath() {
  const location = useLocation()
  const selectedRequestIds = (location.state as { selectedRequestIds?: string[] } | null)?.selectedRequestIds
  return (
    <>
      <output data-testid="current-path">{location.pathname}</output>
      <output data-testid="selected-request-ids">{selectedRequestIds?.join(',') ?? ''}</output>
    </>
  )
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/interpreter/requests']}>
      <div data-interpreter-viewer-surface="">
        <CurrentPath />
        <InterpreterRequests />
      </div>
    </MemoryRouter>,
  )
}

function mockFullscreenRequest() {
  const pathsAtRequest: string[] = []
  const requestFullscreen = vi.fn(() => {
    pathsAtRequest.push(screen.getByTestId('current-path').textContent ?? '')
    return Promise.resolve()
  })
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
    configurable: true,
    value: requestFullscreen,
  })
  return { requestFullscreen, pathsAtRequest }
}

const visibleRows = () => screen.getAllByTestId('interpreter-request-row')

describe('Interpreter interpretation queue', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
    mocks.getInterpretationRequests.mockResolvedValue(requests)
    mocks.getInterpretationCase.mockResolvedValue(caseDetails())
    mocks.getInterpretationPdf.mockResolvedValue(new Blob(['pdf'], { type: 'application/pdf' }))
    mocks.getReferral.mockResolvedValue(new Blob(['pdf'], { type: 'application/pdf' }))
    mocks.saveInterpretationReport.mockImplementation(async (
      _requestId: string,
      content: string,
      contentFormat: 'Structured',
    ) => ({
      id: 'report-1',
      content,
      contentFormat,
      createdAt: localDateIso(0),
      updatedAt: null,
    }))
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:interpreter-test'),
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    if (originalCreateObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL)
    } else {
      Reflect.deleteProperty(URL, 'createObjectURL')
    }
    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL)
    } else {
      Reflect.deleteProperty(URL, 'revokeObjectURL')
    }
    if (originalRequestFullscreen) {
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', originalRequestFullscreen)
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen')
    }
  })

  it('loads the assigned list and opens one examination from its row', async () => {
    renderPage()

    const rows = await screen.findAllByTestId('interpreter-request-row')
    expect(screen.getByRole('main')).toHaveAttribute('dir', 'ltr')
    expect(rows).toHaveLength(3)
    expect(screen.getByText('Found 3 examinations')).toBeInTheDocument()
    expect(mocks.getInterpretationRequests).toHaveBeenCalledOnce()

    const tableUnit = screen.getByTestId('interpreter-queue-table')
    expect(tableUnit).toHaveClass('rounded-md')
    expect(within(tableUnit).getByRole('group', { name: 'Interpretation queue filters' })).toBeInTheDocument()
    expect(within(tableUnit).getByRole('table')).toBeInTheDocument()
    expect(within(tableUnit).getByRole('button', { name: /New/ })).toHaveClass(
      'bg-blue-50',
      'text-blue-800',
      'rounded-t-md',
    )
    expect(screen.getByRole('button', { name: 'Search & filter' })).toHaveClass('rounded-md')
    for (const cell of within(tableUnit).getAllByRole('columnheader')) {
      expect(cell).toHaveClass('border-b', 'border-e', 'border-slate-200', 'text-start')
      expect(cell.closest('thead')).toHaveClass('text-blue-700', 'text-sm')
    }
    const attachedDocumentsAction = within(rows[0]).getByRole('button', { name: 'Documents & interpretation' })
    const interpretationAction = within(rows[1]).getByRole('button', { name: 'Interpretation' })
    for (const action of [attachedDocumentsAction, interpretationAction]) {
      expect(action).toHaveClass('inline-flex', 'items-center', 'gap-1.5', 'whitespace-nowrap')
      expect(action.querySelector('svg')).toHaveClass('lucide-file-text', 'shrink-0')
    }
    for (const cell of within(tableUnit).getAllByRole('cell')) {
      expect(cell).toHaveClass('border-b', 'border-e', 'border-slate-200')
    }

    fireEvent.click(within(rows[0]).getByText('Gabi Cohen'))
    expect(screen.getByTestId('current-path')).toHaveTextContent('/interpreter/requests/request-dx')
    expect(screen.getByTestId('selected-request-ids')).toHaveTextContent('request-dx')
  })

  it('starts ordered background loading only for new examinations', async () => {
    const startBackgroundQueue = vi.spyOn(
      getInterpreterMediaPreloadManager(),
      'startBackgroundQueue',
    )
    renderPage()

    await screen.findAllByTestId('interpreter-request-row')

    expect(startBackgroundQueue).toHaveBeenCalledWith([
      'request-dx',
      'request-us',
      'request-ct',
    ])
  })

  it('filters New, In Progress, and Finished using the workflow and delivery fields', async () => {
    renderPage()
    await screen.findAllByTestId('interpreter-request-row')

    expect(visibleRows()).toHaveLength(3)
    expect(screen.getByText('Gabi Cohen')).toBeInTheDocument()
    expect(screen.getByText('Mira Cohen')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /In Progress/ }))
    expect(visibleRows()).toHaveLength(1)
    expect(screen.getByText('Gabi Levi')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Finished/ }))
    expect(visibleRows()).toHaveLength(1)
    expect(screen.getByText('Alex Cohen')).toBeInTheDocument()
    expect(within(visibleRows()[0]).getByRole('button', { name: 'Interpretation' })).toBeInTheDocument()
  })

  it('filters modality, requested date, patient/accession search, and sending center', async () => {
    renderPage()
    await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(screen.getByRole('button', { name: 'Search & filter' }))
    expect(screen.getByPlaceholderText('Search by patient name, ID, or exam number...')).toHaveClass('rounded-md')
    expect(screen.getByLabelText('Sending imaging center')).toHaveClass('rounded-md')

    fireEvent.change(screen.getByLabelText('Examination type'), { target: { value: 'xray' } })
    expect(visibleRows()).toHaveLength(1)

    fireEvent.change(screen.getByLabelText('Date period'), { target: { value: 'today' } })
    expect(visibleRows()).toHaveLength(1)

    fireEvent.change(screen.getByPlaceholderText('Search by patient name, ID, or exam number...'), {
      target: { value: '  gAbI ' },
    })
    expect(visibleRows()).toHaveLength(1)
    expect(screen.getByText('Gabi Cohen')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Sending imaging center'), { target: { value: 'South Imaging' } })
    expect(screen.queryAllByTestId('interpreter-request-row')).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(visibleRows()).toHaveLength(3)
  })

  it('searches patient ID with leading zeros alongside status and existing filters', async () => {
    renderPage()
    await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(screen.getByRole('button', { name: 'Search & filter' }))
    const searchInput = screen.getByPlaceholderText('Search by patient name, ID, or exam number...')
    fireEvent.change(searchInput, { target: { value: '001234567' } })

    expect(visibleRows()).toHaveLength(1)
    expect(screen.getByText('Gabi Cohen')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Examination type'), { target: { value: 'xray' } })
    fireEvent.change(screen.getByLabelText('Date period'), { target: { value: 'today' } })
    fireEvent.change(screen.getByLabelText('Sending imaging center'), { target: { value: 'North Imaging' } })
    expect(visibleRows()).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: /In Progress/ }))
    expect(screen.queryAllByTestId('interpreter-request-row')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: /New/ }))
    expect(visibleRows()).toHaveLength(1)
  })

  it('selects without opening and opens a single selected examination from View', async () => {
    const fullscreen = mockFullscreenRequest()
    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    const viewButton = screen.getByRole('button', { name: 'View' })
    expect(within(rows[0]).getByRole('checkbox')).toHaveClass('rounded-md')
    expect(viewButton).toBeDisabled()

    fireEvent.click(within(rows[0]).getByRole('checkbox'))
    expect(screen.getByTestId('current-path')).toHaveTextContent('/interpreter/requests')
    expect(viewButton).toBeEnabled()
    fireEvent.click(viewButton)
    expect(fullscreen.requestFullscreen).toHaveBeenCalledOnce()
    expect(fullscreen.pathsAtRequest).toEqual(['/interpreter/requests'])
    expect(screen.getByTestId('current-path')).toHaveTextContent('/interpreter/requests/request-dx')
    expect(screen.getByTestId('selected-request-ids')).toHaveTextContent('request-dx')
  })

  it('opens selected examinations together in the viewer', async () => {
    const fullscreen = mockFullscreenRequest()
    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')

    fireEvent.click(within(rows[0]).getByRole('checkbox'))
    fireEvent.click(within(rows[1]).getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'View' }))

    expect(fullscreen.requestFullscreen).toHaveBeenCalledOnce()
    expect(fullscreen.pathsAtRequest).toEqual(['/interpreter/requests'])
    expect(screen.getByTestId('current-path')).toHaveTextContent('/interpreter/requests/request-dx')
    expect(screen.getByTestId('selected-request-ids')).toHaveTextContent('request-dx,request-us')
  })

  it('requests fullscreen from the table row before navigating to the viewer', async () => {
    const fullscreen = mockFullscreenRequest()
    renderPage()

    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(rows[0])

    expect(fullscreen.requestFullscreen).toHaveBeenCalledOnce()
    expect(fullscreen.pathsAtRequest).toEqual(['/interpreter/requests'])
    expect(screen.getByTestId('current-path')).toHaveTextContent('/interpreter/requests/request-dx')
  })

  it('continues to the page-size viewer when the browser rejects fullscreen', async () => {
    const fullscreen = mockFullscreenRequest()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fullscreen.requestFullscreen.mockRejectedValueOnce(new Error('Fullscreen denied'))
    renderPage()

    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(rows[0])

    expect(screen.getByTestId('current-path')).toHaveTextContent('/interpreter/requests/request-dx')
    await waitFor(() => expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('opening it at page size.'),
      expect.any(Error),
    ))
  })

  it('shows an empty state for unmatched filters and resets search controls', async () => {
    renderPage()
    await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(screen.getByRole('button', { name: 'Search & filter' }))
    fireEvent.change(screen.getByPlaceholderText('Search by patient name, ID, or exam number...'), {
      target: { value: 'no-such-exam' },
    })

    expect(await screen.findByText('No examinations match the selected filters.')).toBeInTheDocument()
    expect(screen.getByText('Found 0 examinations')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(visibleRows()).toHaveLength(3)
  })

  it('shows a Medical Imaging unavailable state for the API 403 without crashing', async () => {
    mocks.getInterpretationRequests.mockRejectedValue(
      new ApiError('medical_imaging_unavailable', 403, { error: 'medical_imaging_unavailable' }),
    )

    renderPage()

    expect(await screen.findByText('Medical Imaging is unavailable')).toBeInTheDocument()
    expect(screen.getByText('Medical Imaging is not enabled for this account. Contact your administrator.')).toBeInTheDocument()
    expect(screen.queryByTestId('interpreter-request-row')).not.toBeInTheDocument()
  })

  it('shows a distinct unauthorized state for other 403 responses', async () => {
    mocks.getInterpretationRequests.mockRejectedValue(
      new ApiError('Forbidden', 403, { forbidden: true }),
    )

    renderPage()

    expect(await screen.findByText('Interpreter access is unavailable')).toBeInTheDocument()
    expect(screen.getByText('Your account is not authorized to access these interpretation requests. Contact your administrator.')).toBeInTheDocument()
  })

  it('shows a request error state for network failures', async () => {
    mocks.getInterpretationRequests.mockRejectedValue(new TypeError('Network unavailable'))

    renderPage()

    expect(await screen.findByText('We could not load the examinations')).toBeInTheDocument()
    expect(screen.getByText('The assigned examinations could not be loaded right now.')).toBeInTheDocument()
  })

  it('shows the empty state for a successful empty list', async () => {
    mocks.getInterpretationRequests.mockResolvedValue([])

    renderPage()

    expect(await screen.findByText('No examinations are currently waiting for interpretation')).toBeInTheDocument()
    expect(screen.getByText('Found 0 examinations')).toBeInTheDocument()
  })

  it('supports RTL layout and keeps search controls available in Hebrew', async () => {
    await i18n.changeLanguage('he')
    renderPage()

    const main = await screen.findByRole('main')
    expect(main).toHaveAttribute('dir', 'rtl')
    fireEvent.click(screen.getByRole('button', { name: 'חיפוש וסינון' }))
    expect(screen.getByPlaceholderText('חיפוש לפי שם מטופל, ת״ז או מספר בדיקה…')).toBeInTheDocument()
    expect(screen.getByLabelText('סוג בדיקה')).toBeInTheDocument()
    const tableUnit = screen.getByTestId('interpreter-queue-table')
    expect(within(tableUnit).getByRole('button', { name: /חדש/ })).toHaveClass(
      'bg-blue-50',
      'text-blue-800',
      'rounded-t-md',
    )
    for (const cell of within(tableUnit).getAllByRole('columnheader')) {
      expect(cell).toHaveClass('text-start')
      expect(cell.closest('thead')).toHaveClass('text-blue-700', 'text-sm')
    }
  })

  it('keeps status counter colors and larger labels when each zero-count tab is active', async () => {
    mocks.getInterpretationRequests.mockResolvedValue([])
    renderPage()

    const statuses = [
      { label: 'New', color: 'text-red-700' },
      { label: 'In Progress', color: 'text-orange-800' },
      { label: 'Finished', color: 'text-green-800' },
    ]

    for (const status of statuses) {
      const tab = await screen.findByRole('button', { name: new RegExp(status.label, 'i') })
      fireEvent.click(tab)

      expect(tab).toHaveClass('bg-blue-50', 'border-b-white')
      expect(within(tab).getByText(status.label)).toHaveClass('text-base')
      expect(within(tab).getByText('0')).toHaveClass(status.color)
    }
  })

  it('opens the details dialog without opening the row or changing its selection', async () => {
    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Documents & interpretation' }))

    expect(await screen.findByRole('dialog', { name: 'Order and interpretation details' })).toBeInTheDocument()
    expect(screen.getByTestId('current-path')).toHaveTextContent('/interpreter/requests')
    expect(within(rows[0]).getByRole('checkbox')).not.toBeChecked()
    expect(mocks.getInterpretationCase).toHaveBeenCalledWith('request-dx')
  })

  it('opens the final interpretation PDF in a separate tab and keeps the download action', async () => {
    mocks.getInterpretationCase.mockResolvedValue(caseDetails({
      status: 'Completed',
      hasFinalPdf: true,
    }))
    const reportWindow = Object.assign(Object.create(window), {
      location: { href: 'about:blank' },
      opener: window,
      close: vi.fn(),
    }) as WindowProxy
    const openWindow = vi.spyOn(window, 'open').mockReturnValue(reportWindow)
    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Documents & interpretation' }))
    await screen.findByRole('dialog')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Interpretation' }))
    fireEvent.click(screen.getByRole('button', { name: 'View PDF' }))

    await waitFor(() => expect(reportWindow.location.href).toBe('blob:interpreter-test'))
    expect(openWindow).toHaveBeenCalledWith('', '_blank')
    expect(reportWindow.opener).toBeNull()
    expect(mocks.getInterpretationPdf).toHaveBeenCalledWith('request-dx')
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeInTheDocument()
    expect(screen.queryByTitle('Final interpretation')).not.toBeInTheDocument()
  })

  it('opens an existing report draft for continued editing', async () => {
    mocks.getInterpretationCase.mockResolvedValue(caseDetails({
      report: {
        id: 'draft-1',
        content: 'Existing draft content',
        contentFormat: 'PlainText',
        createdAt: localDateIso(-1),
        updatedAt: null,
      },
    }))
    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Documents & interpretation' }))
    await screen.findByRole('dialog')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Interpretation' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue draft' }))

    expect(screen.getByDisplayValue('Existing draft content')).toBeInTheDocument()
  })

  it('passes examination date and interpreter defaults to a new dashboard report', async () => {
    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Documents & interpretation' }))
    await screen.findByRole('dialog')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Interpretation' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create interpretation document' }))

    expect(await screen.findByTestId('report-default-date')).toHaveTextContent(
      getStructuredExamDateValue(caseDetails().performedAt),
    )
    expect(screen.getByTestId('report-default-interpreter')).toHaveTextContent('Interpreter')
  })

  it('expands referral, technician notes, and previous-study sections in the dialog', async () => {
    const previousRequest: InterpreterRequestListItem = {
      ...requests[0],
      id: 'request-dx-previous',
      accessionNumber: 'DX-0999',
      scheduledStartTime: localDateIso(-10),
      hasFinalPdf: true,
    }
    mocks.getInterpretationRequests.mockResolvedValue([requests[0], previousRequest])
    mocks.getInterpretationCase.mockResolvedValue(caseDetails())
    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Documents & interpretation' }))
    await screen.findByRole('dialog')

    fireEvent.click(screen.getByRole('button', { name: 'Referral from physician' }))
    expect(screen.getByText('Dr. Levin')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'View referral' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Technician Notes' }))
    expect(screen.getByText('Positioning note')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Previous examinations / interpretations and comparison' }))
    expect(screen.getByText('DX-0999')).toBeInTheDocument()
    expect(screen.getByText(/Image comparison is not available in this dashboard/)).toBeInTheDocument()
  })

  it('shows the Hebrew dialog details and opens the referral in a separate tab', async () => {
    await i18n.changeLanguage('he')
    const referralWindow = Object.assign(Object.create(window), {
      location: { href: 'about:blank' },
      opener: window,
      close: vi.fn(),
    }) as WindowProxy
    const openWindow = vi.spyOn(window, 'open').mockReturnValue(referralWindow)

    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'מסמכים ופענוח' }))

    const dialog = await screen.findByRole('dialog', { name: 'פרטי הזמנה ופענוח' })
    expect(within(dialog).getByRole('heading', { name: 'פרטי הזמנה ופענוח' })).toBeInTheDocument()
    expect(within(dialog).getByRole('heading', { name: 'מידע רפואי' })).toBeInTheDocument()
    expect(within(dialog).queryByText('פרטים לגבי הייעוץ המבוקש')).not.toBeInTheDocument()

    const accessionLabel = within(dialog).getByText('מספר בדיקה')
    expect(accessionLabel.parentElement).toHaveClass('text-right')
    expect(accessionLabel.nextElementSibling).toHaveAttribute('dir', 'ltr')
    expect(accessionLabel.nextElementSibling).toHaveClass('text-right')

    fireEvent.click(within(dialog).getByRole('button', { name: 'הפניה מרופא' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'צפה בהפניה' }))
    await waitFor(() => {
      expect(mocks.getReferral).toHaveBeenCalledWith('request-dx')
      expect(referralWindow.location.href).toBe('blob:interpreter-test')
    })
    expect(openWindow).toHaveBeenCalledWith('', '_blank')
    expect(referralWindow.opener).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'הפניה מרופא' })).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(within(dialog).getByRole('button', { name: 'הערות טכנאי' }))
    const technicianNote = within(dialog).getByText('Positioning note')
    expect(technicianNote.parentElement).toHaveClass('text-blue-900')
    expect(technicianNote.parentElement).not.toHaveClass('border', 'bg-slate-50')

    fireEvent.click(within(dialog).getByRole('button', { name: 'בדיקות / פענוחים קודמים והשוואה' }))
    expect(within(dialog).getByText('לא נמצאו בדיקות קודמות של מטופל זה שהוקצו לך.')).toHaveClass('text-red-900')
    expect(within(dialog).getByRole('button', { name: 'סגור' })).toHaveClass('rounded-md', 'border-red-300')
  })

  it('moves a completed unsent interpretation with its final PDF into Finished immediately', async () => {
    mocks.getInterpretationRequests.mockResolvedValue([requests[0]])
    mocks.getInterpretationCase.mockResolvedValue(caseDetails({
      report: {
        id: 'draft-1',
        content: 'Ready interpretation',
        contentFormat: 'PlainText',
        createdAt: localDateIso(-1),
        updatedAt: null,
      },
    }))
    mocks.completeInterpretation.mockResolvedValue({
      requestId: 'request-dx',
      status: 'Completed',
      startedAt: localDateIso(-1),
      completedAt: localDateIso(0),
    })

    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Documents & interpretation' }))
    await screen.findByRole('dialog')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Interpretation' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue draft' }))
    fireEvent.click(screen.getByRole('button', { name: 'Complete interpretation' }))

    await waitFor(() => expect(mocks.completeInterpretation).toHaveBeenCalledOnce())
    const savedDraftCall = mocks.saveInterpretationReport.mock.calls[0]
    expect(savedDraftCall[0]).toBe('request-dx')
    expect(savedDraftCall[2]).toBe('Structured')
    expect(JSON.parse(savedDraftCall[1]).free.content).toBe('Ready interpretation')
    expect(await screen.findByText('Interpretation completed and available.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    const finishedTab = screen.getByRole('button', { name: /Finished/ })
    expect(finishedTab).toHaveTextContent('1')
    fireEvent.click(finishedTab)

    expect(visibleRows()).toHaveLength(1)
    expect(screen.getByText('Gabi Cohen')).toBeInTheDocument()
    expect(mocks.getInterpretationRequests).toHaveBeenCalledOnce()
  })

  it('shows the PDF preparation loader until completion returns', async () => {
    let resolveCompletion: (value: {
      requestId: string
      status: 'Completed'
      startedAt: string
      completedAt: string
    }) => void = () => undefined
    mocks.getInterpretationRequests.mockResolvedValue([requests[0]])
    mocks.getInterpretationCase.mockResolvedValue(caseDetails({
      report: {
        id: 'draft-1',
        content: 'Ready interpretation',
        contentFormat: 'PlainText',
        createdAt: localDateIso(-1),
        updatedAt: null,
      },
    }))
    mocks.completeInterpretation.mockImplementation(() => new Promise(resolve => {
      resolveCompletion = resolve
    }))

    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Documents & interpretation' }))
    await screen.findByRole('dialog')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Interpretation' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue draft' }))
    fireEvent.click(screen.getByRole('button', { name: 'Complete interpretation' }))

    expect(await screen.findByRole('button', { name: 'Generating interpretation document…' })).toBeDisabled()
    expect(mocks.saveInterpretationReport).toHaveBeenCalledOnce()
    expect(mocks.completeInterpretation).toHaveBeenCalledOnce()

    resolveCompletion({
      requestId: 'request-dx',
      status: 'Completed',
      startedAt: localDateIso(-1),
      completedAt: localDateIso(0),
    })
    expect(await screen.findByText('Interpretation completed and available.')).toBeInTheDocument()
  })

  it('keeps the saved draft available and explains a PDF generation failure', async () => {
    mocks.getInterpretationRequests.mockResolvedValue([requests[0]])
    mocks.getInterpretationCase.mockResolvedValue(caseDetails({
      report: {
        id: 'draft-1',
        content: 'Latest interpretation text',
        contentFormat: 'PlainText',
        createdAt: localDateIso(-1),
        updatedAt: null,
      },
    }))
    mocks.completeInterpretation.mockRejectedValue(new ApiError(
      'interpretation_pdf_generation_failed',
      500,
      { error: 'interpretation_pdf_generation_failed' },
    ))

    renderPage()
    const rows = await screen.findAllByTestId('interpreter-request-row')
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Documents & interpretation' }))
    await screen.findByRole('dialog')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Interpretation' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue draft' }))
    fireEvent.click(screen.getByRole('button', { name: 'Complete interpretation' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The PDF could not be generated. Your draft is still saved; try again or contact support.',
    )
    expect(screen.getByRole('textbox', { name: 'Draft body' })).toHaveValue('Latest interpretation text')
    expect(mocks.saveInterpretationReport).toHaveBeenCalledOnce()
    expect(mocks.completeInterpretation).toHaveBeenCalledOnce()
  })
})
