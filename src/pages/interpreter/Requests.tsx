import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  FileEdit,
  FileSearch,
  FileText,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Stethoscope,
  X,
} from 'lucide-react'

import { useAuth } from '@/contexts/AuthContext'
import {
  completeInterpretation,
  getInterpretationCase,
  getInterpretationPdf,
  getInterpretationRequests,
  getReferral,
  saveInterpretationReport,
  type InterpreterCase as InterpreterCaseData,
  type InterpreterRequestListItem,
} from '@/api/interpreterPortal'
import { ApiError } from '@/api/apiClient'
import InterpretationReportEditor from '@/components/interpreter/InterpretationReportEditor'
import {
  createEmptyInterpretationReportDraft,
  decodeInterpretationReportDraft,
  encodeInterpretationReportDraft,
  getStructuredExamDateValue,
  hasInterpretationReportDraftState,
  hasMeaningfulInterpretationReportDraft,
  interpretationReportDraftSnapshot,
  type InterpretationReportDraft,
} from '@/components/interpreter/interpretationReportDraft'
import {
  filterInterpreterRequests,
  hasOtherInterpreterModalities,
  isInInterpreterQueue,
  type InterpreterDateFilter,
  type InterpreterModalityFilter,
  type InterpreterQueueFilter,
} from '@/utils/interpreterRequestFilters'
import { getInterpreterMediaPreloadManager } from './interpreterMediaPreloadManager'
import {
  logInterpreterActionTiming,
  startInterpreterActionTiming,
  timeInterpreterRequest,
  type InterpreterActionTiming,
} from '@/utils/interpreterActionTiming'

function localDateValue(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function formatExamDate(value: string, language: string) {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return value
  }

  return new Intl.DateTimeFormat(language, { dateStyle: 'short' }).format(date)
}

function modalityLabel(modality: string, t: (key: string) => string) {
  const normalized = modality.trim().toUpperCase()
  if (normalized === 'ECHO' || normalized === 'ECG' || normalized === 'US-ECHO') {
    return t('interpreter.modality.echo')
  }
  if (normalized === 'CR' || normalized === 'DR' || normalized === 'XR') return 'DX'
  return normalized
}

type RequestsLoadError = 'forbidden' | 'featureUnavailable' | 'load'

function isMedicalImagingUnavailable(error: unknown) {
  return error instanceof ApiError &&
    error.status === 403 &&
    typeof error.response === 'object' &&
    error.response !== null &&
    'error' in error.response &&
    error.response.error === 'medical_imaging_unavailable'
}

function requestViewerFullscreen() {
  const viewerSurface = document.querySelector<HTMLElement>('[data-interpreter-viewer-surface]')
  if (!viewerSurface || typeof viewerSurface.requestFullscreen !== 'function') {
    console.warn('Fullscreen is unavailable for the interpreter viewer; opening it at page size.')
    return
  }

  try {
    void viewerSurface.requestFullscreen().then(() => {
      if (document.fullscreenElement !== viewerSurface) {
        console.warn('Fullscreen request completed without entering fullscreen; opening the viewer at page size.')
      }
    }).catch((error: unknown) => {
      console.warn('Could not open the interpreter viewer in fullscreen; opening it at page size.', error)
    })
  } catch (error) {
    console.warn('Could not request interpreter viewer fullscreen; opening it at page size.', error)
  }
}

type RequestDetailsSection = 'report' | 'referral' | 'technician' | 'history'

type InlinePreview = {
  historyRequestId: string
  title: string
  contentType: string
  blob: Blob
}

function RequestDetailsModal({
  request,
  previousRequests,
  onClose,
  onRequestUpdated,
}: {
  request: InterpreterRequestListItem
  previousRequests: InterpreterRequestListItem[]
  onClose: () => void
  onRequestUpdated: (requestId: string, changes: Partial<InterpreterRequestListItem>) => void
}) {
  const { user } = useAuth()
  const { t, i18n } = useTranslation()
  const [caseData, setCaseData] = useState<InterpreterCaseData | null>(null)
  const [loadingCase, setLoadingCase] = useState(true)
  const [caseLoadFailed, setCaseLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [openSection, setOpenSection] = useState<RequestDetailsSection | null>(null)
  const [reportEditorOpen, setReportEditorOpen] = useState(false)
  const [reportDraft, setReportDraft] = useState<InterpretationReportDraft>(
    createEmptyInterpretationReportDraft,
  )
  const reportDraftRef = useRef(reportDraft)
  reportDraftRef.current = reportDraft
  const [savingReport, setSavingReport] = useState(false)
  const [completingReport, setCompletingReport] = useState(false)
  const [completionPdfPending, setCompletionPdfPending] = useState(false)
  const reportActionTimingRef = useRef<InterpreterActionTiming | null>(null)
  const [openingReportPdf, setOpeningReportPdf] = useState(false)
  const [openingReferral, setOpeningReferral] = useState(false)
  const [reportMessage, setReportMessage] = useState<string | null>(null)
  const [reportError, setReportError] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [downloadLoading, setDownloadLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewErrorLocation, setPreviewErrorLocation] = useState<{
    section: RequestDetailsSection
    historyRequestId?: string
  } | null>(null)
  const [preview, setPreview] = useState<InlinePreview | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)

  useEffect(() => {
    if (savingReport || completingReport || !reportActionTimingRef.current) return
    const timing = reportActionTimingRef.current
    reportActionTimingRef.current = null
    logInterpreterActionTiming(timing)
  }, [completingReport, savingReport])

  useEffect(() => {
    let active = true
    setLoadingCase(true)
    setCaseLoadFailed(false)
    setCaseData(null)
    setOpenSection(null)
    setReportEditorOpen(false)
    getInterpretationCase(request.id)
      .then(data => {
        if (!active) return
        setCaseData(data)
        setReportDraft(decodeInterpretationReportDraft(data.report))
      })
      .catch(loadError => {
        console.error('Failed to load interpreter request details', loadError)
        if (active) setCaseLoadFailed(true)
      })
      .finally(() => {
        if (active) setLoadingCase(false)
      })

    return () => {
      active = false
    }
  }, [request.id, loadAttempt])

  useEffect(() => {
    if (!preview) {
      setPreviewUrl(null)
      return
    }

    const url = URL.createObjectURL(preview.blob)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [preview])

  const isBusy = savingReport || completingReport || openingReportPdf || openingReferral || previewLoading || downloadLoading

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isBusy) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isBusy, onClose])

  const toggleSection = (section: RequestDetailsSection) => {
    setOpenSection(current => current === section ? null : section)
    setPreview(null)
    setPreviewError(null)
    setPreviewErrorLocation(null)
  }

  const handlePreviewPdf = async (
    requestId: string,
    title: string,
    historyRequestId: string,
  ) => {
    if (previewLoading) return
    try {
      setPreviewLoading(true)
      setPreviewError(null)
      setPreviewErrorLocation(null)
      const blob = await getInterpretationPdf(requestId)
      setPreview({ historyRequestId, title, contentType: 'application/pdf', blob })
    } catch (previewLoadError) {
      console.error('Failed to load interpretation PDF preview', previewLoadError)
      setPreviewError(t('interpreter.documentPreviewError'))
      setPreviewErrorLocation({ section: 'history', historyRequestId })
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleOpenFinalPdf = async () => {
    if (!caseData?.hasFinalPdf || openingReportPdf) return
    const reportWindow = window.open('', '_blank')

    try {
      setOpeningReportPdf(true)
      setPreviewError(null)
      setPreviewErrorLocation(null)
      const blob = await getInterpretationPdf(request.id)
      const reportUrl = URL.createObjectURL(blob)

      if (reportWindow) {
        reportWindow.opener = null
        reportWindow.location.href = reportUrl
      } else {
        const fallbackWindow = window.open(reportUrl, '_blank')
        if (!fallbackWindow) {
          URL.revokeObjectURL(reportUrl)
          throw new Error('The final interpretation could not be opened in a new tab.')
        }
        fallbackWindow.opener = null
      }

      window.setTimeout(() => URL.revokeObjectURL(reportUrl), 60_000)
    } catch (openError) {
      console.error('Failed to open final interpretation PDF', openError)
      reportWindow?.close()
      setPreviewError(t('interpreter.documentPreviewError'))
      setPreviewErrorLocation({ section: 'report' })
    } finally {
      setOpeningReportPdf(false)
    }
  }

  const handleOpenReferral = async () => {
    if (!caseData?.referral || openingReferral) return
    const referralWindow = window.open('', '_blank')

    try {
      setOpeningReferral(true)
      setPreviewError(null)
      setPreviewErrorLocation(null)
      const blob = await getReferral(request.id)
      const contentType = (caseData.referral.contentType || blob.type).toLowerCase()
      const referralBlob = blob.type ? blob : blob.slice(0, blob.size, contentType)
      const referralUrl = URL.createObjectURL(referralBlob)

      if (referralWindow) {
        referralWindow.opener = null
        referralWindow.location.href = referralUrl
      } else {
        const fallbackWindow = window.open(referralUrl, '_blank')
        if (!fallbackWindow) {
          URL.revokeObjectURL(referralUrl)
          throw new Error('The referral could not be opened in a new tab.')
        }
        fallbackWindow.opener = null
      }

      window.setTimeout(() => URL.revokeObjectURL(referralUrl), 60_000)
    } catch (previewLoadError) {
      console.error('Failed to open interpreter referral', previewLoadError)
      referralWindow?.close()
      setPreviewError(t('interpreter.referralError'))
      setPreviewErrorLocation({ section: 'referral' })
    } finally {
      setOpeningReferral(false)
    }
  }

  const handleDownloadPdf = async (
    requestId: string,
    fileName: string,
    section: RequestDetailsSection,
    historyRequestId?: string,
  ) => {
    if (downloadLoading) return
    try {
      setDownloadLoading(true)
      setPreviewError(null)
      setPreviewErrorLocation(null)
      const blob = await getInterpretationPdf(requestId, true)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (downloadError) {
      console.error('Failed to download interpretation PDF', downloadError)
      setPreviewError(t('interpreter.documentDownloadError'))
      setPreviewErrorLocation({ section, historyRequestId })
    } finally {
      setDownloadLoading(false)
    }
  }

  const persistReportDraft = async (
    draftToSave: InterpretationReportDraft,
    timing?: InterpreterActionTiming,
    onConfirmed?: () => void,
  ) => {
    const snapshotBeforeSave = interpretationReportDraftSnapshot(draftToSave)
    const payload = encodeInterpretationReportDraft(draftToSave)
    const saveRequest = (onRequestSent: () => void) => saveInterpretationReport(
      request.id,
      payload.content,
      payload.contentFormat,
      onRequestSent,
    )
    const report = await (timing
      ? timeInterpreterRequest(timing, 'saveDraft', saveRequest)
      : saveRequest())
    onConfirmed?.()
    const savedDraft = decodeInterpretationReportDraft(report)
    setCaseData(current => current ? {
      ...current,
      status: current.status === 'Pending' ? 'InProgress' : current.status,
      report,
    } : current)
    if (caseData?.status === 'Pending') onRequestUpdated(request.id, { status: 'InProgress' })
    if (interpretationReportDraftSnapshot(reportDraftRef.current) === snapshotBeforeSave) {
      reportDraftRef.current = savedDraft
      setReportDraft(savedDraft)
    }
    return report
  }

  const handleSaveReport = async () => {
    if (savingReport || completingReport) return
    const timing = startInterpreterActionTiming('dashboardDraftSave')
    reportActionTimingRef.current = timing
    try {
      setSavingReport(true)
      setReportMessage(null)
      setReportError(null)
      await persistReportDraft(reportDraft, timing, () => setReportMessage(t('interpreter.draftSaved')))
    } catch (saveError) {
      console.error('Failed to save interpretation report from dashboard', saveError)
      setReportError(t('interpreter.saveError'))
    } finally {
      setSavingReport(false)
    }
  }

  const handleCompleteReport = async () => {
    if (savingReport || completingReport) return
    if (!hasMeaningfulInterpretationReportDraft(reportDraft)) {
      setReportMessage(null)
      setReportError(t('interpreter.reportRequired'))
      return
    }

    const timing = startInterpreterActionTiming('dashboardComplete')
    reportActionTimingRef.current = timing
    try {
      setCompletingReport(true)
      setCompletionPdfPending(false)
      setReportMessage(null)
      setReportError(null)
      const report = await persistReportDraft(reportDraft, timing)
      setCompletionPdfPending(true)
      const completed = await timeInterpreterRequest(
        timing,
        'createAndSavePdf',
        onRequestSent => completeInterpretation(request.id, onRequestSent),
      )
      setCaseData(current => current ? {
        ...current,
        status: completed.status,
        startedAt: completed.startedAt,
        completedAt: completed.completedAt,
        report,
        hasFinalPdf: true,
      } : current)
      onRequestUpdated(request.id, {
        status: completed.status,
        startedAt: completed.startedAt,
        completedAt: completed.completedAt,
        hasFinalPdf: true,
      })
      setReportEditorOpen(false)
      setReportMessage(t('interpreter.completedSuccessfully'))
    } catch (completeError) {
      console.error('Failed to complete interpretation from dashboard', completeError)
      const errorCode = completeError instanceof ApiError
        ? completeError.response?.error
        : undefined
      setReportError(errorCode === 'interpretation_pdf_generation_failed'
        ? t('interpreter.pdfGenerationError')
        : t('interpreter.completeError'))
    } finally {
      setCompletingReport(false)
      setCompletionPdfPending(false)
    }
  }

  const renderPreview = (historyRequestId: string) => {
    if (!preview || preview.historyRequestId !== historyRequestId) return null
    return (
      <div className="mt-3 overflow-hidden rounded-md border border-slate-200 bg-slate-50">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-3 py-2">
          <h4 className="truncate text-sm font-semibold text-slate-800">{preview.title}</h4>
          <button
            type="button"
            onClick={() => setPreview(null)}
            aria-label={t('common.close')}
            className="rounded-md px-2 py-1 text-sm text-slate-600 hover:bg-slate-200"
          >
            {t('common.close')}
          </button>
        </div>
        <div className="max-h-[55vh] min-h-64 overflow-auto bg-slate-100 p-2">
          {previewUrl && preview.contentType.startsWith('image/') ? (
            <img src={previewUrl} alt={preview.title} className="mx-auto max-h-[52vh] max-w-full object-contain" />
          ) : previewUrl ? (
            <iframe title={preview.title} src={previewUrl} className="h-[55vh] w-full rounded-md border-0 bg-white" />
          ) : (
            <div className="flex h-64 items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
            </div>
          )}
        </div>
      </div>
    )
  }

  const renderDocumentError = (section: RequestDetailsSection, historyRequestId?: string) => {
    if (
      !previewError ||
      previewErrorLocation?.section !== section ||
      previewErrorLocation?.historyRequestId !== historyRequestId
    ) return null
    return <p role="alert" className="mt-3 text-sm text-red-700">{previewError}</p>
  }

  const accordionButton = (section: RequestDetailsSection, title: string) => {
    const isOpen = openSection === section
    return (
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={`request-detail-${request.id}-${section}`}
        onClick={() => toggleSection(section)}
        className="flex w-full items-center justify-between gap-3 rounded-md px-4 py-3 text-start font-semibold text-slate-800 hover:bg-slate-50"
      >
        <span>{title}</span>
        {isOpen ? <ChevronUp aria-hidden="true" className="h-4 w-4 shrink-0 text-blue-700" /> : <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500" />}
      </button>
    )
  }

  const downloadName = `interpretation-${request.accessionNumber.replace(/[^\w.-]/g, '_')}.pdf`
  const language = i18n.language

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-2 sm:p-5"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !isBusy) onClose()
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t('interpreter.requestDetailsTitle')}
        dir={i18n.dir()}
        onKeyDown={event => {
          if (event.key === 'Escape' && !isBusy) {
            event.stopPropagation()
            onClose()
          }
        }}
        className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-md border border-slate-200 bg-white shadow-2xl"
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <h2 className="inline-flex min-w-0 items-center gap-2 truncate text-lg font-bold text-slate-900">
              <FileEdit aria-hidden="true" className="h-5 w-5 shrink-0 text-blue-700" />
              <span className="truncate">{t('interpreter.requestDetailsTitle')}</span>
            </h2>
            <p className="mt-0.5 truncate text-xs text-slate-500" dir="ltr">{request.accessionNumber}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            aria-label={t('interpreter.closeDetails')}
            className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
          >
            {t('interpreter.closeDetails')}
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 sm:p-5">
          <div className="grid grid-cols-2 gap-3 rounded-md border border-blue-100 bg-blue-50/70 p-3 text-sm sm:grid-cols-3 lg:grid-cols-4">
            <div><div className="text-xs text-slate-500">{t('interpreter.patientName')}</div><div className="mt-1 font-semibold text-slate-900">{request.clientDisplayName}</div></div>
            <div><div className="text-xs text-slate-500">{t('interpreter.patientId')}</div><div className="mt-1 font-semibold text-slate-900">{request.patientIdNumber || t('interpreter.notSpecified')}</div></div>
            <div><div className="text-xs text-slate-500">{t('interpreter.examinationType')}</div><div className="mt-1 font-semibold text-slate-900">{modalityLabel(request.modality, t)}</div></div>
            <div><div className="text-xs text-slate-500">{t('interpreter.examDate')}</div><div className="mt-1 font-semibold text-slate-900">{formatExamDate(request.scheduledStartTime, language)}</div></div>
            <div className={i18n.dir() === 'rtl' ? 'text-right' : 'text-start'}>
              <div className="text-xs text-slate-500">{t('interpreter.accessionNumber')}</div>
              <div className={`mt-1 font-semibold text-slate-900 ${i18n.dir() === 'rtl' ? 'text-right' : 'text-start'}`} dir="ltr">{request.accessionNumber}</div>
            </div>
            <div><div className="text-xs text-slate-500">{t('interpreter.sendingCenter')}</div><div className="mt-1 font-semibold text-slate-900">{request.sourceCenterName || t('interpreter.notSpecified')}</div></div>
            <div><div className="text-xs text-slate-500">{t('interpreter.seriesCount')}</div><div className="mt-1 font-semibold text-slate-900">{request.seriesCount}</div></div>
            <div><div className="text-xs text-slate-500">{t('interpreter.imageCount')}</div><div className="mt-1 font-semibold text-slate-900">{request.imageCount}</div></div>
          </div>

          <h3 className="inline-flex items-center gap-2 text-lg font-bold text-slate-900">
            <Stethoscope aria-hidden="true" className="h-5 w-5 text-teal-600" />
            {t('interpreter.medicalInformation')}
          </h3>

          {loadingCase ? (
            <div className="flex min-h-28 items-center justify-center gap-2 rounded-md border border-slate-200 text-sm text-slate-600">
              <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
              {t('interpreter.loadingCase')}
            </div>
          ) : caseLoadFailed ? (
            <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              <p>{t('interpreter.requestDetailsLoadError')}</p>
              <button
                type="button"
                onClick={() => setLoadAttempt(value => value + 1)}
                className="mt-3 rounded-md border border-red-300 bg-white px-3 py-2 font-semibold hover:bg-red-100"
              >
                {t('interpreter.tryAgain')}
              </button>
            </div>
          ) : caseData ? (
            <div className="space-y-2">
              <section className="rounded-md border border-slate-200 bg-white">
                {accordionButton('report', t('interpreter.interpretationSection'))}
                {openSection === 'report' && (
                  <div id={`request-detail-${request.id}-report`} className="border-t border-slate-100 p-3 sm:p-4">
                    {caseData.hasFinalPdf ? (
                      <>
                        <p className="text-sm font-medium text-emerald-800">{t('interpreter.finalReportAvailable')}</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void handleOpenFinalPdf()}
                            disabled={openingReportPdf}
                            className="inline-flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
                          >
                            {openingReportPdf && <Loader2 className="h-4 w-4 animate-spin" />}
                            <Eye className="h-4 w-4" />{t('interpreter.viewPdf')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDownloadPdf(request.id, downloadName, 'report')}
                            disabled={downloadLoading}
                            className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {downloadLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                            <Download className="h-4 w-4" />{t('interpreter.downloadPdf')}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                          {t('interpreter.reportNeedsWork')}
                        </div>
                        {!reportEditorOpen ? (
                          <button
                            type="button"
                            onClick={() => {
                              setReportEditorOpen(true)
                              setReportMessage(null)
                              setReportError(null)
                            }}
                            className="mt-3 inline-flex items-center gap-2 rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                          >
                            <FileText className="h-4 w-4" />
                            {caseData.report || hasInterpretationReportDraftState(reportDraft)
                              ? t('interpreter.continueDraft')
                              : t('interpreter.createReportDocument')}
                          </button>
                        ) : (
                          <div className="mt-3 space-y-3">
                            <div className="[&_.rounded-lg]:!rounded-md [&_.rich-editor-tool]:!rounded-md">
                              <InterpretationReportEditor
                                modality={caseData.modality}
                                value={reportDraft}
                                defaults={{
                                  examDate: getStructuredExamDateValue(caseData.performedAt),
                                  interpreterName: user?.name ?? '',
                                }}
                                disabled={savingReport || completingReport}
                                onChange={(draft) => {
                                  reportDraftRef.current = draft
                                  setReportDraft(draft)
                                  setReportMessage(null)
                                  setReportError(null)
                                }}
                              />
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() => void handleSaveReport()}
                                disabled={savingReport || completingReport}
                                className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                              >
                                {savingReport && <Loader2 className="h-4 w-4 animate-spin" />}
                                {savingReport ? t('interpreter.saving') : t('interpreter.saveDraft')}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleCompleteReport()}
                                disabled={savingReport || completingReport}
                                className="inline-flex items-center gap-2 rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                              >
                                {completingReport && <Loader2 className="h-4 w-4 animate-spin" />}
                                {completingReport
                                  ? t(completionPdfPending ? 'interpreter.generatingPdf' : 'interpreter.saving')
                                  : t('interpreter.complete')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setReportEditorOpen(false)}
                                disabled={savingReport || completingReport}
                                className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                              >
                                {t('common.cancel')}
                              </button>
                            </div>
                            {reportMessage && <p role="status" className="text-sm text-emerald-700">{reportMessage}</p>}
                            {reportError && <p role="alert" className="text-sm text-red-700">{reportError}</p>}
                          </div>
                        )}
                        {reportMessage && !reportEditorOpen && <p role="status" className="mt-3 text-sm text-emerald-700">{reportMessage}</p>}
                        {reportError && !reportEditorOpen && <p role="alert" className="mt-3 text-sm text-red-700">{reportError}</p>}
                      </>
                    )}
                    {renderDocumentError('report')}
                  </div>
                )}
              </section>

              <section className="rounded-md border border-slate-200 bg-white">
                {accordionButton('referral', t('interpreter.referralSection'))}
                {openSection === 'referral' && (
                  <div id={`request-detail-${request.id}-referral`} className="border-t border-slate-100 p-3 sm:p-4">
                    <p className="text-sm">
                      <span className="text-slate-500">{t('interpreter.referringDoctor')}: </span>
                      <span className="font-semibold text-slate-900">{caseData.referringDoctorName || t('interpreter.notSpecified')}</span>
                    </p>
                    {caseData.referral ? (
                      <div className="mt-3">
                        <div className="text-sm font-medium text-slate-800">{caseData.referral.fileName}</div>
                        <button
                          type="button"
                          onClick={() => void handleOpenReferral()}
                          disabled={openingReferral}
                          className="mt-2 inline-flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
                        >
                          {openingReferral ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
                          {openingReferral ? t('interpreter.openingReferral') : t('interpreter.viewReferral')}
                        </button>
                      </div>
                    ) : (
                      <p className="mt-3 rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">{t('interpreter.noReferral')}</p>
                    )}
                    {renderDocumentError('referral')}
                  </div>
                )}
              </section>

              <section className="rounded-md border border-slate-200 bg-white">
                {accordionButton('technician', t('interpreter.technicianNotes'))}
                {openSection === 'technician' && (
                  <div id={`request-detail-${request.id}-technician`} className="border-t border-slate-100 p-3 sm:p-4">
                    <div className="flex max-h-60 items-start gap-2 overflow-y-auto text-sm leading-6 text-blue-900">
                      <MessageSquare aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-blue-700" />
                      <p className="whitespace-pre-wrap break-words">
                        {caseData.technicianNotes?.trim() || t('interpreter.noTechnicianNotes')}
                      </p>
                    </div>
                  </div>
                )}
              </section>

              <section className="rounded-md border border-slate-200 bg-white">
                {accordionButton('history', t('interpreter.previousStudiesSection'))}
                {openSection === 'history' && (
                  <div id={`request-detail-${request.id}-history`} className="border-t border-slate-100 p-3 sm:p-4">
                    {previousRequests.length === 0 ? (
                      <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-red-900">{t('interpreter.noPreviousStudies')}</p>
                    ) : (
                      <div className="space-y-2">
                        {previousRequests.map(previous => (
                          <div key={previous.id} className="rounded-md border border-slate-200 p-3">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div>
                                <div className="font-semibold text-slate-900" dir="ltr">{previous.accessionNumber}</div>
                                <div className="mt-1 text-sm text-slate-600">
                                  {modalityLabel(previous.modality, t)} · {formatExamDate(previous.scheduledStartTime, language)}
                                </div>
                                <div className="mt-1 text-xs text-slate-500">
                                  {previous.hasFinalPdf ? t('interpreter.finalReportAvailable') : t('interpreter.noFinalReport')}
                                </div>
                              </div>
                              {previous.hasFinalPdf && (
                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    onClick={() => void handlePreviewPdf(previous.id, t('interpreter.previousReportPreviewTitle'), previous.id)}
                                    disabled={previewLoading}
                                    className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
                                  >
                                    <Eye className="h-4 w-4" />{t('interpreter.viewPdf')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDownloadPdf(
                                      previous.id,
                                      `interpretation-${previous.accessionNumber.replace(/[^\w.-]/g, '_')}.pdf`,
                                      'history',
                                      previous.id,
                                    )}
                                    disabled={downloadLoading}
                                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                  >
                                    <Download className="h-4 w-4" />{t('interpreter.downloadPdf')}
                                  </button>
                                </div>
                              )}
                            </div>
                            {renderPreview(previous.id)}
                            {renderDocumentError('history', previous.id)}
                          </div>
                        ))}
                      </div>
                    )}
                    <p className="mt-3 rounded-md border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-blue-900">
                      {t('interpreter.comparisonUnavailable')}
                    </p>
                  </div>
                )}
              </section>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  )
}

const queueFilters: Array<{ id: InterpreterQueueFilter; labelKey: string }> = [
  { id: 'new', labelKey: 'interpreter.queue.new' },
  { id: 'inProgress', labelKey: 'interpreter.queue.inProgress' },
  { id: 'finished', labelKey: 'interpreter.queue.finished' },
]

export default function InterpreterRequests() {
  const { user } = useAuth()
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()

  const [requests, setRequests] = useState<InterpreterRequestListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<RequestsLoadError | null>(null)
  const [queueFilter, setQueueFilter] = useState<InterpreterQueueFilter>('new')
  const [selectedRequestIds, setSelectedRequestIds] = useState<Set<string>>(() => new Set())
  const [detailsRequestId, setDetailsRequestId] = useState<string | null>(null)
  const [showSearch, setShowSearch] = useState(false)
  const [search, setSearch] = useState('')
  const [sourceCenterFilter, setSourceCenterFilter] = useState('')
  const [modalityFilter, setModalityFilter] = useState<InterpreterModalityFilter>('all')
  const [dateFilter, setDateFilter] = useState<InterpreterDateFilter>('all')
  const [fromDate, setFromDate] = useState(() => localDateValue(new Date()))
  const [toDate, setToDate] = useState(() => localDateValue(new Date()))

  const loadRequests = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)

      const data = await getInterpretationRequests()
      if (!Array.isArray(data)) {
        throw new Error('Interpreter request list was not an array.')
      }
      const mediaPreloadManager = getInterpreterMediaPreloadManager()
      mediaPreloadManager.setScope(
        user?.id,
        user?.businessId ?? localStorage.getItem('tenantId'),
      )
      mediaPreloadManager.startBackgroundQueue(
        data
          .filter(request => isInInterpreterQueue(request, 'new'))
          .map(request => request.id),
      )
      setRequests(data)
      setSelectedRequestIds(current => new Set(
        [...current].filter(id => data.some(request => request.id === id)),
      ))
    } catch (err) {
      console.error('Failed to load interpreter requests', err)
      setRequests([])
      setSelectedRequestIds(new Set())
      setError(
        err instanceof ApiError && err.status === 403
          ? isMedicalImagingUnavailable(err) ? 'featureUnavailable' : 'forbidden'
          : 'load',
      )
    } finally {
      setLoading(false)
    }
  }, [user?.businessId, user?.id])

  useEffect(() => {
    void loadRequests()
  }, [loadRequests])

  const centers = useMemo(
    () => [...new Set(requests.map(request => request.sourceCenterName).filter(Boolean))]
      .sort((left, right) => left.localeCompare(right, i18n.language)),
    [requests, i18n.language],
  )

  const filteredBySearch = useMemo(
    () => filterInterpreterRequests(
      requests,
      {
        modality: modalityFilter,
        date: dateFilter,
        search,
        sourceCenter: sourceCenterFilter,
        from: fromDate,
        to: toDate,
      },
      new Date(),
      i18n.language,
    ),
    [requests, modalityFilter, dateFilter, search, sourceCenterFilter, fromDate, toDate, i18n.language],
  )

  const filteredRequests = useMemo(
    () => filteredBySearch.filter(request => isInInterpreterQueue(request, queueFilter)),
    [filteredBySearch, queueFilter],
  )
  const statusCounts = useMemo(
    () => ({
      new: requests.filter(request => isInInterpreterQueue(request, 'new')).length,
      inProgress: requests.filter(request => isInInterpreterQueue(request, 'inProgress')).length,
      finished: requests.filter(request => isInInterpreterQueue(request, 'finished')).length,
    }),
    [requests],
  )
  const hasOtherModalities = hasOtherInterpreterModalities(requests)
  const hasActiveFilters = modalityFilter !== 'all' ||
    dateFilter !== 'all' ||
    search.trim().length > 0 ||
    sourceCenterFilter !== ''
  const invalidDateRange = dateFilter === 'custom' && fromDate > toDate

  const selectedRequests = requests.filter(request => selectedRequestIds.has(request.id))
  const detailsRequest = requests.find(request => request.id === detailsRequestId) ?? null
  const previousRequests = useMemo(() => {
    if (!detailsRequest) return []
    const currentExamTime = Date.parse(detailsRequest.scheduledStartTime)
    if (!Number.isFinite(currentExamTime)) return []

    return requests
      .filter(request => {
        if (request.id === detailsRequest.id || request.clientId !== detailsRequest.clientId) return false
        const examTime = Date.parse(request.scheduledStartTime)
        return Number.isFinite(examTime) && examTime < currentExamTime
      })
      .sort((left, right) => Date.parse(right.scheduledStartTime) - Date.parse(left.scheduledStartTime))
  }, [detailsRequest, requests])

  const clearFilters = () => {
    setSearch('')
    setSourceCenterFilter('')
    setModalityFilter('all')
    setDateFilter('all')
    const today = localDateValue(new Date())
    setFromDate(today)
    setToDate(today)
  }

  const handleViewSelected = () => {
    if (selectedRequests.length === 0) return
    requestViewerFullscreen()
    navigate(`/interpreter/requests/${selectedRequests[0].id}`, {
      state: { selectedRequestIds: selectedRequests.map(request => request.id) },
    })
  }

  const toggleRequestSelection = (requestId: string, selected: boolean) => {
    setSelectedRequestIds(current => {
      const next = new Set(current)
      if (selected) next.add(requestId)
      else next.delete(requestId)
      return next
    })
  }

  const renderLoadError = () => (
    <div className="rounded-md border border-red-200 bg-white p-8 text-center shadow-sm">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-md bg-red-50">
        <AlertCircle className="h-6 w-6 text-red-600" />
      </div>

      <h2 className="font-semibold text-slate-900">
        {t(error === 'featureUnavailable'
          ? 'interpreter.featureUnavailableTitle'
          : error === 'forbidden'
            ? 'interpreter.forbiddenTitle'
            : 'interpreter.loadErrorTitle')}
      </h2>

      <p className="mt-2 text-sm text-slate-500">
        {t(error === 'featureUnavailable'
          ? 'interpreter.featureUnavailableDescription'
          : error === 'forbidden'
            ? 'interpreter.forbiddenDescription'
            : 'interpreter.loadError')}
      </p>

      <button
        type="button"
        onClick={() => void loadRequests()}
        className="mt-5 inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-700"
      >
        <RefreshCw className="h-4 w-4" />
        {t('interpreter.tryAgain')}
      </button>
    </div>
  )

  return (
    <main dir={i18n.dir()} className="min-w-0">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900">
          {t('interpreter.requestsTitle')}
        </h1>

        <p className="mt-1 text-sm text-slate-500">
          {t('interpreter.requestsGreeting', { name: user?.name || '' })}
        </p>
      </div>

      {loading && (
        <div className="rounded-md border border-slate-200 bg-white p-10 text-center shadow-sm">
          <Loader2 className="mx-auto h-7 w-7 animate-spin text-blue-600" />
          <p className="mt-3 text-sm text-slate-500">{t('interpreter.loadingRequests')}</p>
        </div>
      )}

      {!loading && error && renderLoadError()}

      {!loading && !error && (
        <>
          <section
            aria-label={t('interpreter.queueFilters')}
            className="mb-4 space-y-3 rounded-md border border-slate-200 bg-white p-3 shadow-sm sm:p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p aria-live="polite" className="me-auto text-sm font-semibold text-slate-700">
                {t('interpreter.examinationsFound', { count: filteredRequests.length })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-expanded={showSearch}
                  aria-controls="interpreter-request-search"
                  onClick={() => setShowSearch(open => !open)}
                  className="inline-flex min-h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
                >
                  {showSearch ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
                  {showSearch ? t('interpreter.closeSearch') : t('interpreter.searchButton')}
                </button>
                <button
                  type="button"
                  onClick={handleViewSelected}
                  disabled={selectedRequests.length === 0}
                  className="inline-flex min-h-10 items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  <Eye className="h-4 w-4" />
                  {t('interpreter.viewSelected')}
                </button>
              </div>
            </div>

            {showSearch && (
              <div id="interpreter-request-search" className="space-y-3 border-t border-slate-100 pt-3">
                <div className="relative w-full">
                  <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    aria-label={t('interpreter.searchLabel')}
                    placeholder={t('interpreter.searchPlaceholder')}
                    value={search}
                    onChange={event => setSearch(event.target.value)}
                    className="w-full rounded-md border border-slate-300 bg-white py-2.5 ps-10 pe-10 text-sm text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                  {search.length > 0 && (
                    <button
                      type="button"
                      aria-label={t('interpreter.clearSearch')}
                      onClick={() => setSearch('')}
                      className="absolute end-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
                    >
                      <X aria-hidden="true" className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="min-w-0 text-xs font-medium text-slate-600">
                    {t('interpreter.sendingCenter')}
                    <select
                      aria-label={t('interpreter.sendingCenter')}
                      value={sourceCenterFilter}
                      onChange={event => setSourceCenterFilter(event.target.value)}
                      className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    >
                      <option value="">{t('imaging.filters.all')}</option>
                      {centers.map(center => <option key={center} value={center}>{center}</option>)}
                    </select>
                  </label>

                  <label className="min-w-0 text-xs font-medium text-slate-600">
                    {t('interpreter.examinationType')}
                    <select
                      value={modalityFilter}
                      onChange={event => setModalityFilter(event.target.value as InterpreterModalityFilter)}
                      className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    >
                      <option value="all">{t('imaging.filters.all')}</option>
                      <option value="xray">{t('imaging.filters.xray')}</option>
                      <option value="ultrasound">{t('imaging.filters.ultrasound')}</option>
                      {hasOtherModalities && <option value="other">{t('interpreter.otherExaminationTypes')}</option>}
                    </select>
                  </label>

                  <label className="min-w-0 text-xs font-medium text-slate-600">
                    {t('interpreter.datePeriod')}
                    <select
                      value={dateFilter}
                      onChange={event => setDateFilter(event.target.value as InterpreterDateFilter)}
                      className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    >
                      <option value="all">{t('interpreter.allDates')}</option>
                      <option value="today">{t('workSummary.periodOptions.today')}</option>
                      <option value="thisMonth">{t('workSummary.periodOptions.thisMonth')}</option>
                      <option value="custom">{t('workSummary.periodOptions.custom')}</option>
                    </select>
                  </label>

                  {dateFilter === 'custom' && (
                    <>
                      <label className="min-w-0 text-xs font-medium text-slate-600">
                        {t('workSummary.from')}
                        <input
                          type="date"
                          value={fromDate}
                          max={toDate}
                          onChange={event => setFromDate(event.target.value)}
                          className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        />
                      </label>
                      <label className="min-w-0 text-xs font-medium text-slate-600">
                        {t('workSummary.to')}
                        <input
                          type="date"
                          value={toDate}
                          min={fromDate}
                          onChange={event => setToDate(event.target.value)}
                          className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        />
                      </label>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  {invalidDateRange
                    ? <p role="alert" className="text-sm text-red-700">{t('interpreter.invalidDateRange')}</p>
                    : <span />}
                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="rounded-md px-2.5 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
                    >
                      {t('interpreter.clearFilters')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </section>

          <section
            data-testid="interpreter-queue-table"
            className="overflow-hidden rounded-md border border-slate-200 bg-white shadow-sm"
          >
            <div
              role="group"
              aria-label={t('interpreter.queueFilters')}
              className="flex items-end border-b border-slate-200 bg-slate-50 px-3 pt-2"
            >
              {queueFilters.map(filter => (
                <button
                  key={filter.id}
                  type="button"
                  aria-pressed={queueFilter === filter.id}
                  onClick={() => setQueueFilter(filter.id)}
                  className={`relative -mb-px inline-flex min-h-10 items-center gap-2 border px-3 py-2 text-sm font-semibold transition ${
                    queueFilter === filter.id
                      ? 'z-10 rounded-t-md border-slate-200 border-b-white bg-blue-50 text-blue-800'
                      : 'rounded-t-md border-transparent text-slate-600 hover:bg-white/70 hover:text-slate-900'
                  }`}
                >
                  <span className="text-base">{t(filter.labelKey)}</span>
                  <span className={`rounded-md px-2 py-0.5 text-xs ${
                    filter.id === 'new'
                      ? 'text-red-700'
                      : filter.id === 'inProgress'
                        ? 'text-orange-800'
                        : 'text-green-800'
                  } ${
                    queueFilter === filter.id ? 'bg-white/80' : 'bg-slate-100'
                  }`}>
                    {statusCounts[filter.id]}
                  </span>
                </button>
              ))}
            </div>

            {requests.length === 0 && !hasActiveFilters && (
              <div className="p-10 text-center">
                <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-md bg-slate-100">
                  <FileSearch className="h-6 w-6 text-slate-500" />
                </div>
                <h2 className="text-base font-semibold text-slate-900">{t('interpreter.emptyTitle')}</h2>
                <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">{t('interpreter.emptyDescription')}</p>
              </div>
            )}

            {requests.length > 0 && filteredRequests.length === 0 && (
              <div className="p-10 text-center">
                <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-md bg-slate-100">
                  <FileSearch className="h-6 w-6 text-slate-500" />
                </div>
                <h2 className="text-base font-semibold text-slate-900">
                  {hasActiveFilters ? t('interpreter.noMatchingExaminations') : t('interpreter.noQueueExaminations')}
                </h2>
              </div>
            )}

            {filteredRequests.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] border-collapse text-start text-sm">
                <thead className="bg-slate-50 text-sm font-semibold uppercase tracking-wide text-blue-700">
                  <tr>
                    <th scope="col" className="border-b border-e border-slate-200 px-4 py-3 text-start last:border-e-0">{t('interpreter.sendingCenter')}</th>
                    <th scope="col" className="border-b border-e border-slate-200 px-4 py-3 text-start last:border-e-0">{t('interpreter.patientId')}</th>
                    <th scope="col" className="border-b border-e border-slate-200 px-4 py-3 text-start last:border-e-0">{t('interpreter.patientName')}</th>
                    <th scope="col" className="border-b border-e border-slate-200 px-4 py-3 text-start last:border-e-0">{t('interpreter.examDate')}</th>
                    <th scope="col" className="border-b border-e border-slate-200 px-4 py-3 text-start last:border-e-0">{t('interpreter.examinationType')}</th>
                    <th scope="col" className="border-b border-e border-slate-200 px-4 py-3 text-start last:border-e-0">{t('interpreter.imageCount')}</th>
                    <th scope="col" className="border-b border-e border-slate-200 px-4 py-3 text-start last:border-e-0">{t('interpreter.seriesCount')}</th>
                    <th scope="col" className="min-w-[240px] border-b border-e border-slate-200 px-4 py-3 text-start last:border-e-0">{t('interpreter.orderAndInterpretation')}</th>
                    <th scope="col" className="border-b border-e border-slate-200 px-4 py-3 text-start last:border-e-0">{t('interpreter.select')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRequests.map(request => (
                    <tr
                      key={request.id}
                      role="link"
                      tabIndex={0}
                      aria-label={t('interpreter.openCase', { accession: request.accessionNumber })}
                      data-testid="interpreter-request-row"
                      onClick={() => {
                        requestViewerFullscreen()
                        navigate(`/interpreter/requests/${request.id}`, {
                          state: { selectedRequestIds: [request.id] },
                        })
                      }}
                      onKeyDown={event => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          requestViewerFullscreen()
                          navigate(`/interpreter/requests/${request.id}`, {
                            state: { selectedRequestIds: [request.id] },
                          })
                        }
                      }}
                      className="cursor-pointer text-slate-700 transition hover:bg-blue-50/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-blue-600"
                    >
                      <td className="border-b border-e border-slate-200 px-4 py-3 font-medium text-slate-900 last:border-e-0">{request.sourceCenterName || t('interpreter.notSpecified')}</td>
                      <td className="border-b border-e border-slate-200 px-4 py-3 last:border-e-0">{request.patientIdNumber || t('interpreter.notSpecified')}</td>
                      <td className="border-b border-e border-slate-200 px-4 py-3 font-medium last:border-e-0">{request.clientDisplayName}</td>
                      <td className="border-b border-e border-slate-200 px-4 py-3 whitespace-nowrap last:border-e-0">{formatExamDate(request.scheduledStartTime, i18n.language)}</td>
                      <td className="border-b border-e border-slate-200 px-4 py-3 last:border-e-0">{modalityLabel(request.modality, t)}</td>
                      <td className="border-b border-e border-slate-200 px-4 py-3 tabular-nums last:border-e-0">{request.imageCount}</td>
                      <td className="border-b border-e border-slate-200 px-4 py-3 tabular-nums last:border-e-0">{request.seriesCount}</td>
                      <td
                        className="min-w-[240px] border-b border-e border-slate-200 px-4 py-3 last:border-e-0"
                        onClick={event => event.stopPropagation()}
                        onKeyDown={event => event.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={event => {
                            event.stopPropagation()
                            setDetailsRequestId(request.id)
                          }}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800 transition hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
                        >
                          <FileText aria-hidden="true" className="h-4 w-4 shrink-0" />
                          {request.hasAttachedDocuments
                            ? t('interpreter.documentsAndInterpretation')
                            : t('interpreter.interpretationOnly')}
                        </button>
                      </td>
                      <td
                        className="border-b border-e border-slate-200 px-4 py-3 last:border-e-0"
                        onClick={event => event.stopPropagation()}
                        onKeyDown={event => event.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={selectedRequestIds.has(request.id)}
                          onChange={event => toggleRequestSelection(request.id, event.target.checked)}
                          aria-label={t('interpreter.selectRequest', { accession: request.accessionNumber })}
                          className="h-4 w-4 rounded-md border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {detailsRequest && (
        <RequestDetailsModal
          key={detailsRequest.id}
          request={detailsRequest}
          previousRequests={previousRequests}
          onClose={() => setDetailsRequestId(null)}
          onRequestUpdated={(requestId, changes) => {
            setRequests(current => current.map(item => item.id === requestId ? { ...item, ...changes } : item))
          }}
        />
      )}
    </main>
  )
}
