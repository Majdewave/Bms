import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Hash,
  Loader2,
  RefreshCw,
  Stethoscope,
  UserRound,
} from 'lucide-react'

import {
  getInterpretationAnnotations,
  getInterpretationPdf,
  getInstanceAnnotations,
  createInstanceMarker,
  updateInstanceMarker,
  createInterpretationMeasurement,
  updateInterpretationMeasurement,
  deleteInstanceMarker,
  deleteInterpretationMeasurement,
  deleteInterpretationMeasurements,
  getReferral,
  saveInterpretationReport,
  type InterpreterCase as InterpreterCaseData,
  type DeletedInterpretationMeasurement,
} from '@/api/interpreterPortal'
import type { ImagingInstanceDetail, ImagingSeriesDetail, ImagingStudyHierarchy } from '@/api/imaging'
import { useAuth } from '@/contexts/AuthContext'
import { getInterpreterMediaPreloadManager } from './interpreterMediaPreloadManager'
import {
  logInterpreterActionTiming,
  startInterpreterActionTiming,
  timeInterpreterRequest,
  type InterpreterActionTiming,
} from '@/utils/interpreterActionTiming'
import PdfViewerModal from '@/components/PdfViewerModal'
import InterpretationReportEditor from '@/components/interpreter/InterpretationReportEditor'
import {
  createEmptyInterpretationReportDraft,
  decodeInterpretationReportDraft,
  encodeInterpretationReportDraft,
  getStructuredExamDateValue,
  hasInterpretationReportDraftState,
  interpretationReportDraftSnapshot,
  type InterpretationReportDraft,
} from '@/components/interpreter/interpretationReportDraft'
import TechnicianNotesCard from '@/components/interpreter/TechnicianNotesCard'
import { getImagingModalityLabel } from '@/utils/imaging'

const DicomViewer = lazy(() => import('@/components/imaging/DicomViewer'))
function formatDate(value: string, language: string) {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return value
  }

  return new Intl.DateTimeFormat(language, {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(date)
}

function getOrCreateReportDraft(
  drafts: Map<string, InterpretationReportDraft>,
  savedDraftSnapshots: Map<string, string>,
  data: InterpreterCaseData,
): InterpretationReportDraft {
  const existing = drafts.get(data.requestId)
  if (existing) return existing

  const draft = decodeInterpretationReportDraft(data.report)
  drafts.set(data.requestId, draft)
  savedDraftSnapshots.set(data.requestId, interpretationReportDraftSnapshot(draft))
  return draft
}

function InterpretationStatus({
  status,
  completedAt,
  t,
  language,
}: {
  status: string
  completedAt: string | null
  t: (key: string) => string
  language: string
}) {
  const isCompleted = status === 'Completed'
  const isInProgress = status === 'InProgress'
  const label = isCompleted
    ? t('interpreter.completed')
    : isInProgress
      ? t('interpreter.status.inProgress')
      : t('interpreter.status.pending')
  const colors = isCompleted
    ? 'border-emerald-200 bg-emerald-50/80 text-emerald-800'
    : isInProgress
      ? 'border-blue-200 bg-blue-50/80 text-blue-800'
      : 'border-amber-200 bg-amber-50/80 text-amber-800'

  return (
    <section className={`rounded-xl border p-4 shadow-sm ${colors}`}>
      <div className="flex flex-wrap items-center gap-4">
        <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${
          isCompleted ? 'bg-emerald-600 text-white' : isInProgress ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700'
        }`}>
          {isCompleted ? <CheckCircle2 className="h-7 w-7" /> : <Loader2 className="h-6 w-6" />}
        </div>
        <div className="min-w-[180px] flex-1">
          <div className="text-xs font-medium opacity-70">{t('interpreter.statusLabel')}</div>
          <div className="text-xl font-bold">{label}</div>
          {isCompleted && completedAt && (
            <div className="mt-1 text-sm opacity-80">{t('interpreter.completedAt')} {formatDate(completedAt, language)}</div>
          )}
        </div>
      </div>
    </section>
  )
}

export default function InterpreterCase() {
  const navigate = useNavigate()
  const location = useLocation()
  const { requestId } = useParams<{ requestId: string }>()
  const { t, i18n } = useTranslation()
  const { user } = useAuth()
  const selectedRequestIds = useMemo(() => {
    const state = location.state as { selectedRequestIds?: unknown } | null
    const additionalIds = Array.isArray(state?.selectedRequestIds)
      ? state.selectedRequestIds.filter((value): value is string => typeof value === 'string')
      : []
    const requestIds = [...new Set(additionalIds)]
    if (requestId && !requestIds.includes(requestId)) requestIds.unshift(requestId)
    return requestIds
  }, [location.state, requestId])
  const annotationCacheScope = `${user?.id ?? ''}:${user?.businessId ?? localStorage.getItem('tenantId') ?? ''}`
  const mediaPreloadManager = getInterpreterMediaPreloadManager()
  const annotationLoadManager = useMemo(
    () => mediaPreloadManager.getAnnotationLoadManager(),
    [annotationCacheScope, mediaPreloadManager],
  )
  const caseLoadGenerationRef = useRef(0)
  const [caseData, setCaseData] =
    useState<InterpreterCaseData | null>(null)
  const [workspaceCases, setWorkspaceCases] = useState<InterpreterCaseData[]>([])
  const workspaceCasesRef = useRef(workspaceCases)
  workspaceCasesRef.current = workspaceCases
  const annotationOwnerRequestIdRef = useRef(new Map<string, string>())

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [workspaceLoadError, setWorkspaceLoadError] = useState(false)
  const [activeViewerRequestId, setActiveViewerRequestId] = useState(requestId)
  const [openingWindowElapsed, setOpeningWindowElapsed] = useState(false)
  const [initialImageStatus, setInitialImageStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  const [reportDraft, setReportDraft] = useState<InterpretationReportDraft>(
    createEmptyInterpretationReportDraft,
  )
  const [isReportFormOpen, setIsReportFormOpen] = useState(false)
  const [savingReport, setSavingReport] = useState(false)
  const [reportMessage, setReportMessage] = useState<string | null>(null)
  const [reportError, setReportError] = useState<string | null>(null)
  const reportActionTimingRef = useRef<InterpreterActionTiming | null>(null)
  const reportDraftsRef = useRef(new Map<string, InterpretationReportDraft>())
  const savedReportDraftSnapshotsRef = useRef(new Map<string, string>())
  const activeReportRequestIdRef = useRef(requestId ?? '')
  const [isReturnConfirmOpen, setIsReturnConfirmOpen] = useState(false)
  const [isReturningToRequests, setIsReturningToRequests] = useState(false)
  const [returnNavigationError, setReturnNavigationError] = useState<string | null>(null)

  const [openingReferral, setOpeningReferral] = useState(false)
  const [referralError, setReferralError] = useState<string | null>(null)
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null)
  const [pdfLoading, setPdfLoading] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [isPdfViewerOpen, setIsPdfViewerOpen] = useState(false)

  useEffect(() => {
    if (savingReport || !reportActionTimingRef.current) return
    const timing = reportActionTimingRef.current
    reportActionTimingRef.current = null
    logInterpreterActionTiming(timing)
  }, [savingReport])

  const updateActiveReportDraft = (draft: InterpretationReportDraft) => {
    const targetRequestId = activeReportRequestIdRef.current || requestId
    if (targetRequestId) reportDraftsRef.current.set(targetRequestId, draft)
    setReportDraft(draft)
  }

  const handleActiveWorkspaceStudyChange = (targetRequestId: string) => {
    const currentRequestId = activeReportRequestIdRef.current
    if (currentRequestId) {
      reportDraftsRef.current.set(currentRequestId, reportDraft)
    }

    const targetCase = workspaceCasesRef.current.find(item => item.requestId === targetRequestId)
    if (!targetCase) return
    const targetDraft = getOrCreateReportDraft(
      reportDraftsRef.current,
      savedReportDraftSnapshotsRef.current,
      targetCase,
    )
    if (currentRequestId !== targetRequestId) {
      setIsPdfViewerOpen(false)
      setPdfBlob(null)
      setPdfError(null)
    }
    activeReportRequestIdRef.current = targetRequestId
    setActiveViewerRequestId(targetRequestId)
    setReportDraft(targetDraft)
    setReportMessage(null)
    setReportError(null)
  }

  const loadCase = useCallback(async () => {
    const loadGeneration = ++caseLoadGenerationRef.current
    if (!requestId) {
      setError(t('interpreter.caseLoadError'))
      setLoading(false)
      return
    }

    const cachedCases = workspaceCasesRef.current
    const cachedCase = cachedCases.find(item => item.requestId === requestId)
    if (cachedCase && selectedRequestIds.every(id => cachedCases.some(item => item.requestId === id))) {
      const reportDraft = getOrCreateReportDraft(
        reportDraftsRef.current,
        savedReportDraftSnapshotsRef.current,
        cachedCase,
      )
      setError(null)
      setWorkspaceLoadError(false)
      setWorkspaceCases(cachedCases.filter(item => selectedRequestIds.includes(item.requestId)))
      setCaseData(cachedCase)
      if (activeReportRequestIdRef.current === cachedCase.requestId) {
        setReportDraft(reportDraft)
      }
      setReportMessage(null)
      setReportError(null)
      setLoading(false)
      return
    }

    try {
      setError(null)
      setWorkspaceLoadError(false)
      const selectedCachedCases = cachedCases.filter(item => selectedRequestIds.includes(item.requestId))
      setWorkspaceCases(selectedCachedCases)
      setCaseData(cachedCase ?? null)
      setLoading(!cachedCase)

      const loadRequest = (selectedId: string) => {
        void annotationLoadManager.preloadRequest(
          selectedId,
          async (signal) => {
            const annotations = await getInterpretationAnnotations(selectedId, signal)
            annotations.forEach(annotation => annotationOwnerRequestIdRef.current.set(annotation.id, selectedId))
            return annotations
          },
          (annotation) => ({
            instanceId: annotation.imagingInstanceId,
            frameNumber: annotation.frameNumber,
          }),
        ).then(() => {
          annotationLoadManager.getRequestAnnotations(selectedId).forEach(annotation => {
            annotationOwnerRequestIdRef.current.set(annotation.id, selectedId)
          })
        }).catch((batchError: unknown) => {
          console.error('Failed to preload interpreter annotations', batchError)
        })
        return mediaPreloadManager.getCaseForViewer(selectedId).then((data) => {
          mediaPreloadManager.consumeCase(selectedId)
          return data
        })
      }
      const addWorkspaceCase = (data: InterpreterCaseData) => {
        getOrCreateReportDraft(reportDraftsRef.current, savedReportDraftSnapshotsRef.current, data)
        annotationLoadManager.getRequestAnnotations(data.requestId).forEach(annotation => {
          annotationOwnerRequestIdRef.current.set(annotation.id, data.requestId)
        })
        setWorkspaceCases((current) => {
          const next = current.filter(item =>
            selectedRequestIds.includes(item.requestId) && item.requestId !== data.requestId
          )
          if (data.requestId === requestId) next.unshift(data)
          else next.push(data)
          return next
        })
      }

      const otherCaseLoads = selectedRequestIds
        .filter(selectedId => selectedId !== requestId && !selectedCachedCases.some(item => item.requestId === selectedId))
        .map(selectedId => loadRequest(selectedId).then((data) => {
          if (loadGeneration === caseLoadGenerationRef.current) addWorkspaceCase(data)
          return data
        }).catch((loadError: unknown) => {
          if (loadGeneration === caseLoadGenerationRef.current) setWorkspaceLoadError(true)
          console.error('Failed to load selected interpreter examination', { requestId: selectedId, error: loadError })
          throw loadError
        }))

      const data = cachedCase ?? await loadRequest(requestId)
      if (loadGeneration !== caseLoadGenerationRef.current) return
      addWorkspaceCase(data)
      setCaseData(data)
      if (activeReportRequestIdRef.current === data.requestId) {
        const reportDraft = getOrCreateReportDraft(
          reportDraftsRef.current,
          savedReportDraftSnapshotsRef.current,
          data,
        )
        setReportDraft(reportDraft)
      }
      setReportMessage(null)
      setReportError(null)
      setLoading(false)
      if (!data.series.some(series => series.instances.length > 0)) {
        setInitialImageStatus('error')
        mediaPreloadManager.releasePriority(data.requestId)
      }

      const otherResults = await Promise.allSettled(otherCaseLoads)
      if (loadGeneration === caseLoadGenerationRef.current) {
        setWorkspaceLoadError(otherResults.some(result => result.status === 'rejected'))
      }
    } catch (err) {
      console.error('Failed to load interpreter case', err)
      if (loadGeneration !== caseLoadGenerationRef.current) return
      setCaseData(null)
      setError(t('interpreter.caseLoadError'))
      mediaPreloadManager.releasePriority(requestId)
    } finally {
      if (loadGeneration === caseLoadGenerationRef.current) setLoading(false)
    }
  }, [annotationLoadManager, mediaPreloadManager, requestId, selectedRequestIds])

  useEffect(() => {
    void loadCase()
    return () => {
      caseLoadGenerationRef.current += 1
    }
  }, [loadCase])

  useEffect(() => {
    if (!activeViewerRequestId) return
    mediaPreloadManager.prioritize(activeViewerRequestId)
    setOpeningWindowElapsed(false)
    setInitialImageStatus('loading')
    const timer = window.setTimeout(() => setOpeningWindowElapsed(true), 2000)
    return () => {
      window.clearTimeout(timer)
      mediaPreloadManager.deactivate(activeViewerRequestId)
    }
  }, [activeViewerRequestId, mediaPreloadManager])

  useEffect(() => {
    setActiveViewerRequestId(requestId)
    if (!requestId) return
    activeReportRequestIdRef.current = requestId
    const targetCase = workspaceCasesRef.current.find(item => item.requestId === requestId)
    if (targetCase) {
      const targetDraft = getOrCreateReportDraft(
        reportDraftsRef.current,
        savedReportDraftSnapshotsRef.current,
        targetCase,
      )
      setReportDraft(targetDraft)
    }
  }, [requestId])

  const handleOpenReferral = async () => {
    if (!requestId || !caseData?.referral || openingReferral) {
      return
    }

    const newWindow = window.open('', '_blank')

    try {
      setOpeningReferral(true)
      setReferralError(null)

      const blob = await getReferral(requestId)
      const objectUrl = URL.createObjectURL(blob)

      if (newWindow) {
        newWindow.location.href = objectUrl
      } else {
        window.open(objectUrl, '_blank')
      }

      window.setTimeout(() => {
        URL.revokeObjectURL(objectUrl)
      }, 60_000)
    } catch (err) {
      console.error('Failed to open referral', err)

      if (newWindow) {
        newWindow.close()
      }

      setReferralError(t('interpreter.referralError'))
    } finally {
      setOpeningReferral(false)
    }
  }

  const updateWorkspaceCaseData = (targetRequestId: string, update: (current: InterpreterCaseData) => InterpreterCaseData) => {
    setWorkspaceCases((cases) => cases.map(item => item.requestId === targetRequestId ? update(item) : item))
    setCaseData((current) => current?.requestId === targetRequestId ? update(current) : current)
  }

  const persistReportDraft = async (
    targetRequestId: string,
    draftToSave: InterpretationReportDraft,
    timing?: InterpreterActionTiming,
    onConfirmed?: () => void,
  ) => {
    const snapshotBeforeSave = interpretationReportDraftSnapshot(draftToSave)
    const payload = encodeInterpretationReportDraft(draftToSave)
    const saveRequest = (onRequestSent: () => void) => saveInterpretationReport(
      targetRequestId,
      payload.content,
      payload.contentFormat,
      onRequestSent,
    )
    const report = await (timing
      ? timeInterpreterRequest(timing, 'saveDraft', saveRequest)
      : saveRequest(() => {}))
    onConfirmed?.()
    const savedDraft = decodeInterpretationReportDraft(report)
    const savedSnapshot = interpretationReportDraftSnapshot(savedDraft)
    updateWorkspaceCaseData(targetRequestId, (current) => ({
      ...current,
      status: current.status === 'Pending' ? 'InProgress' : current.status,
      report,
    }))
    const currentDraft = reportDraftsRef.current.get(targetRequestId)
    if (!currentDraft || interpretationReportDraftSnapshot(currentDraft) === snapshotBeforeSave) {
      reportDraftsRef.current.set(targetRequestId, savedDraft)
      if (activeReportRequestIdRef.current === targetRequestId) setReportDraft(savedDraft)
    }
    savedReportDraftSnapshotsRef.current.set(targetRequestId, savedSnapshot)
    return report
  }

  const handleSaveReport = async () => {
    const targetRequestId = activeReportRequestIdRef.current || requestId
    if (!targetRequestId || savingReport) {
      return false
    }

    const timing = startInterpreterActionTiming('viewerDraftSave')
    reportActionTimingRef.current = timing
    try {
      setSavingReport(true)
      setReportMessage(null)
      setReportError(null)
      await persistReportDraft(targetRequestId, reportDraft, timing, () => {
        if (activeReportRequestIdRef.current === targetRequestId) {
          setReportMessage(t('interpreter.draftSaved'))
        }
      })
      return true
    } catch (err) {
      console.error('Failed to save interpretation report', err)
      if (activeReportRequestIdRef.current === targetRequestId) setReportError(t('interpreter.saveError'))
      return false
    } finally {
      setSavingReport(false)
    }
  }

  const getUnsavedReportRequestIds = () => workspaceCasesRef.current
    .map((workspaceCase) => workspaceCase.requestId)
    .filter((targetRequestId) => {
      const currentDraft = reportDraftsRef.current.get(targetRequestId)
      const savedSnapshot = savedReportDraftSnapshotsRef.current.get(targetRequestId)
      return !!currentDraft
        && !!savedSnapshot
        && interpretationReportDraftSnapshot(currentDraft) !== savedSnapshot
    })

  const leaveViewerAndReturn = async () => {
    if (isReturningToRequests) return
    setIsReturningToRequests(true)
    setReturnNavigationError(null)
    try {
      if (document.fullscreenElement) {
        if (typeof document.exitFullscreen !== 'function') {
          throw new Error('Fullscreen exit is not supported by this browser.')
        }
        await document.exitFullscreen()
        if (document.fullscreenElement) {
          throw new Error('The document is still in fullscreen after the exit request.')
        }
      }
      setIsReturnConfirmOpen(false)
      navigate('/interpreter/requests')
    } catch (error) {
      console.error('Failed to exit fullscreen before returning to examinations', error)
      setReturnNavigationError(t('interpreter.fullscreenExitFailed'))
    } finally {
      setIsReturningToRequests(false)
    }
  }

  const requestBackToRequests = () => {
    setReturnNavigationError(null)
    if (getUnsavedReportRequestIds().length > 0) {
      setIsReturnConfirmOpen(true)
      return
    }
    void leaveViewerAndReturn()
  }

  const handleSaveAndReturn = async () => {
    if (savingReport) return
    const unsavedRequestIds = getUnsavedReportRequestIds()
    if (unsavedRequestIds.length === 0) {
      await leaveViewerAndReturn()
      return
    }

    try {
      setSavingReport(true)
      setReportError(null)
      for (const targetRequestId of unsavedRequestIds) {
        const draft = reportDraftsRef.current.get(targetRequestId)
        if (draft) await persistReportDraft(targetRequestId, draft)
      }
      await leaveViewerAndReturn()
    } catch (saveError) {
      console.error('Failed to save interpreter drafts before returning to examinations', saveError)
      setReportError(t('interpreter.saveError'))
    } finally {
      setSavingReport(false)
    }
  }

  const handleViewPdf = async () => {
    const targetRequestId = activeReportRequestIdRef.current || requestId
    const targetCase = workspaceCasesRef.current.find(item => item.requestId === targetRequestId)
      ?? (caseData?.requestId === targetRequestId ? caseData : null)
    if (!targetRequestId || !targetCase?.hasFinalPdf || pdfLoading) return

    try {
      setPdfLoading(true)
      setPdfError(null)
      setIsPdfViewerOpen(true)
      setPdfBlob(await getInterpretationPdf(targetRequestId))
    } catch (err) {
      console.error('Failed to load interpretation PDF', err)
      setPdfError('לא ניתן היה להציג את קובץ ה-PDF.')
    } finally {
      setPdfLoading(false)
    }
  }

  const handleDownloadPdf = async () => {
    const targetRequestId = activeReportRequestIdRef.current || requestId
    const targetCase = workspaceCasesRef.current.find(item => item.requestId === targetRequestId)
      ?? (caseData?.requestId === targetRequestId ? caseData : null)
    if (!targetRequestId || !targetCase?.hasFinalPdf || pdfLoading) return

    try {
      setPdfLoading(true)
      setPdfError(null)
      const blob = await getInterpretationPdf(targetRequestId, true)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `interpretation-${targetCase.accessionNumber}.pdf`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      console.error('Failed to download interpretation PDF', err)
      setPdfError('לא ניתן היה להוריד את קובץ ה-PDF.')
    } finally {
      setPdfLoading(false)
    }
  }

  const viewerSeries = useMemo<ImagingSeriesDetail[]>(() => {
    return workspaceCases.flatMap((workspaceCase) =>
      workspaceCase.series.map((series) => ({
        id: `${workspaceCase.requestId}:${series.id}`,
        seriesInstanceUID: series.seriesInstanceUID,
        modality: series.modality,
        seriesNumber: series.seriesNumber,
        seriesDescription: series.seriesDescription,
        createdAt: workspaceCase.receivedAt,
        instances: series.instances.map(
          (instance): ImagingInstanceDetail => ({
            id: instance.id,
            sopInstanceUID: instance.sopInstanceUID,
            sopClassUID: instance.sopClassUID,
            instanceNumber: instance.instanceNumber,
            fileSizeBytes: instance.fileSizeBytes,
            storageStatus: 'LocalAndS3',
            modality: series.modality,
            receivedAt: workspaceCase.receivedAt,
          })
        ),
      }))
    )
  }, [workspaceCases])

  const viewerInstances = useMemo(
    () => viewerSeries.flatMap((series) => series.instances),
    [viewerSeries]
  )

  const viewerStudy = useMemo<ImagingStudyHierarchy | null>(() => {
    if (!caseData) {
      return null
    }

    return {
      id: `${caseData.imagingStudyId}:${selectedRequestIds.join(',')}`,
      imagingOrderId: caseData.imagingOrderId,
      accessionNumber: caseData.accessionNumber,
      studyInstanceUID: caseData.studyInstanceUID,
      modality: caseData.modality,
      status: caseData.studyStatus,
      receivedAt: caseData.receivedAt,
      storageStatus: 'LocalAndS3',
      createdAt: caseData.receivedAt,
      series: viewerSeries,
    }
  }, [caseData, selectedRequestIds, viewerSeries])
  const viewerStudyContexts = useMemo(
    () => workspaceCases.map((workspaceCase) => ({
      requestId: workspaceCase.requestId,
      patientId: workspaceCase.clientId,
      patientName: workspaceCase.clientDisplayName,
      accessionNumber: workspaceCase.accessionNumber,
      modality: workspaceCase.modality,
      scheduledStartTime: workspaceCase.scheduledStartTime,
      seriesIds: viewerSeries
        .filter((series) => series.id.startsWith(`${workspaceCase.requestId}:`))
        .map((series) => series.id),
    })),
    [viewerSeries, workspaceCases],
  )
  const workspaceCasesById = useMemo(
    () => new Map(workspaceCases.map((workspaceCase) => [workspaceCase.requestId, workspaceCase])),
    [workspaceCases],
  )
  const activeReportRequestId = activeViewerRequestId ?? requestId ?? ''
  const activeReportCase = workspaceCasesById.get(activeReportRequestId) ?? caseData
  const hasActiveReportDraft = !!activeReportCase?.report
    || hasInterpretationReportDraftState(reportDraft)
  const isReportDirty = getUnsavedReportRequestIds().length > 0
  const viewerRequestIdByInstanceId = useMemo(
    () => new Map(workspaceCases.flatMap((workspaceCase) =>
      workspaceCase.series.flatMap((series) => series.instances.map((instance) => [instance.id, workspaceCase.requestId] as const))
    )),
    [workspaceCases],
  )
  const getWorkspaceCaseForInstance = (instanceId: string) => {
    const ownerRequestId = viewerRequestIdByInstanceId.get(instanceId)
    const ownerCase = ownerRequestId ? workspaceCasesById.get(ownerRequestId) : undefined
    if (!ownerCase) throw new Error('The image does not belong to a selected examination.')
    return ownerCase
  }
  const totalInstances = useMemo(
    () =>
      caseData?.series.reduce(
        (total, series) => total + series.instances.length,
        0
      ) ?? 0,
    [caseData]
  )
  const activeRequestId = requestId ?? caseData?.requestId ?? ''
  const showOpeningLoader = viewerInstances.length > 0
    && !!viewerStudy
    && initialImageStatus !== 'error'
    && (!openingWindowElapsed || initialImageStatus === 'loading')

  if (loading) {
    return (
      <div
        dir={i18n.dir()}
        role="status"
        aria-live="polite"
        className="flex h-full flex-col items-center justify-center gap-3 bg-[#4B4A3F] p-12 text-center text-white"
      >
        <Loader2 className="h-9 w-9 animate-spin text-amber-400" />
        <p className="text-sm font-medium text-slate-100">
          {t('interpreter.viewer.preparingExamination')}
        </p>
      </div>
    )
  }

  if (error || !caseData) {
    return (
      <div dir={i18n.dir()} className="flex h-full flex-col items-center justify-center bg-[#4B4A3F] p-4">
        <div className="w-full max-w-xl">
          <div className="mb-5 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => void loadCase()}
              className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg bg-blue-600 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
            >
              <RefreshCw className="h-4 w-4" />
              {t('interpreter.viewer.tryAgain')}
            </button>
            <button
              type="button"
              onClick={requestBackToRequests}
              className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-500 focus:ring-offset-2"
            >
              <ArrowRight className="h-4 w-4" />
              {t('interpreter.viewer.backToExaminations')}
            </button>
          </div>

          <div className="rounded-xl border border-red-200 bg-white p-10 text-center shadow-sm">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-50">
              <AlertCircle className="h-6 w-6 text-red-600" />
            </div>

            <h2 className="font-semibold text-slate-900">
              {t('interpreter.caseLoadError')}
            </h2>

            <p className="mt-2 text-sm text-slate-500">
              {error}
            </p>
          </div>
        </div>
      </div>
    )
  }

  const reportCase = activeReportCase ?? caseData
  const reportEditorPanel = (
    <section className="flex h-full min-h-0 min-w-0 flex-col bg-white shadow-sm">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate font-bold text-slate-950">{t('interpreter.reportTitle')}</h2>
          <p className="mt-1 truncate text-xs text-slate-500">
            {t('interpreter.reportSubtitle')} · {reportCase.clientDisplayName} · {reportCase.accessionNumber}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setIsReportFormOpen(false)}
          className="shrink-0 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          {t('interpreter.viewer.menu.backToViewer')}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <InterpretationReportEditor
          modality={reportCase.modality}
          value={reportDraft}
          defaults={{
            examDate: getStructuredExamDateValue(reportCase.performedAt),
            interpreterName: user?.name ?? '',
          }}
          onChange={(draft) => {
            updateActiveReportDraft(draft)
            setReportMessage(null)
            setReportError(null)
          }}
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {reportCase.status !== 'Completed' && <button type="button" onClick={() => void handleSaveReport()} disabled={savingReport} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60">
            {savingReport && <Loader2 className="h-4 w-4 animate-spin" />}{savingReport ? t('interpreter.saving') : t('interpreter.saveDraft')}
          </button>}
          {reportCase.status !== 'Completed' && isReportDirty && <span className="text-xs text-amber-700">{t('interpreter.reportUnsaved')}</span>}
        </div>
        {reportCase.status === 'Completed' && <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">{t('interpreter.completed')}</div>}
        {reportCase.status === 'Completed' && reportCase.hasFinalPdf && <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => void handleViewPdf()} disabled={pdfLoading} className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-60"><Eye className="h-4 w-4" />{t('interpreter.viewPdf')}</button>
          <button type="button" onClick={() => void handleDownloadPdf()} disabled={pdfLoading} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"><Download className="h-4 w-4" />{t('interpreter.downloadPdf')}</button>
        </div>}
        {reportMessage && <div className="mt-3 text-sm text-emerald-600">{reportMessage}</div>}
        {reportError && <div className="mt-3 text-sm text-red-600">{reportError}</div>}
        {pdfError && <div className="mt-3 text-sm text-red-600">{pdfError}</div>}
      </div>
    </section>
  )

  return (
    <div dir={i18n.dir()} className="relative h-full min-h-0 overflow-hidden bg-slate-950 text-slate-900">
      <div className="hidden">
        <button
          type="button"
          onClick={requestBackToRequests}
          className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg bg-blue-600 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
        >
          <ArrowRight className="h-4 w-4" />
          {t('interpreter.backToRequests')}
        </button>
        <div className="text-xs text-slate-400">{t('interpreter.currentCase')} · {formatDate(caseData.requestedAt, i18n.language)}</div>
      </div>

      <header className="hidden">
        <div>
          <div className="mb-1 text-xs font-semibold uppercase tracking-widest text-blue-600">{t('interpreter.currentCase')}</div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950">{getImagingModalityLabel(caseData.modality, t)} ({caseData.modality})</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
            <span>{caseData.clientDisplayName}</span>
            <span className="text-slate-300">|</span>
            <span dir="ltr" className="font-medium text-slate-700">{caseData.accessionNumber}</span>
          </div>
        </div>
        <div className="text-sm text-slate-500">{t('interpreter.seriesImages', { series: caseData.series.length, images: totalInstances })}</div>
      </header>

      <div className="h-full min-h-0">
        <aside className="hidden">
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center gap-2 border-b border-slate-100 pb-3">
              <UserRound className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-bold">{t('interpreter.patientDetails')}</h2>
            </div>
            <div className="text-sm">
              <div className="text-[11px] text-slate-400">{t('interpreter.patientName')}</div>
              <div className="mt-1 font-semibold text-slate-900">{caseData.clientDisplayName}</div>
            </div>
          </section>

          {caseData.technicianNotes ? (
            <TechnicianNotesCard
              title={t('interpreter.technicianNotes')}
              notes={caseData.technicianNotes}
              direction={i18n.dir()}
            />
          ) : null}

          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center gap-2 border-b border-slate-100 pb-3">
              <FileText className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-bold">{t('interpreter.referral')}</h2>
            </div>
            <div className="space-y-3 text-sm">
              <div>
                <div className="text-[11px] text-slate-400">{t('interpreter.referringDoctor')}</div>
                <div className="mt-1 font-semibold">{caseData.referringDoctorName || t('interpreter.notSpecified')}</div>
              </div>
              {caseData.referral ? (
                <div className="border-t border-slate-100 pt-3">
                  <div className="truncate font-medium text-slate-800">{caseData.referral.fileName}</div>
                  <div className="mt-1 text-xs text-slate-500">{(caseData.referral.fileSize / 1024).toFixed(1)} KB</div>
                  <button
                    type="button"
                    onClick={() => void handleOpenReferral()}
                    disabled={openingReferral}
                    className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-800 disabled:opacity-60"
                  >
                    {openingReferral && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {openingReferral ? t('interpreter.openingReferral') : t('interpreter.viewReferral')}
                  </button>
                  {referralError && <div className="mt-2 text-xs text-red-600">{referralError}</div>}
                </div>
              ) : <div className="border-t border-slate-100 pt-3 text-xs text-slate-500">{t('interpreter.noReferral')}</div>}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center gap-2 border-b border-slate-100 pb-3">
              <Hash className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-bold">{t('interpreter.examDetails')}</h2>
            </div>
            <dl className="space-y-3 text-sm">
              <div><dt className="text-[11px] text-slate-400">{t('interpreter.accessionNumber')}</dt><dd dir="ltr" className="mt-1 font-semibold">{caseData.accessionNumber}</dd></div>
              <div><dt className="text-[11px] text-slate-400">{t('interpreter.examDate')}</dt><dd className="mt-1 font-semibold">{formatDate(caseData.scheduledStartTime, i18n.language)}</dd></div>
              <div><dt className="text-[11px] text-slate-400">{t('interpreter.receivedInSystem')}</dt><dd className="mt-1 font-semibold">{formatDate(caseData.receivedAt, i18n.language)}</dd></div>
              <div><dt className="text-[11px] text-slate-400">{t('interpreter.studyId')}</dt><dd dir="ltr" className="mt-1 truncate text-xs text-slate-600">{caseData.studyInstanceUID}</dd></div>
            </dl>
          </section>
        </aside>

        <main className="h-full min-h-0 min-w-0 overflow-y-auto">
          <div className="hidden">
            <InterpretationStatus
              status={caseData.status}
              completedAt={caseData.completedAt}
              t={t}
              language={i18n.language}
            />
          </div>

          <div className="h-full min-h-0 min-w-0">
            <section className="relative h-full min-h-0 w-full max-w-full overflow-hidden bg-[#4B4A3F]">
              <div className="hidden">
                <div className="flex items-center gap-2">
                  <Stethoscope className="h-4 w-4 text-blue-600" />
                  <h2 className="text-sm font-bold">{t('interpreter.dicomViewer')}</h2>
                </div>
                <span className="text-xs text-slate-500">{t('interpreter.seriesImages', { series: caseData.series.length, images: totalInstances })}</span>
              </div>
              <div className="h-full min-h-0 w-full max-w-full overflow-hidden">
              {viewerInstances.length > 0 && viewerStudy ? (
                <Suspense fallback={<div role="status" aria-live="polite" className="flex h-full min-h-72 flex-col items-center justify-center gap-3 bg-[#4B4A3F] text-sm text-white"><Loader2 className="h-9 w-9 animate-spin text-amber-400" />{t('interpreter.viewer.preparingExamination')}</div>}>
                  <DicomViewer
                    instances={viewerInstances}
                    series={viewerSeries}
                    study={viewerStudy}
                    workspaceMode
                    workspaceStudies={viewerStudyContexts}
                    activeStudyId={activeViewerRequestId ?? activeRequestId}
                    onActiveStudyChange={handleActiveWorkspaceStudyChange}
                    onInitialImageReady={(targetRequestId) => {
                      const selectedId = activeViewerRequestId ?? caseData.requestId
                      if (targetRequestId && targetRequestId !== selectedId) return
                      setInitialImageStatus('ready')
                      mediaPreloadManager.releasePriority(selectedId)
                    }}
                    onInitialImageError={(targetRequestId) => {
                      const selectedId = activeViewerRequestId ?? caseData.requestId
                      if (targetRequestId && targetRequestId !== selectedId) return
                      setInitialImageStatus('error')
                      mediaPreloadManager.releasePriority(selectedId)
                    }}
                    onBackToExaminations={requestBackToRequests}
                    workspacePanelOpen={isReportFormOpen}
                    workspacePanelContent={reportEditorPanel}
                    workspacePanelActionLabel={hasActiveReportDraft
                      ? t('interpreter.viewer.menu.continueInterpretation')
                      : t('interpreter.viewer.menu.writeInterpretation')}
                    onOpenReport={(targetRequestId) => {
                      handleActiveWorkspaceStudyChange(targetRequestId)
                      setIsReportFormOpen(true)
                    }}
                    workspaceLoadError={workspaceLoadError}
                    onRetryWorkspaceLoad={() => void loadCase()}
                    annotationLoadManager={annotationLoadManager}
                    annotationRequestId={activeViewerRequestId ?? caseData.requestId}
                    resolveAnnotationRequestId={(instanceId) => viewerRequestIdByInstanceId.get(instanceId) ?? null}
                    reloadStudyAnnotations={async (targetRequestId, signal) => {
                      const annotations = await getInterpretationAnnotations(targetRequestId, signal)
                      annotationOwnerRequestIdRef.current.forEach((ownerRequestId, annotationId) => {
                        if (ownerRequestId === targetRequestId) annotationOwnerRequestIdRef.current.delete(annotationId)
                      })
                      annotations.forEach(annotation => annotationOwnerRequestIdRef.current.set(annotation.id, targetRequestId))
                      return annotations
                    }}
                    readOnly
                    canViewAnnotations
                    allowLocalAnnotations
                    loadInstanceFile={(instanceId, signal, priority) => {
                      const ownerCase = getWorkspaceCaseForInstance(instanceId)
                      return mediaPreloadManager.getInstanceFile(
                        ownerCase.requestId,
                        instanceId,
                        ownerCase.viewerSessionToken,
                        signal,
                        priority,
                      )
                    }}
                    loadInstanceAnnotations={async (instanceId, frameNumber, signal) => {
                      const ownerCase = getWorkspaceCaseForInstance(instanceId)
                      const annotations = await getInstanceAnnotations(ownerCase.requestId, instanceId, frameNumber, signal)
                      annotations.forEach(annotation => annotationOwnerRequestIdRef.current.set(annotation.id, ownerCase.requestId))
                      return annotations
                    }}
                    createMarkerAnnotation={async (request) => {
                      const ownerCase = getWorkspaceCaseForInstance(request.imagingInstanceId)
                      const annotation = await createInstanceMarker(ownerCase.requestId, request.imagingInstanceId, request)
                      annotationOwnerRequestIdRef.current.set(annotation.id, ownerCase.requestId)
                      return annotation
                    }}
                    updateMarkerAnnotation={async (annotationId, request) => {
                      const ownerRequestId = annotationOwnerRequestIdRef.current.get(annotationId)
                      if (!ownerRequestId) throw new Error('The annotation is not scoped to a selected examination.')
                      const annotation = await updateInstanceMarker(ownerRequestId, annotationId, request)
                      annotationOwnerRequestIdRef.current.set(annotation.id, ownerRequestId)
                      return annotation
                    }}
                    createMeasurementAnnotation={async (request) => {
                      const ownerCase = getWorkspaceCaseForInstance(request.imagingInstanceId)
                      const annotation = await createInterpretationMeasurement(ownerCase.requestId, request)
                      annotationOwnerRequestIdRef.current.set(annotation.id, ownerCase.requestId)
                      return annotation
                    }}
                    updateMeasurementAnnotation={async (annotationId, request) => {
                      const ownerRequestId = annotationOwnerRequestIdRef.current.get(annotationId)
                      if (!ownerRequestId) throw new Error('The annotation is not scoped to a selected examination.')
                      const annotation = await updateInterpretationMeasurement(ownerRequestId, annotationId, request)
                      annotationOwnerRequestIdRef.current.set(annotation.id, ownerRequestId)
                      return annotation
                    }}
                    deleteMarkerAnnotation={async (annotationId) => {
                      const ownerRequestId = annotationOwnerRequestIdRef.current.get(annotationId)
                      if (!ownerRequestId) throw new Error('The annotation is not scoped to a selected examination.')
                      await deleteInstanceMarker(ownerRequestId, annotationId)
                      annotationOwnerRequestIdRef.current.delete(annotationId)
                    }}
                    deleteMeasurementAnnotation={async (annotationId) => {
                      const ownerRequestId = annotationOwnerRequestIdRef.current.get(annotationId)
                      if (!ownerRequestId) throw new Error('The annotation is not scoped to a selected examination.')
                      const deleted = await deleteInterpretationMeasurement(ownerRequestId, annotationId)
                      annotationOwnerRequestIdRef.current.delete(annotationId)
                      return deleted
                    }}
                    deleteAllMeasurementAnnotations={async (targetRequestId): Promise<DeletedInterpretationMeasurement[] | void> => {
                      if (targetRequestId !== (activeViewerRequestId ?? caseData.requestId) || !workspaceCasesById.has(targetRequestId)) {
                        throw new Error('Bulk measurement deletion is limited to the active examination.')
                      }
                      const deleted = await deleteInterpretationMeasurements(targetRequestId)
                      deleted?.forEach(annotation => annotationOwnerRequestIdRef.current.delete(annotation.id))
                      return deleted
                    }}
                  />
                </Suspense>
              ) : isReportFormOpen ? reportEditorPanel : (
                <div className="flex min-h-72 items-center justify-center rounded-lg bg-[#4B4A3F] p-6 text-center">
                  <div>
                    <Stethoscope className="mx-auto h-8 w-8 text-slate-600" />
                    <p className="mt-3 text-sm text-slate-400">{t('interpreter.dicomViewer')}</p>
                    <p className="mt-1 text-xs text-slate-600">{t('interpreter.noImages')}</p>
                    <button type="button" onClick={() => {
                      handleActiveWorkspaceStudyChange(activeReportRequestId)
                      setIsReportFormOpen(true)
                    }} className="mt-4 rounded-lg border border-slate-600 px-3 py-2 text-sm font-semibold text-slate-200 transition hover:bg-slate-800">
                      {hasActiveReportDraft
                        ? t('interpreter.viewer.menu.continueInterpretation')
                        : t('interpreter.viewer.menu.writeInterpretation')}
                    </button>
                  </div>
                </div>
              )}
              </div>
              {showOpeningLoader && (
                <div
                  role="status"
                  aria-live="polite"
                  className="absolute inset-0 z-[80] flex flex-col items-center justify-center gap-3 bg-[#4B4A3F] text-sm font-medium text-white"
                >
                  <Loader2 className="h-9 w-9 animate-spin text-amber-400" />
                  <span>{t('interpreter.viewer.preparingExamination')}</span>
                </div>
              )}
            </section>

          </div>
        </main>
      </div>
      {returnNavigationError && !isReturnConfirmOpen && (
        <div role="alert" className="absolute inset-x-4 bottom-4 z-[140] rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800 shadow-xl">
          {returnNavigationError}
        </div>
      )}
      {isReturnConfirmOpen && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="interpreter-unsaved-report-title"
            dir={i18n.dir()}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-2xl"
          >
            <h2 id="interpreter-unsaved-report-title" className="text-lg font-bold text-slate-900">
              {t('interpreter.returnWithUnsavedChangesTitle')}
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              {t('interpreter.returnWithUnsavedChangesDescription')}
            </p>
            {reportError && <p role="alert" className="mt-3 text-sm text-red-700">{reportError}</p>}
            {returnNavigationError && <p role="alert" className="mt-3 text-sm text-red-700">{returnNavigationError}</p>}
            <div className="mt-5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleSaveAndReturn()}
                disabled={savingReport || isReturningToRequests}
                className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {savingReport ? t('interpreter.saving') : t('interpreter.saveAndReturn')}
              </button>
              <button
                type="button"
                onClick={() => void leaveViewerAndReturn()}
                disabled={savingReport || isReturningToRequests}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {t('interpreter.returnWithoutSaving')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsReturnConfirmOpen(false)
                  setReturnNavigationError(null)
                }}
                disabled={savingReport || isReturningToRequests}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {t('interpreter.continueEditing')}
              </button>
            </div>
          </section>
        </div>
      )}
      <PdfViewerModal
        isOpen={isPdfViewerOpen}
        blob={pdfBlob}
        loading={pdfLoading}
        error={pdfError}
        title={`${t('interpreter.reportTitle')} - ${getImagingModalityLabel(reportCase.modality, t)}`}
        onClose={() => { setIsPdfViewerOpen(false); setPdfBlob(null); setPdfError(null) }}
      />
    </div>
  )
}




