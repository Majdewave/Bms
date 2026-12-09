// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { InterpreterCase } from '@/api/interpreterPortal'
import { getStructuredExamDateValue } from '@/components/interpreter/interpretationReportDraft'
import i18n from '@/i18n'

const mocks = vi.hoisted(() => ({
  getInterpretationCase: vi.fn(),
  getInterpretationAnnotations: vi.fn(),
  saveInterpretationReport: vi.fn(),
}))

vi.mock('@/api/interpreterPortal', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/interpreterPortal')>()),
  getInterpretationCase: mocks.getInterpretationCase,
  getInterpretationAnnotations: mocks.getInterpretationAnnotations,
  saveInterpretationReport: mocks.saveInterpretationReport,
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'interpreter-1', businessId: 'business-1', name: 'Dr. Alex Interpreter' } }),
}))

vi.mock('@/components/imaging/DicomViewer', () => ({
  default: (props: {
    activeStudyId?: string
    workspaceStudies?: Array<{ requestId: string }>
    workspacePanelOpen?: boolean
    workspacePanelContent?: ReactNode
    onActiveStudyChange?: (requestId: string) => void
    onOpenReport?: (requestId: string) => void
    onBackToExaminations?: () => void
  }) => (
    <div data-testid="mock-viewer">
      <div data-testid="active-study">{props.activeStudyId}</div>
      <div data-testid="workspace-study-count">{props.workspaceStudies?.length ?? 0}</div>
      <button type="button" onClick={() => props.onOpenReport?.(props.activeStudyId ?? '')}>Open report</button>
      <button type="button" onClick={() => props.onBackToExaminations?.()}>Back to requests</button>
      <button type="button" onClick={() => props.onActiveStudyChange?.('request-a')}>Switch to A</button>
      <button type="button" onClick={() => props.onActiveStudyChange?.('request-b')}>Switch to B</button>
      <button type="button" onClick={() => props.onActiveStudyChange?.('request-c')}>Switch to C</button>
      <div hidden={!props.workspacePanelOpen}>{props.workspacePanelContent}</div>
    </div>
  ),
}))

vi.mock('@/components/interpreter/InterpretationReportEditor', () => ({
  default: (props: {
    value: {
      free: { content: string; templateId: string }
      [key: string]: unknown
    }
    defaults: { examDate: string; interpreterName: string }
    onChange: (draft: {
      free: { content: string; templateId: string }
      [key: string]: unknown
    }) => void
  }) => (
    <div>
      <span data-testid="report-default-date">{props.defaults.examDate}</span>
      <span data-testid="report-default-interpreter">{props.defaults.interpreterName}</span>
      <select
        aria-label="Report template"
        value={props.value.free.templateId}
        onChange={(event) => props.onChange({
          ...props.value,
          free: {
            ...props.value.free,
            templateId: event.target.value,
            content: `template:${event.target.value}`,
          },
        })}
      >
        <option value="">Choose template</option>
        <option value="template-a">Template A</option>
        <option value="template-b">Template B</option>
        <option value="template-c">Template C</option>
      </select>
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

vi.mock('@/components/PdfViewerModal', () => ({ default: () => null }))

import InterpreterCasePage from './Case'

const receivedAt = '2026-12-01T10:00:00.000Z'

function caseDetails(requestId: string): InterpreterCase {
  const suffix = requestId.slice(-1).toUpperCase()
  return {
    requestId,
    status: 'InProgress',
    requestedAt: receivedAt,
    startedAt: receivedAt,
    completedAt: null,
    clientId: requestId === 'request-c' ? 'patient-c' : 'patient-ab',
    clientDisplayName: requestId === 'request-c' ? 'Patient C' : 'Patient A-B',
    imagingOrderId: `order-${suffix}`,
    accessionNumber: `EXAM-${suffix}`,
    modality: 'DX',
    scheduledStartTime: receivedAt,
    referringDoctorName: null,
    technicianNotes: null,
    imagingStudyId: `study-${suffix}`,
    studyInstanceUID: `study-instance-${suffix}`,
    studyStatus: 'Completed',
    receivedAt,
    performedAt: receivedAt,
    referral: null,
    series: [{
      id: `series-${suffix}`,
      seriesInstanceUID: `series-instance-${suffix}`,
      modality: 'DX',
      seriesNumber: 1,
      seriesDescription: `Series ${suffix}`,
      instances: [{
        id: `instance-${suffix}`,
        sopInstanceUID: `sop-${suffix}`,
        sopClassUID: `class-${suffix}`,
        instanceNumber: 1,
        fileSizeBytes: 1024,
      }],
    }],
    report: requestId === 'request-b' || requestId === 'request-c'
      ? {
          id: `report-${suffix}`,
          content: `saved draft ${suffix}`,
          contentFormat: 'Html',
          createdAt: receivedAt,
          updatedAt: receivedAt,
        }
      : null,
    hasFinalPdf: false,
    viewerSessionToken: `token-${suffix}`,
  }
}

describe('Interpreter case report workspace', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
    mocks.getInterpretationCase.mockImplementation(async (requestId: string) => caseDetails(requestId))
    mocks.getInterpretationAnnotations.mockResolvedValue([])
    mocks.saveInterpretationReport.mockImplementation(async (_requestId: string, content: string, contentFormat: 'Structured') => ({
      id: 'saved-report',
      content,
      contentFormat,
      createdAt: receivedAt,
      updatedAt: receivedAt,
    }))
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps unsaved report text and template selection scoped to each active examination', async () => {
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/interpreter/requests/request-a',
        state: { selectedRequestIds: ['request-a', 'request-b', 'request-c'] },
      }]}>
        <Routes>
          <Route path="/interpreter/requests/:requestId" element={<InterpreterCasePage />} />
        </Routes>
      </MemoryRouter>,
    )

    await screen.findByTestId('mock-viewer')
    await waitFor(() => expect(screen.getByTestId('workspace-study-count')).toHaveTextContent('3'))

    fireEvent.click(screen.getByRole('button', { name: 'Open report' }))
    const reportPanel = screen.getByTestId('mock-viewer').lastElementChild as HTMLElement
    expect(within(reportPanel).getByTestId('report-default-date')).toHaveTextContent(
      getStructuredExamDateValue(receivedAt),
    )
    expect(within(reportPanel).getByTestId('report-default-interpreter')).toHaveTextContent('Dr. Alex Interpreter')
    const draftBody = within(reportPanel).getByRole('textbox', { name: 'Draft body' })
    fireEvent.change(within(reportPanel).getByLabelText('Report template'), { target: { value: 'template-a' } })
    fireEvent.change(draftBody, { target: { value: 'unsaved report A' } })
    fireEvent.click(within(reportPanel).getByRole('button', { name: 'Back to viewer' }))

    fireEvent.click(screen.getByRole('button', { name: 'Switch to B' }))
    expect(screen.getByTestId('active-study')).toHaveTextContent('request-b')
    fireEvent.click(screen.getByRole('button', { name: 'Open report' }))
    const bPanel = screen.getByTestId('mock-viewer').lastElementChild as HTMLElement
    expect(within(bPanel).getByRole('textbox', { name: 'Draft body' })).toHaveValue('saved draft B')
    fireEvent.change(within(bPanel).getByLabelText('Report template'), { target: { value: 'template-b' } })
    fireEvent.change(within(bPanel).getByRole('textbox', { name: 'Draft body' }), {
      target: { value: 'unsaved report B' },
    })
    fireEvent.click(within(bPanel).getByRole('button', { name: 'Back to viewer' }))

    fireEvent.click(screen.getByRole('button', { name: 'Switch to C' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open report' }))
    const cPanel = screen.getByTestId('mock-viewer').lastElementChild as HTMLElement
    expect(within(cPanel).getByRole('textbox', { name: 'Draft body' })).toHaveValue('saved draft C')
    fireEvent.click(within(cPanel).getByRole('button', { name: 'Back to viewer' }))

    fireEvent.click(screen.getByRole('button', { name: 'Switch to A' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open report' }))
    const restoredAPanel = screen.getByTestId('mock-viewer').lastElementChild as HTMLElement
    expect(within(restoredAPanel).getByRole('textbox', { name: 'Draft body' })).toHaveValue('unsaved report A')
    expect(within(restoredAPanel).getByLabelText('Report template')).toHaveValue('template-a')

    fireEvent.click(within(restoredAPanel).getByRole('button', { name: 'Back to viewer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Switch to B' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open report' }))
    const restoredBPanel = screen.getByTestId('mock-viewer').lastElementChild as HTMLElement
    expect(within(restoredBPanel).getByRole('textbox', { name: 'Draft body' })).toHaveValue('unsaved report B')
    expect(within(restoredBPanel).getByLabelText('Report template')).toHaveValue('template-b')

    fireEvent.click(within(restoredBPanel).getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(mocks.saveInterpretationReport).toHaveBeenCalledWith(
      'request-b',
      expect.stringContaining('unsaved report B'),
      'Structured',
      expect.any(Function),
    ))
  })

  it('keeps fullscreen on continue editing and waits for fullscreen exit before returning', async () => {
    let fullscreenElement: Element | null = null
    let resolveExit!: () => void
    let resolveSave!: () => void
    const originalFullscreenElement = Object.getOwnPropertyDescriptor(document, 'fullscreenElement')
    const originalExitFullscreen = Object.getOwnPropertyDescriptor(document, 'exitFullscreen')
    const exitFullscreen = vi.fn(() => new Promise<void>((resolve) => {
      resolveExit = () => {
        fullscreenElement = null
        resolve()
      }
    }))
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => fullscreenElement,
    })
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: exitFullscreen,
    })
    mocks.saveInterpretationReport.mockImplementation((_requestId: string, content: string, contentFormat: 'Structured') => (
      new Promise((resolve) => {
        resolveSave = () => resolve({
          id: 'saved-report',
          content,
          contentFormat,
          createdAt: receivedAt,
          updatedAt: receivedAt,
        })
      })
    ))

    try {
      const { container } = render(
        <MemoryRouter initialEntries={['/interpreter/requests/request-a']}>
          <div data-interpreter-viewer-surface="">
            <Routes>
              <Route path="/interpreter/requests/:requestId" element={<InterpreterCasePage />} />
              <Route path="/interpreter/requests" element={<div data-testid="requests-route">Requests</div>} />
            </Routes>
          </div>
        </MemoryRouter>,
      )

      await screen.findByTestId('mock-viewer')
      fullscreenElement = container.querySelector('[data-interpreter-viewer-surface]')
      fireEvent.click(screen.getByRole('button', { name: 'Open report' }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Draft body' }), {
        target: { value: 'unsaved report' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Back to requests' }))
      fireEvent.click(screen.getByRole('button', { name: 'Continue editing' }))

      expect(exitFullscreen).not.toHaveBeenCalled()
      expect(fullscreenElement).toBe(container.querySelector('[data-interpreter-viewer-surface]'))

      fireEvent.click(screen.getByRole('button', { name: 'Back to requests' }))
      fireEvent.click(screen.getByRole('button', { name: 'Save and return' }))
      await waitFor(() => expect(mocks.saveInterpretationReport).toHaveBeenCalledTimes(1))
      expect(exitFullscreen).not.toHaveBeenCalled()

      resolveSave()
      await waitFor(() => expect(exitFullscreen).toHaveBeenCalledTimes(1))
      expect(screen.queryByTestId('requests-route')).not.toBeInTheDocument()

      resolveExit()
      await screen.findByTestId('requests-route')
    } finally {
      if (originalFullscreenElement) {
        Object.defineProperty(document, 'fullscreenElement', originalFullscreenElement)
      } else {
        Reflect.deleteProperty(document, 'fullscreenElement')
      }
      if (originalExitFullscreen) {
        Object.defineProperty(document, 'exitFullscreen', originalExitFullscreen)
      } else {
        Reflect.deleteProperty(document, 'exitFullscreen')
      }
    }
  })
})
