import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'react-toastify'
import { ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, Circle, Contrast, CornerUpRight, Crosshair, Eraser, FileImage, FileText, FlipHorizontal2, FlipVertical2, Hand, LayoutGrid, Loader2, Maximize, Minimize, Minus, MoreHorizontal, MousePointer, MoveHorizontal, Pause, Play, Plus, Redo2, RefreshCw, RectangleHorizontal, Ruler, RotateCcw, RotateCw, Scan, SunMedium, Trash2, Undo2, ZoomIn } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { imagingService } from '@/api'
import type {
  CanonicalAnnotationGeometry,
  CreateImagingAnnotationRequest,
  ImagingAnnotation,
  ImagingInstanceDetail,
  ImagingSeriesDetail,
  ImagingStudyHierarchy,
  UpdateImagingAnnotationRequest,
} from '@/api/imaging'
import {
  backgroundDicomDownloadWorkers,
  DicomDownloadCancelledError,
  DicomDownloadQueue,
  foregroundDicomDownloadWorkers,
  isDicomDownloadCancellation,
  maxConcurrentDicomDownloads,
  reportDicomViewportLoadFailure,
  type DicomDownloadContext,
} from './dicomDownloadQueue'
import { attachWorkspaceImageWheelScroll } from './workspaceImageWheelScroll'

const WORKSPACE_TOAST_CONTAINER_ID = 'interpreter-viewer'

type ViewerToastKind = 'error' | 'info' | 'success' | 'warning'

function showViewerToast(workspaceMode: boolean, kind: ViewerToastKind, message: string) {
  const options = workspaceMode ? { containerId: WORKSPACE_TOAST_CONTAINER_ID } : undefined
  if (kind === 'error') toast.error(message, options)
  else if (kind === 'info') toast.info(message, options)
  else if (kind === 'warning') toast.warning(message, options)
  else toast.success(message, options)
}
import {
  AnnotationLoadManager,
  applyAnnotationsIfCurrent,
  resolveAnnotationRequestIdForInstance,
  shouldReportAnnotationLoadFailure,
} from './annotationLoadManager'
import { DelayedViewportLoading } from './delayedViewportLoading'

let cornerstoneCoreModule: any = null
let cornerstoneLoaderModule: any = null
let cornerstoneToolsModule: any = null
let sideMarkerToolClasses: any[] = []
let cornerstoneReady = false
let cornerstoneToolsInitialized = false
let cornerstoneToolsRegistered = false
let cornerstoneReadyPromise: Promise<{ core: any; loader: any; tools: any }> | null = null

const optionalToolNames = [
  'LengthTool',
  'BidirectionalTool',
  'AngleTool',
  'ProbeTool',
  'EllipticalROITool',
  'RectangleROITool',
  'ArrowAnnotateTool',
] as const

const sideMarkerLabels = ['L', 'R', 'AP', 'PA', 'LAT'] as const
const sideMarkerToolNames = sideMarkerLabels.map((label) => `${label}Marker`)
const measurementToolNames = new Set([
  'Length',
  'Bidirectional',
  'Angle',
  'Probe',
  'EllipticalROI',
  'RectangleROI',
])
const persistedToolNames = new Set([...optionalToolNames.map((name) => name.replace('Tool', '')), ...sideMarkerToolNames])
const isSideMarkerToolName = (toolName: string | undefined): boolean => !!toolName && sideMarkerToolNames.includes(toolName)
const isMeasurementToolName = (toolName: string | undefined): boolean => !!toolName && measurementToolNames.has(toolName)
type ViewerLoadScope = DicomDownloadContext & { controller: AbortController }

interface DeletedMeasurement {
  id: string
  imagingInstanceId: string
  frameNumber: number
  annotationUid: string
}

interface AnnotationLocation {
  instanceId: string
  frameNumber: number
}

interface WorkspaceViewportSnapshot {
  seriesId: string | null
  instanceId: string | null
  frameIndex: number
}

const createSideMarkerTools = (core: any, tools: any) => {
  return sideMarkerLabels.map((label) => {
    const toolName = `${label}Marker`
    return class SideMarkerTool extends tools.AnnotationTool {
      static toolName = toolName

      constructor(props: any = {}, defaults: any = {}) {
        super(props, { supportedInteractionTypes: ['Mouse', 'Touch'], ...defaults })
        this._dragCallback = (event: any) => {
          if (!this.editData) return
          const annotation = this.editData.annotation
          const delta = event.detail.deltaPoints.world
          const point = annotation.data.handles.points[0]
          point[0] += delta[0]
          point[1] += delta[1]
          point[2] += delta[2]
          annotation.invalidated = true
          tools.annotation.state.triggerAnnotationModified(annotation, event.detail.element, tools.Enums.ChangeTypes.HandlesUpdated)
          core.getEnabledElement(event.detail.element)?.viewport?.render?.()
        }
        this._endCallback = (event: any) => {
          if (!this.editData) return
          const annotation = this.editData.annotation
          const element = event.detail.element
          annotation.highlighted = false
          annotation.data.handles.activeHandleIndex = null
          this._deactivateModify(element)
          tools.annotation.state.triggerAnnotationModified(annotation, element, tools.Enums.ChangeTypes.HandlesUpdated)
          this.editData = null
          core.getEnabledElement(element)?.viewport?.render?.()
        }
      }

      addNewAnnotation(event: any) {
        const { element, currentPoints } = event.detail
        const enabledElement = core.getEnabledElement(element)
        if (!enabledElement?.viewport) return null
        const viewport = enabledElement.viewport
        const annotation = {
          annotationUID: crypto.randomUUID(),
          metadata: {
            toolName,
            FrameOfReferenceUID: viewport.getFrameOfReferenceUID?.(),
            referencedImageId: viewport.getCurrentImageId?.(),
            viewPlaneNormal: viewport.getCamera?.().viewPlaneNormal,
            viewUp: viewport.getCamera?.().viewUp,
          },
          data: { label, handles: { points: [[...currentPoints.world]], activeHandleIndex: null } },
          highlighted: false,
          isLocked: false,
          isVisible: true,
          invalidated: true,
          isSelected: false,
        }
        tools.annotation.state.addAnnotation(annotation, element)
        tools.annotation.state.triggerAnnotationCompleted(annotation)
        viewport.render?.()
        event.preventDefault?.()
        return annotation
      }

      isPointNearTool(element: HTMLDivElement, annotation: any, canvasPoint: number[], proximity: number) {
        const viewport = core.getEnabledElement(element)?.viewport
        const anchor = annotation.data?.handles?.points?.[0]
        if (!viewport || !anchor) return false
        const [x, y] = viewport.worldToCanvas(anchor)
        return Math.hypot(x - canvasPoint[0], y - canvasPoint[1]) <= Math.max(proximity, 18)
      }

      toolSelectedCallback(event: any, annotation: any) {
        const element = event.detail.element
        tools.annotation.selection?.deselectAnnotation?.()
        tools.annotation.selection?.setAnnotationSelected?.(annotation.annotationUID)
        annotation.highlighted = true
        this.editData = { annotation, viewportIdsToRender: [core.getEnabledElement(element)?.viewportId].filter(Boolean) }
        this._activateModify(element)
        event.preventDefault?.()
      }

      handleSelectedCallback(event: any, annotation: any) {
        this.toolSelectedCallback(event, annotation)
      }

      cancel(element: HTMLDivElement) {
        if (!this.editData) return
        this._deactivateModify(element)
        const annotationUid = this.editData.annotation.annotationUID
        this.editData = null
        return annotationUid
      }

      renderAnnotation(enabledElement: any, svgDrawingHelper: any) {
        const viewport = enabledElement.viewport
        const annotations = tools.annotation.state.getAnnotations(toolName, viewport.element) ?? []
        annotations.forEach((annotation: any) => {
          const anchor = annotation.data?.handles?.points?.[0]
          if (!anchor) return
          tools.drawing.drawTextBox(svgDrawingHelper, annotation.annotationUID, 'side-marker', [annotation.data.label || label], viewport.worldToCanvas(anchor), {
            padding: 5,
            centerX: true,
            centerY: true,
            fontSize: '20px',
            fontFamily: 'Arial, sans-serif',
            color: '#fef08a',
            background: 'rgba(15, 23, 42, 0.9)',
            textBoxBorderRadius: 4,
          })
        })
        return annotations.length > 0
      }
    }
  })
}

const toDatabaseFrameNumber = (frameIndex: number): number => Math.max(1, frameIndex + 1)

const canonicalizeGeometryValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizeGeometryValue)
  if (!value || typeof value !== 'object') return value
  const result: Record<string, unknown> = {}
  Object.entries(value as Record<string, unknown>).forEach(([key, nestedValue]) => {
    if (['cachedStats', 'enabledElement', 'pointsManager', 'highlighted', 'isSelected', 'invalidated'].includes(key)) return
    if (typeof nestedValue !== 'function') result[key] = canonicalizeGeometryValue(nestedValue)
  })
  return result
}

const serializeAnnotationGeometry = (annotation: any): CanonicalAnnotationGeometry => ({
  data: canonicalizeGeometryValue(annotation.data ?? {}) as Record<string, unknown>,
  metadata: canonicalizeGeometryValue({
    FrameOfReferenceUID: annotation.metadata?.FrameOfReferenceUID,
    viewPlaneNormal: annotation.metadata?.viewPlaneNormal,
    viewUp: annotation.metadata?.viewUp,
  }) as CanonicalAnnotationGeometry['metadata'],
})

const getAnnotationDiagnostics = (annotation: any) => ({
  annotationUID: annotation?.annotationUID,
  metadataKeys: Object.keys(annotation?.metadata ?? {}),
  dataKeys: Object.keys(annotation?.data ?? {}),
  handles: annotation?.data?.handles,
  toolName: annotation?.metadata?.toolName,
  FrameOfReferenceUID: annotation?.metadata?.FrameOfReferenceUID,
  referencedImageId: annotation?.metadata?.referencedImageId,
})

const parseAnnotationGeometry = (geometry: CanonicalAnnotationGeometry | string): CanonicalAnnotationGeometry => {
  if (typeof geometry === 'string') return JSON.parse(geometry) as CanonicalAnnotationGeometry
  return geometry
}

export const ensureCornerstoneReady = () => {
  if (cornerstoneReady) {
    return Promise.resolve({
      core: cornerstoneCoreModule,
      loader: cornerstoneLoaderModule,
      tools: cornerstoneToolsModule,
    })
  }

  if (cornerstoneReadyPromise) return cornerstoneReadyPromise

  let cornerstoneStage = '@cornerstonejs/core import'
  cornerstoneReadyPromise = (async () => {
    console.log('[DicomViewer] BUILD MARKER 2026-08-24-ROTATE-FIX-01')
    console.log('[DicomViewer] 02 importing cornerstone core')
    const coreModule = await import('@cornerstonejs/core')
    console.log('[DicomViewer] 03 cornerstone core imported', {
      hasInit: typeof coreModule.init,
      hasRenderingEngine: typeof coreModule.RenderingEngine,
      hasEnums: !!coreModule.Enums,
      keys: Object.keys(coreModule).slice(0, 20),
    })

    console.log('[DicomViewer] 04 calling core.init')
    cornerstoneStage = '@cornerstonejs/core init()'
    if (typeof coreModule.init === 'function') {
      await coreModule.init()
    }
    console.log('[DicomViewer] 05 core.init completed')

    cornerstoneStage = '@cornerstonejs/tools import'
    console.log('[DicomViewer] 06 importing cornerstone tools')
    cornerstoneToolsModule = await import('@cornerstonejs/tools')
    console.log('[DicomViewer] 07 cornerstone tools imported')
    cornerstoneStage = '@cornerstonejs/dicom-image-loader import'
    console.log('[DicomViewer] 08 importing dicom-image-loader')
    const loaderModule = await import('@cornerstonejs/dicom-image-loader')
    const loaderExport = loaderModule && typeof loaderModule.default !== 'undefined' ? loaderModule.default : loaderModule
    console.log('[DicomViewer] 09 dicom-image-loader imported', {
      hasDefault: !!loaderModule.default,
      keys: Object.keys(loaderModule).slice(0, 20),
      loaderType: typeof loaderExport,
      hasInit: typeof loaderExport?.init,
      hasWadouri: !!loaderExport?.wadouri,
      hasWadors: !!loaderExport?.wadors,
    })

    console.log('[DicomViewer] 10 calling dicom loader init')
    cornerstoneStage = '@cornerstonejs/dicom-image-loader init()'
    if (typeof loaderExport.init === 'function') {
      await loaderExport.init({
        maxWebWorkers: 1,
        useLegacyMetadataProvider: true,
      })
    }
    console.log('[DicomViewer] 11 dicom loader init completed')

    if (!cornerstoneToolsInitialized) {
      cornerstoneStage = '@cornerstonejs/tools init()'
      cornerstoneToolsModule.init()
      cornerstoneToolsInitialized = true
    }

    const toolClasses = [
      cornerstoneToolsModule.WindowLevelTool,
      cornerstoneToolsModule.PanTool,
      cornerstoneToolsModule.ZoomTool,
      cornerstoneToolsModule.StackScrollTool,
      ...optionalToolNames.map((name) => cornerstoneToolsModule[name]).filter(Boolean),
    ]
    sideMarkerToolClasses = createSideMarkerTools(coreModule, cornerstoneToolsModule)

    if (!cornerstoneToolsRegistered) {
      cornerstoneStage = 'Cornerstone tool registration'
      ;[...toolClasses, ...sideMarkerToolClasses].forEach((toolClass) => cornerstoneToolsModule.addTool(toolClass))
      cornerstoneToolsRegistered = true
    }

    console.log('[DicomViewer] cornerstone tools ready', {
      hasWindowLevelTool: typeof cornerstoneToolsModule.WindowLevelTool === 'function',
      hasPanTool: typeof cornerstoneToolsModule.PanTool === 'function',
      hasZoomTool: typeof cornerstoneToolsModule.ZoomTool === 'function',
      hasStackScrollTool: typeof cornerstoneToolsModule.StackScrollTool === 'function',
      optionalTools: optionalToolNames.reduce<Record<string, boolean>>((available, name) => {
        available[name] = typeof cornerstoneToolsModule[name] === 'function'
        return available
      }, {}),
    })

    cornerstoneCoreModule = coreModule
    cornerstoneLoaderModule = loaderExport
    cornerstoneReady = true
    return { core: coreModule, loader: loaderExport, tools: cornerstoneToolsModule }
  })().catch((error) => {
    cornerstoneReadyPromise = null
    console.error(`[DicomViewer] FAILED AT STAGE: ${cornerstoneStage}`, error)
    throw error
  })

  return cornerstoneReadyPromise
}

export const detectDicomFrameCount = async (loader: any, imageId: string): Promise<number> => {
  try {
    const parsed = loader.wadouri.parseImageId(imageId)
    const uri = parsed.url
    let dataSet = loader.wadouri.dataSetCacheManager.get(uri)

    if (!dataSet) {
      dataSet = await loader.wadouri.dataSetCacheManager.load(
        uri,
        loader.wadouri.loadFileRequest,
        imageId,
      )
    }

    const rawNumberOfFrames = dataSet?.intString?.('x00280008')
    const count = Number(rawNumberOfFrames)

    console.log('[DicomViewer][FRAME-DETECT]', {
      imageId,
      uri,
      hasDataSet: !!dataSet,
      hasNumberOfFramesTag: !!dataSet?.elements?.x00280008,
      rawNumberOfFrames,
      count,
    })

    return Number.isInteger(count) && count > 1 ? count : 1
  } catch (error) {
    console.error('[DicomViewer][FRAME-DETECT] failed', error)
    return 1
  }
}

interface DicomViewerProps {
  workspaceMode?: boolean
  workspaceStudies?: Array<{
    requestId: string
    patientId: string
    patientName: string
    accessionNumber: string
    modality: string
    scheduledStartTime: string
    seriesIds: string[]
  }>
  activeStudyId?: string
  onActiveStudyChange?: (requestId: string) => void
  onOpenReport?: (requestId: string) => void
  onBackToExaminations?: () => void
  onInitialImageReady?: (requestId?: string) => void
  onInitialImageError?: (requestId?: string) => void
  workspacePanelOpen?: boolean
  workspacePanelContent?: ReactNode
  workspacePanelActionLabel?: string
  workspaceLoadError?: boolean
  onRetryWorkspaceLoad?: () => void
  instances: ImagingInstanceDetail[]
  annotationLoadManager?: AnnotationLoadManager<ImagingAnnotation>
  annotationRequestId?: string
  resolveAnnotationRequestId?: (instanceId: string) => string | null
  reloadStudyAnnotations?: (requestId: string, signal: AbortSignal) => Promise<ImagingAnnotation[]>
  loadInstanceFile?: (
    instanceId: string,
    signal: AbortSignal,
    priority: 'foreground' | 'background',
  ) => Promise<Blob>
  loadInstanceAnnotations?: (
    instanceId: string,
    frameNumber: number,
    signal: AbortSignal,
  ) => Promise<ImagingAnnotation[]>
  createMarkerAnnotation?: (request: CreateImagingAnnotationRequest) => Promise<ImagingAnnotation>
  updateMarkerAnnotation?: (annotationId: string, request: UpdateImagingAnnotationRequest) => Promise<ImagingAnnotation>
  deleteMarkerAnnotation?: (annotationId: string) => Promise<void>
  createMeasurementAnnotation?: (request: CreateImagingAnnotationRequest) => Promise<ImagingAnnotation>
  updateMeasurementAnnotation?: (annotationId: string, request: UpdateImagingAnnotationRequest) => Promise<ImagingAnnotation>
  deleteMeasurementAnnotation?: (annotationId: string) => Promise<DeletedMeasurement | void>
  deleteAllMeasurementAnnotations?: (requestId: string) => Promise<DeletedMeasurement[] | void>
  readOnly?: boolean
  canViewAnnotations?: boolean
  allowLocalAnnotations?: boolean
  currentIndex?: number
  onCurrentIndexChange?: (nextIndex: number) => void
  study?: ImagingStudyHierarchy | null
  series?: ImagingSeriesDetail[]
  selectedSeriesIndex?: number
  onSeriesChange?: (nextIndex: number) => void
}

const getFileManagerIndexFromImageId = (imageId: string): number | null => {
  const match = imageId.match(/:(\d+)$/)
  if (!match) return null
  const index = Number(match[1])
  return Number.isFinite(index) ? index : null
}

const DicomViewer = ({
  workspaceMode = false,
  workspaceStudies = [],
  activeStudyId,
  onActiveStudyChange,
  onOpenReport,
  onBackToExaminations,
  onInitialImageReady,
  onInitialImageError,
  workspacePanelOpen = false,
  workspacePanelContent,
  workspacePanelActionLabel,
  workspaceLoadError = false,
  onRetryWorkspaceLoad,
  instances,
  annotationLoadManager,
  annotationRequestId,
  resolveAnnotationRequestId,
  reloadStudyAnnotations,
  loadInstanceFile,
  loadInstanceAnnotations,
  createMarkerAnnotation,
  updateMarkerAnnotation,
  deleteMarkerAnnotation,
  createMeasurementAnnotation,
  updateMeasurementAnnotation,
  deleteMeasurementAnnotation,
  deleteAllMeasurementAnnotations,
  readOnly = false,
  canViewAnnotations = false,
  allowLocalAnnotations = false,
  currentIndex = 0,
  onCurrentIndexChange,
  study,
  series = [],
  selectedSeriesIndex = 0,
  onSeriesChange,
}: DicomViewerProps) => {
  const reactId = useId().replace(/:/g, '')
  const renderingEngineId = `dicom-viewer-${reactId}`
  const toolGroupId = `${renderingEngineId}-tools`
  console.log('[DicomViewer] BUILD MARKER 2026-08-24-ROTATE-FIX-01')
  const { t, i18n } = useTranslation()
  const onInitialImageReadyRef = useRef(onInitialImageReady)
  const onInitialImageErrorRef = useRef(onInitialImageError)
  onInitialImageReadyRef.current = onInitialImageReady
  onInitialImageErrorRef.current = onInitialImageError
  type ViewportState = {
    seriesIndex: number
    instanceIndex: number
    numberOfFrames: number
    currentFrameIndex: number
    isMultiFrame: boolean
    frameImageIds: string[]
    status: 'loading' | 'ready' | 'error' | 'unavailable'
    showLoadingOverlay: boolean
    errorMessage: string
  }
  const emptyState = (seriesIndex: number, instanceIndex = 0): ViewportState => ({
    seriesIndex, instanceIndex, numberOfFrames: 1, currentFrameIndex: 0,
    isMultiFrame: false, frameImageIds: [], status: 'loading',
    showLoadingOverlay: true, errorMessage: '',
  })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const renderingEngineRef = useRef<any>(null)
  const toolGroupRef = useRef<any>(null)
  const imageCacheRef = useRef(
    new Map<string, { imageId: string; fileIndex: number | null }>()
  )
  const imageDownloadQueueRef = useRef<DicomDownloadQueue | null>(null)
  const activeLoadScopeRef = useRef<ViewerLoadScope | null>(null)
  const loadGenerationRef = useRef(0)
  const navigationControllersRef = useRef(new Map<number, AbortController>())
  const pendingViewerTasksRef = useRef(new Set<Promise<unknown>>())
  const viewportStackInstanceIndicesRef = useRef<number[][]>([[], [], [], []])
  const viewportStackOperationsRef = useRef(new Map<string, Promise<void>>())
  const viewportNavigationGenerationRef = useRef<number[]>([0, 0, 0, 0])
  const dicomFrameCountsRef = useRef(new Map<string, number>())
  const thumbnailLoadsRef = useRef(new Set<string>())
  const pendingImageSelectionsRef = useRef(new Map<number, { seriesIndex: number; instanceIndex: number }>())
  const pendingWorkspaceFrameIndexesRef = useRef(new Map<number, number>())
  const workspaceViewportSnapshotsRef = useRef(new Map<string, WorkspaceViewportSnapshot[]>())
  const previousWorkspaceStudyIdRef = useRef<string | null>(null)
  const previousActiveStudyPropRef = useRef(activeStudyId)
  const thumbnailGenerationRef = useRef(0)
  const thumbnailLoadsEnabledRef = useRef(false)
  const currentIndexRef = useRef(currentIndex)
  currentIndexRef.current = currentIndex
  const lastControlledCurrentIndexRef = useRef(currentIndex)
  const internallyNavigatedCurrentIndexRef = useRef<number | null>(null)
  const pendingControlledCurrentIndexRef = useRef<number | null>(null)
  const navigateToInstanceRef = useRef<(targetIndex: number) => Promise<void>>(() => Promise.resolve())
  const annotationRequestIdRef = useRef(annotationRequestId)
  annotationRequestIdRef.current = annotationRequestId
  const resolveAnnotationRequestIdRef = useRef(resolveAnnotationRequestId)
  resolveAnnotationRequestIdRef.current = resolveAnnotationRequestId
  const fullscreenRef = useRef<HTMLDivElement | null>(null)
  const workspaceImageListRef = useRef<HTMLDivElement | null>(null)
  const getFullscreenTarget = useCallback(() => {
    const viewer = fullscreenRef.current
    return workspaceMode
      ? viewer?.closest<HTMLElement>('[data-interpreter-viewer-surface]') ?? viewer
      : viewer
  }, [workspaceMode])
  const workspaceHeaderRef = useRef<HTMLElement | null>(null)
  const viewportElementsRef = useRef<Record<string, HTMLDivElement | null>>({})
  const thumbnailElementsRef = useRef<Record<string, HTMLDivElement | null>>({})
  const viewportGenerationRef = useRef<number[]>([0, 0, 0, 0])
  const structuralResizeFrameRef = useRef<number | null>(null)
  const delayedViewportLoadingRef = useRef<DelayedViewportLoading | null>(null)
  const initialViewportFitTriggeredRef = useRef(false)
  const cineTimerRef = useRef<number | null>(null)
  const cineViewportRef = useRef<number | null>(null)
  type AnnotationHistoryItem = {
    annotation: any
    imagingInstanceId: string
    frameNumber: number
    annotationId?: string
  }
  type AnnotationHistorySnapshot = AnnotationHistoryItem[]
  const annotationHistoryRef = useRef<AnnotationHistorySnapshot[]>([])
  const annotationFutureRef = useRef<AnnotationHistorySnapshot[]>([])
  const historyApplyingRef = useRef(false)
  const annotationEventsCleanupRef = useRef<(() => void) | null>(null)
  const persistedAnnotationUidsRef = useRef(new Set<string>())
  const localAnnotationUidsRef = useRef(new Set<string>())
  const annotationIdsByUidRef = useRef(new Map<string, string>())
  const annotationLocationsByUidRef = useRef(new Map<string, AnnotationLocation>())
  const pendingAnnotationSelectionRef = useRef<{
    annotationUid: string
    instanceId: string
    frameNumber: number
  } | null>(null)
  const deletingAnnotationUidsRef = useRef(new Set<string>())
  const updatingAnnotationUidsRef = useRef(new Set<string>())
  const annotationUpdatePromisesRef = useRef(new Map<string, Promise<void>>())
  const pendingAnnotationUpdatesRef = useRef(new Map<string, any>())
  const annotationUpdateTimersRef = useRef(new Map<string, number>())
  const restoringAnnotationsRef = useRef(false)
  const historyPersistenceQueueRef = useRef(Promise.resolve())
  const lastObservedAnnotationSnapshotRef = useRef<AnnotationHistorySnapshot | null>(null)
  const savingAnnotationUidsRef = useRef(new Set<string>())
  const annotationSavePromisesRef = useRef(new Map<string, Promise<void>>())
  const ownedAnnotationLoadManagerRef = useRef<AnnotationLoadManager<ImagingAnnotation> | null>(null)
  if (!ownedAnnotationLoadManagerRef.current) {
    ownedAnnotationLoadManagerRef.current = new AnnotationLoadManager<ImagingAnnotation>()
  }
  const annotationLoadManagerRef = useRef<AnnotationLoadManager<ImagingAnnotation> | null>(
    annotationLoadManager ?? ownedAnnotationLoadManagerRef.current,
  )
  if (annotationLoadManager) annotationLoadManagerRef.current = annotationLoadManager
  const hasSharedAnnotationLoadManagerRef = useRef(!!annotationLoadManager)
  hasSharedAnnotationLoadManagerRef.current = !!annotationLoadManager
  const annotationViewportScopesRef = useRef(new Map<number, string>())
  const annotationAppliedScopesRef = useRef(new Map<number, string>())
  const annotationPendingScopesRef = useRef(new Map<number, { scopeKey: string }>())
  const annotationPlaybackClearedRef = useRef(new Set<number>())
  const previousStudyIdRef = useRef(study?.id)
  const currentStudyIdRef = useRef(study?.id)
  currentStudyIdRef.current = study?.id
  const disposedRef = useRef(false)
  const viewportStatesRef = useRef<ViewportState[]>([])
  const activeViewportIndexRef = useRef(0)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isAnnotationsExpanded, setIsAnnotationsExpanded] = useState(true)
  const [activeViewerTab, setActiveViewerTab] = useState<'display' | 'imageTools' | 'measurement' | null>(null)
  const [openWorkspaceMenu, setOpenWorkspaceMenu] = useState<'file' | 'view' | 'dicomTools' | 'help' | 'layout' | 'more' | null>(null)
  const [selectedWorkspaceStudyId, setSelectedWorkspaceStudyId] = useState(activeStudyId)
  const [workspaceRetryKey, setWorkspaceRetryKey] = useState(0)
  const [activeTool, setActiveTool] = useState('WindowLevel')
  const [activeSideMarker, setActiveSideMarker] = useState<'L' | 'R' | 'AP' | 'PA' | 'LAT' | null>(null)
  const [cineFps, setCineFps] = useState(15)
  const [cinePlaying, setCinePlaying] = useState(false)
  const cinePlayingRef = useRef(cinePlaying)
  cinePlayingRef.current = cinePlaying
  const [layout, setLayout] = useState<'1x1' | '1x2' | '2x1' | '2x2'>('1x1')
  const [activeViewportIndex, setActiveViewportIndex] = useState(0)
  const diagnosticAreaRef = useRef<HTMLDivElement | null>(null)
  const [annotationPanelTab, setAnnotationPanelTab] = useState<'all' | 'measurements' | 'markers' | 'text'>('all')
  const [annotationPanelQuery, setAnnotationPanelQuery] = useState('')
  const [, setAnnotationPanelRevision] = useState(0)
  const [deletingAnnotationUids, setDeletingAnnotationUids] = useState<Set<string>>(() => new Set())
  const [deletingAllMeasurements, setDeletingAllMeasurements] = useState(false)
  const [deleteAllConfirmationRequestId, setDeleteAllConfirmationRequestId] = useState<string | null>(null)
  const deletingAllMeasurementsRef = useRef(false)
  const [thumbnailStates, setThumbnailStates] = useState<Record<string, 'loading' | 'ready' | 'error' | 'unavailable'>>({})
  const [thumbnailFrameCounts, setThumbnailFrameCounts] = useState<Record<string, number>>({})
  const [workspaceThumbnailsEnabled, setWorkspaceThumbnailsEnabled] = useState(false)
  const [viewportAssignments, setViewportAssignments] = useState<number[]>([selectedSeriesIndex, selectedSeriesIndex, selectedSeriesIndex, selectedSeriesIndex])
  const [viewportStates, setViewportStates] = useState<ViewportState[]>([
    emptyState(selectedSeriesIndex, currentIndex), emptyState(selectedSeriesIndex), emptyState(selectedSeriesIndex), emptyState(selectedSeriesIndex),
  ])
  const [showMetadata, setShowMetadata] = useState(true)
  const navigate = useNavigate()
  const viewportCount = layout === '1x1' ? 1 : layout === '2x2' ? 4 : 2
  const activeState = viewportStates[activeViewportIndex] ?? emptyState(selectedSeriesIndex)
  const instance = instances[currentIndex] ?? instances[0] ?? null
  const instanceIdsKey = instances.map(({ id }) => id).join('|')
  const controlledIndexContext = {
    studyId: study?.id,
    instanceIdsKey,
    selectedSeriesIndex,
    firstViewportSeriesIndex: viewportAssignments[0],
  }
  const controlledIndexContextRef = useRef(controlledIndexContext)
  const numberOfFrames = activeState.numberOfFrames
  const currentFrameIndex = activeState.currentFrameIndex
  const isMultiFrame = activeState.isMultiFrame
  const instanceIndex = activeState.instanceIndex + 1
  const activeInstances = (series[activeState.seriesIndex]?.instances ?? instances).filter((item) => item.storageStatus === 'LocalAndS3')
  const totalInstances = activeInstances.length || 1
  const viewportContentKey = Array.from({ length: viewportCount }, (_, index) => {
    const assignedSeries = series[viewportAssignments[index] ?? selectedSeriesIndex]
    const targetInstances = index === 0 && !assignedSeries
      ? instances
      : assignedSeries?.instances ?? []
    return `${assignedSeries?.id ?? 'fallback'}:${targetInstances.map((target) => target.id).join(',')}`
  }).join('|')

  viewportStatesRef.current = viewportStates
  activeViewportIndexRef.current = activeViewportIndex

  const updateState = (index: number, update: Partial<ViewportState>) => {
    if (disposedRef.current) return
    viewportStatesRef.current = viewportStatesRef.current.map((state, stateIndex) =>
      stateIndex === index ? { ...state, ...update } : state,
    )
    setViewportStates((current) => current.map((state, stateIndex) => stateIndex === index ? { ...state, ...update } : state))
  }
  if (!delayedViewportLoadingRef.current) {
    delayedViewportLoadingRef.current = new DelayedViewportLoading((index, visible) => {
      updateState(index, { showLoadingOverlay: visible })
    })
  }
  const trackViewerTask = (task: Promise<unknown>) => {
    pendingViewerTasksRef.current.add(task)
    void task.then(
      () => pendingViewerTasksRef.current.delete(task),
      () => pendingViewerTasksRef.current.delete(task),
    )
    return task
  }
  const abortActiveLoadScope = () => {
    activeLoadScopeRef.current?.controller.abort()
    navigationControllersRef.current.forEach((controller) => controller.abort())
    delayedViewportLoadingRef.current?.cancelAll()
  }
  const registerViewportElement = useCallback((id: string, element: HTMLDivElement | null) => {
    if (viewportElementsRef.current[id] === element) return
    viewportElementsRef.current[id] = element
  }, [])
  const registerThumbnailElement = useCallback((id: string, element: HTMLDivElement | null) => {
    if (thumbnailElementsRef.current[id] === element) return
    thumbnailElementsRef.current[id] = element
  }, [])
  const viewportRefCallbacks = useMemo(
    () => Array.from({ length: 4 }, (_, index) => (element: HTMLDivElement | null) => {
      const id = viewportId(index)
      registerViewportElement(id, element)
      if (index === 0) {
        containerRef.current = element
      }
    }),
    [registerViewportElement]
  )
  const stopCine = () => {
    if (cineTimerRef.current !== null) window.clearInterval(cineTimerRef.current)
    cineTimerRef.current = null
    cineViewportRef.current = null
    if (!disposedRef.current) setCinePlaying(false)
  }
  const viewportId = (index: number) => index === 0 ? 'dicom-viewport' : `dicom-viewport-${index}`

  const createChildLoadScope = (
    parent: ViewerLoadScope,
    isCurrent: () => boolean = () => true,
  ): ViewerLoadScope & { cleanup: () => void } => {
    const controller = new AbortController()
    const abortFromParent = () => controller.abort()
    if (parent.signal.aborted) controller.abort()
    else parent.signal.addEventListener('abort', abortFromParent, { once: true })

    return {
      controller,
      signal: controller.signal,
      isCurrent: () =>
        !disposedRef.current &&
        !controller.signal.aborted &&
        parent.isCurrent() &&
        isCurrent(),
      cleanup: () => parent.signal.removeEventListener('abort', abortFromParent),
    }
  }

  const loadImageId = (
    loader: any,
    target: ImagingInstanceDetail,
    priority: 'foreground' | 'background',
    context: DicomDownloadContext,
  ): Promise<string> => {
    if (disposedRef.current || context.signal.aborted || !context.isCurrent()) {
      return Promise.reject(new DicomDownloadCancelledError())
    }
    const cached = imageCacheRef.current.get(target.id)
    if (cached) return Promise.resolve(cached.imageId)

    const queue = imageDownloadQueueRef.current
    if (!queue) return Promise.reject(new DicomDownloadCancelledError())

    return queue.load(target.id, priority, context, {
      download: (signal) => loadInstanceFile
        ? loadInstanceFile(target.id, signal, priority)
        : imagingService.getInstanceFileBlob(target.id, signal, study?.viewerSessionToken),
      prepare: async (blob, signal, isCurrent) => {
        if (signal.aborted || !isCurrent()) throw new DicomDownloadCancelledError()
        console.log('[DicomViewer][BLOB CHECK]', {
          instanceId: target.id,
          size: blob.size,
          type: blob.type,
        })

        const bytes = new Uint8Array(await blob.slice(0, 132).arrayBuffer())
        if (signal.aborted || !isCurrent()) throw new DicomDownloadCancelledError()

        console.log('[DicomViewer][BLOB CHECK]', {
          first16: Array.from(bytes.slice(0, 16)),
          dicm:
            bytes.length >= 132
              ? String.fromCharCode(...bytes.slice(128, 132))
              : 'TOO_SHORT',
        })
      },
      register: (blob, isCurrent) => {
        if (disposedRef.current || !isCurrent()) {
          throw new DicomDownloadCancelledError()
        }
        const imageId = loader.wadouri.fileManager.add(blob)
        imageCacheRef.current.set(target.id, {
          imageId,
          fileIndex: getFileManagerIndexFromImageId(imageId),
        })
        return imageId
      },
    })
  }

  const loadImageIds = async (
    loader: any,
    targetInstances: ImagingInstanceDetail[],
    throughIndex: number,
    priority: 'foreground' | 'background',
    context: DicomDownloadContext,
  ): Promise<string[]> => {
    const lastIndex = Math.min(throughIndex, targetInstances.length - 1)
    const imageIds = new Array<string | undefined>(lastIndex + 1)
    let nextIndex = 0
    const worker = async () => {
      while (context.isCurrent() && !context.signal.aborted && !disposedRef.current) {
        const index = nextIndex
        nextIndex += 1
        if (index > lastIndex) return
        imageIds[index] = await loadImageId(loader, targetInstances[index], priority, context)
        if (!context.isCurrent() || context.signal.aborted || disposedRef.current) {
          throw new DicomDownloadCancelledError()
        }
      }
    }
    const workerCount = Math.min(foregroundDicomDownloadWorkers, lastIndex + 1)
    await Promise.all(Array.from({ length: workerCount }, () => worker()))
    if (!context.isCurrent() || context.signal.aborted || disposedRef.current) {
      throw new DicomDownloadCancelledError()
    }
    return imageIds.map((imageId) => {
      if (imageId === undefined) throw new DicomDownloadCancelledError()
      return imageId
    })
  }

  const prefetchRemainingInstances = async (
    loader: any,
    targetInstances: ImagingInstanceDetail[],
    selectedIndex: number,
    context: DicomDownloadContext,
  ) => {
    const remainingIndices = targetInstances
      .map((_, index) => index)
      .filter((index) => index !== selectedIndex)
    let nextPosition = 0
    const worker = async () => {
      while (context.isCurrent() && !context.signal.aborted && !disposedRef.current) {
        const position = nextPosition
        nextPosition += 1
        if (position >= remainingIndices.length) return
        const index = remainingIndices[position]
        try {
          await loadImageId(loader, targetInstances[index], 'background', context)
        } catch (error) {
          if (context.isCurrent() && !isDicomDownloadCancellation(error)) {
            console.warn('[DicomViewer] background instance prefetch failed', {
              instanceId: targetInstances[index].id,
              error,
            })
          }
        }
      }
    }
    const workerCount = Math.min(backgroundDicomDownloadWorkers, remainingIndices.length)
    await Promise.all(Array.from({ length: workerCount }, () => worker()))
  }

  const getFrameCount = async (
    loader: any,
    instanceId: string,
    imageId: string,
    context: DicomDownloadContext,
  ) => {
    if (disposedRef.current || context.signal.aborted || !context.isCurrent()) {
      throw new DicomDownloadCancelledError()
    }
    const cached = dicomFrameCountsRef.current.get(instanceId)
    if (cached !== undefined) return cached
    const count = await detectDicomFrameCount(loader, imageId)
    if (disposedRef.current || context.signal.aborted || !context.isCurrent()) {
      throw new DicomDownloadCancelledError()
    }
    dicomFrameCountsRef.current.set(instanceId, count)
    return count
  }

  const setViewportStack = async (
    id: string,
    viewport: any,
    imageIds: string[],
    initialIndex: number,
    isCancelled: () => boolean,
  ): Promise<boolean> => {
    if (disposedRef.current || isCancelled()) return false
    const previousOperation = viewportStackOperationsRef.current.get(id) ?? Promise.resolve()
    const operation = previousOperation.catch(() => undefined).then(async () => {
      if (disposedRef.current || isCancelled()) return false
      await viewport.setStack(imageIds, initialIndex)
      return !disposedRef.current && !isCancelled()
    })
    viewportStackOperationsRef.current.set(id, operation.then(() => undefined, () => undefined))
    return operation
  }

  const loadThumbnail = async (
    target: ImagingInstanceDetail,
    thumbnailKey: string,
    parentScope = activeLoadScopeRef.current,
  ) => {
    if (!parentScope?.isCurrent() || !thumbnailLoadsEnabledRef.current || disposedRef.current) return
    const generation = thumbnailGenerationRef.current
    const element = thumbnailElementsRef.current[`thumbnail-${thumbnailKey}`]
    const id = `thumbnail-${thumbnailKey}`
    if (!target || !element || !renderingEngineRef.current) return
    if (thumbnailLoadsRef.current.has(thumbnailKey)) return
    if (renderingEngineRef.current.getViewport(id)) {
      setThumbnailStates((current) => ({ ...current, [thumbnailKey]: 'ready' }))
      return
    }

    const context = createChildLoadScope(
      parentScope,
      () => generation === thumbnailGenerationRef.current,
    )
    const isCancelled = () =>
      !context.isCurrent() || context.signal.aborted || disposedRef.current
    thumbnailLoadsRef.current.add(thumbnailKey)
    setThumbnailStates((current) => ({ ...current, [thumbnailKey]: 'loading' }))
    try {
      const { core, loader } = await ensureCornerstoneReady()
      if (isCancelled()) return
      const imageId = await loadImageId(loader, target, 'background', context)
      if (isCancelled() || !element.isConnected) return
      const frameCount = await getFrameCount(loader, target.id, imageId, context)
      if (isCancelled()) return
      const engine = renderingEngineRef.current
      if (!engine) return
      if (!engine.getViewport(id)) {
        engine.enableElement({
          element,
          viewportId: id,
          type: core.Enums.ViewportType.STACK,
        })
      }
      const viewport = engine.getViewport(id)
      const stackSet = await setViewportStack(id, viewport, [imageId], 0, isCancelled)
      if (!stackSet || isCancelled()) return
      viewport.resetCamera({ resetPan: true, resetZoom: true, resetToCenter: true })
      viewport.render?.()
      setThumbnailFrameCounts((current) => ({ ...current, [thumbnailKey]: frameCount }))
      setThumbnailStates((current) => ({ ...current, [thumbnailKey]: 'ready' }))
    } catch (error) {
      if (!isCancelled() && !isDicomDownloadCancellation(error)) {
        console.warn('[DicomViewer] image thumbnail failed', { instanceId: target.id, error })
        setThumbnailStates((current) => ({ ...current, [thumbnailKey]: 'error' }))
      }
    } finally {
      context.controller.abort()
      context.cleanup()
      thumbnailLoadsRef.current.delete(thumbnailKey)
    }
  }

  const loadSeriesThumbnail = async (
    targetSeries: ImagingSeriesDetail,
    parentScope = activeLoadScopeRef.current,
  ) => {
    const target = targetSeries.instances.find((item) => item.storageStatus === 'LocalAndS3')
    if (target) await loadThumbnail(target, targetSeries.id, parentScope)
  }

  const loadWorkspaceImageThumbnail = async (
    target: ImagingInstanceDetail,
    parentScope = activeLoadScopeRef.current,
  ) => loadThumbnail(target, `workspace-${target.id}`, parentScope)

  const removeCachedFileManagerEntries = () => {
    imageCacheRef.current.forEach(({ fileIndex }) => { if (fileIndex !== null) cornerstoneLoaderModule?.wadouri.fileManager.remove(fileIndex) })
    imageCacheRef.current.clear()
  }
  const ensureEngine = async () => {
    const { core, tools } = await ensureCornerstoneReady()
    if (disposedRef.current) throw new DicomDownloadCancelledError()
    console.log('[DicomViewer] B cornerstone initialized')
    if (!renderingEngineRef.current) {
      renderingEngineRef.current = new core.RenderingEngine(renderingEngineId)
      console.log('[DicomViewer] D rendering engine ready')
      const toolGroup = tools.ToolGroupManager.createToolGroup(toolGroupId)
      if (!toolGroup) throw new Error('Unable to create DICOM viewer ToolGroup')
      const toolClasses = [tools.WindowLevelTool, tools.PanTool, tools.ZoomTool, tools.StackScrollTool, ...optionalToolNames.map((name) => tools[name]).filter(Boolean), ...sideMarkerToolClasses]
      toolClasses.forEach((toolClass: any) => toolGroup.addTool(toolClass.toolName))
      console.log(
        '[DicomViewer][Markers] ToolGroup registration complete',
        {
          markerTools: ['LMarker', 'RMarker', 'APMarker', 'PAMarker', 'LATMarker'],
        }
      )
      toolGroup.setToolActive(tools.WindowLevelTool.toolName, { bindings: [{ mouseButton: tools.Enums.MouseBindings.Primary }] })
      toolGroup.setToolActive(tools.PanTool.toolName, { bindings: [{ mouseButton: tools.Enums.MouseBindings.Auxiliary }] })
      toolGroup.setToolPassive(tools.StackScrollTool.toolName, { removeAllBindings: true })
      const annotationToolNames = optionalToolNames
        .map((name) => tools[name])
        .filter(Boolean)
        .map((toolClass: any) => toolClass.toolName)
      annotationToolNames.push(...sideMarkerToolNames)
      annotationToolNames.forEach((toolName: string) => toolGroup.setToolPassive(toolName, { removeAllBindings: true }))
      console.log('[DicomViewer][Tools] ANNOTATION MODES', Object.fromEntries(
        annotationToolNames.map((toolName: string) => [toolName, toolGroup.getToolOptions(toolName)?.mode])
      ))
      toolGroupRef.current = toolGroup
      console.log('[DicomViewer] F primary ToolGroup registered')
      const annotationEvents = [tools.Enums.Events.ANNOTATION_COMPLETED, tools.Enums.Events.ANNOTATION_MODIFIED]
      const recordAnnotationChange = (event: Event) => {
        if (historyApplyingRef.current || !cornerstoneToolsModule.annotation?.state) return
        const detail = (event as CustomEvent<{ annotation?: any; changeType?: string }>).detail
        if (event.type === tools.Enums.Events.ANNOTATION_MODIFIED && detail?.changeType && detail.changeType !== 'HandlesUpdated') return
        const current = createAnnotationHistorySnapshot()
        const isCompletion = event.type === tools.Enums.Events.ANNOTATION_COMPLETED
        const previous = isCompletion && detail?.annotation?.annotationUID
          ? createAnnotationHistorySnapshot(detail.annotation.annotationUID)
          : lastObservedAnnotationSnapshotRef.current ?? current
        annotationHistoryRef.current.push(previous)
        annotationFutureRef.current = []
      }
      annotationEvents.forEach((eventName: string) => core.eventTarget?.addEventListener(eventName, recordAnnotationChange))
      const refreshAnnotationPanel = () => setAnnotationPanelRevision((revision) => revision + 1)
      core.eventTarget?.addEventListener(tools.Enums.Events.ANNOTATION_COMPLETED, refreshAnnotationPanel)
      core.eventTarget?.addEventListener(tools.Enums.Events.ANNOTATION_MODIFIED, refreshAnnotationPanel)
      core.eventTarget?.addEventListener(tools.Enums.Events.ANNOTATION_REMOVED, refreshAnnotationPanel)
      core.eventTarget?.addEventListener(tools.Enums.Events.ANNOTATION_SELECTION_CHANGE, refreshAnnotationPanel)
      core.eventTarget?.addEventListener(tools.Enums.Events.ANNOTATION_COMPLETED, handleAnnotationCompleted)
      core.eventTarget?.addEventListener(tools.Enums.Events.ANNOTATION_MODIFIED, handleAnnotationModified)
      annotationEventsCleanupRef.current = () => {
        annotationEvents.forEach((eventName: string) => core.eventTarget?.removeEventListener(eventName, recordAnnotationChange))
        core.eventTarget?.removeEventListener(tools.Enums.Events.ANNOTATION_COMPLETED, refreshAnnotationPanel)
        core.eventTarget?.removeEventListener(tools.Enums.Events.ANNOTATION_MODIFIED, refreshAnnotationPanel)
        core.eventTarget?.removeEventListener(tools.Enums.Events.ANNOTATION_REMOVED, refreshAnnotationPanel)
        core.eventTarget?.removeEventListener(tools.Enums.Events.ANNOTATION_SELECTION_CHANGE, refreshAnnotationPanel)
        core.eventTarget?.removeEventListener(tools.Enums.Events.ANNOTATION_COMPLETED, handleAnnotationCompleted)
        core.eventTarget?.removeEventListener(tools.Enums.Events.ANNOTATION_MODIFIED, handleAnnotationModified)
      }
    }
    return { core, tools }
  }
  const enableVisibleViewports = async () => {
    const { core } = await ensureEngine()
    if (disposedRef.current) throw new DicomDownloadCancelledError()
    const engine = renderingEngineRef.current
    console.log('[DicomViewer] C primary DOM element available', {
      exists: !!containerRef.current,
      connected: !!containerRef.current?.isConnected,
    })
    for (let index = 0; index < 4; index += 1) {
      const id = viewportId(index)
      if (index < viewportCount) {
        const element = viewportElementsRef.current[id]
        if (element && !engine.getViewport(id)) {
          engine.enableElement({ element, viewportId: id, type: core.Enums.ViewportType.STACK })
          toolGroupRef.current.addViewport(id, engine.id)
          if (index === 0) console.log('[DicomViewer] E primary viewport enabled')
        }
      } else if (engine.getViewport(id)) {
        toolGroupRef.current.removeViewports(engine.id, id)
        engine.disableElement(id)
      }
    }
    engine.render()
  }

  useEffect(() => {
    disposedRef.current = false
    const downloadQueue = new DicomDownloadQueue(
      maxConcurrentDicomDownloads,
      () => disposedRef.current,
    )
    imageDownloadQueueRef.current = downloadQueue
    return () => {
      disposedRef.current = true
      stopCine()
      delayedViewportLoadingRef.current?.cancelAll()
      activeLoadScopeRef.current?.controller.abort()
      activeLoadScopeRef.current = null
      navigationControllersRef.current.forEach((controller) => controller.abort())
      navigationControllersRef.current.clear()
      if (hasSharedAnnotationLoadManagerRef.current) {
        annotationLoadManagerRef.current?.cancelAllViewports()
      } else {
        annotationLoadManagerRef.current?.clear()
      }
      annotationViewportScopesRef.current.clear()
      annotationAppliedScopesRef.current.clear()
      annotationPendingScopesRef.current.clear()
      annotationPlaybackClearedRef.current.clear()
      for (let index = 0; index < 4; index += 1) {
        viewportGenerationRef.current[index] += 1
        viewportNavigationGenerationRef.current[index] += 1
      }
      annotationEventsCleanupRef.current?.()
      annotationEventsCleanupRef.current = null
      annotationUpdateTimersRef.current.forEach((timer) => window.clearTimeout(timer))
      annotationUpdateTimersRef.current.clear()
      pendingAnnotationUpdatesRef.current.clear()
      annotationSavePromisesRef.current.clear()
      annotationUpdatePromisesRef.current.clear()
      annotationIdsByUidRef.current.clear()
      annotationLocationsByUidRef.current.clear()
      pendingAnnotationSelectionRef.current = null
      const engine = renderingEngineRef.current
      const toolGroup = toolGroupRef.current
      const pendingStackOperations = [...viewportStackOperationsRef.current.values()]
      const pendingViewerTasks = [...pendingViewerTasksRef.current]
      const pendingDownloads = downloadQueue.cancelAll()
      if (imageDownloadQueueRef.current === downloadQueue) imageDownloadQueueRef.current = null
      renderingEngineRef.current = null
      toolGroupRef.current = null
      void (async () => {
        await Promise.allSettled([
          ...pendingStackOperations,
          ...pendingViewerTasks,
          pendingDownloads,
        ])
        for (let index = 0; index < 4; index += 1) {
          try { engine?.disableElement(viewportId(index)) } catch { /* already disabled */ }
        }
        if (toolGroup) cornerstoneToolsModule?.ToolGroupManager.destroyToolGroup(toolGroup.id)
        removeCachedFileManagerEntries()
        engine?.destroy()
      })()
    }
  }, [])

  const fitVisibleViewportsAfterStructuralChange = useCallback(() => {
    if (disposedRef.current || !renderingEngineRef.current) return

    const engine = renderingEngineRef.current
    engine.resize(true, true)

    for (let index = 0; index < viewportCount; index += 1) {
      const viewport = engine.getViewport(viewportId(index))
      if (!viewport) continue
      viewport.resetCamera({ resetPan: true, resetZoom: true, resetToCenter: true })
      viewport.render?.()
    }

    engine.render()
  }, [viewportCount])

  const scheduleStructuralViewportFit = useCallback(() => {
    if (disposedRef.current || !renderingEngineRef.current) return

    if (structuralResizeFrameRef.current !== null) {
      window.cancelAnimationFrame(structuralResizeFrameRef.current)
    }

    structuralResizeFrameRef.current = window.requestAnimationFrame(() => {
      structuralResizeFrameRef.current = null
      fitVisibleViewportsAfterStructuralChange()
    })
  }, [fitVisibleViewportsAfterStructuralChange])

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === getFullscreenTarget())
      scheduleStructuralViewportFit()
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange)
    handleFullscreenChange()

    const observer = diagnosticAreaRef.current && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          if (disposedRef.current || !renderingEngineRef.current) return
          renderingEngineRef.current.resize(true, true)
          renderingEngineRef.current.render()
        })
      : null

    if (diagnosticAreaRef.current) observer?.observe(diagnosticAreaRef.current)

    return () => {
      if (structuralResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(structuralResizeFrameRef.current)
        structuralResizeFrameRef.current = null
      }
      observer?.disconnect()
      document.removeEventListener('fullscreenchange', handleFullscreenChange)
    }
  }, [getFullscreenTarget, scheduleStructuralViewportFit])

  useEffect(() => {
    scheduleStructuralViewportFit()
  }, [layout, viewportCount, isAnnotationsExpanded, isFullscreen, scheduleStructuralViewportFit])

  useEffect(() => { setViewportAssignments((current) => [selectedSeriesIndex, current[1] ?? selectedSeriesIndex, current[2] ?? selectedSeriesIndex, current[3] ?? selectedSeriesIndex]) }, [selectedSeriesIndex])

  useEffect(() => {
    stopCine()
    void enableVisibleViewports().catch((error) => {
      if (!disposedRef.current && !isDicomDownloadCancellation(error)) {
        console.warn('[DicomViewer] viewport layout failed', error)
      }
    })
  }, [layout, viewportCount])

  useEffect(() => {
    let cancelled = false
    const generationId = ++loadGenerationRef.current
    const controller = new AbortController()
    const scope: ViewerLoadScope = {
      controller,
      signal: controller.signal,
      isCurrent: () =>
        !cancelled &&
        !disposedRef.current &&
        !controller.signal.aborted &&
        loadGenerationRef.current === generationId,
    }
    activeLoadScopeRef.current = scope
    const effectGenerations = new Map<number, number>()
    const loadViewports = async () => {
      initialViewportFitTriggeredRef.current = false
      thumbnailGenerationRef.current += 1
      thumbnailLoadsEnabledRef.current = false
      if (workspaceMode) setWorkspaceThumbnailsEnabled(false)
      let loadingIndex = activeViewportIndex
      let isLoadingCancelled = () => !scope.isCurrent()
      let cleanupInitialRender = () => {}
      try {
        console.log('[DicomViewer] A init effect entered')
        const { core, loader } = await ensureCornerstoneReady()
        if (!scope.isCurrent()) return
        await enableVisibleViewports()
        if (!scope.isCurrent()) return
        if (workspaceMode) thumbnailLoadsEnabledRef.current = true
        console.log('[DicomViewer] G starting primary DICOM load')
        const prefetchJobs: Array<() => Promise<void>> = []
        let primaryThumbnailSeries: ImagingSeriesDetail | undefined
        for (let index = 0; index < viewportCount; index += 1) {
          if (!scope.isCurrent()) break
          loadingIndex = index
          const generation = ++viewportGenerationRef.current[index]
          effectGenerations.set(index, generation)
          const isCancelled = () =>
            !scope.isCurrent() ||
            generation !== viewportGenerationRef.current[index]
          const context: DicomDownloadContext = {
            signal: scope.signal,
            isCurrent: () => !isCancelled(),
          }
          isLoadingCancelled = isCancelled
          const assignedSeries = series[viewportAssignments[index] ?? selectedSeriesIndex]
          const targetInstances = index === 0 && !assignedSeries
            ? instances
            : assignedSeries?.instances.filter((item) => item.storageStatus === 'LocalAndS3') ?? []
          const pendingSelection = pendingImageSelectionsRef.current.get(index)
          const targetIndex = pendingSelection?.seriesIndex === (viewportAssignments[index] ?? selectedSeriesIndex)
            ? pendingSelection.instanceIndex
            : index === 0 && !assignedSeries ? currentIndexRef.current : viewportStates[index]?.instanceIndex ?? 0
          if (!targetInstances.length || targetInstances.some((item) => item.storageStatus !== 'LocalAndS3')) {
            updateState(index, { status: 'unavailable', showLoadingOverlay: false, errorMessage: '' })
            continue
          }
          const selectedIndex = Math.min(targetIndex, targetInstances.length - 1)
          viewportStackInstanceIndicesRef.current[index] = []
          updateState(index, { seriesIndex: viewportAssignments[index] ?? selectedSeriesIndex, status: 'loading', showLoadingOverlay: true, errorMessage: '', instanceIndex: selectedIndex, currentFrameIndex: 0, numberOfFrames: 1, isMultiFrame: false, frameImageIds: [] })
          const selectedInstance = targetInstances[selectedIndex]
          const selectedImageId = await loadImageId(loader, selectedInstance, 'foreground', context)
          if (index === 0) console.log('[DicomViewer] H primary DICOM blob received')
          if (isCancelled()) return
          if (index === 0) console.log('[DicomViewer] I primary imageId created')
          const frameCount = await getFrameCount(loader, selectedInstance.id, selectedImageId, context)
          if (isCancelled()) return
        console.log('[DicomViewer][MULTIFRAME]', {
        selectedImageId,
        selectedInstanceId: selectedInstance.id,
        detectedFrameCount: frameCount,
        targetIndex: selectedIndex,
        totalInstances: targetInstances.length,
      })
          const frameImageIds = frameCount > 1 ? Array.from({ length: frameCount }, (_, frame) => `${selectedImageId}&frame=${frame + 1}`) : []
          const displayIds = frameImageIds.length ? frameImageIds : [selectedImageId]
          const pendingAnnotation = pendingAnnotationSelectionRef.current
          const pendingWorkspaceFrameIndex = pendingWorkspaceFrameIndexesRef.current.get(index) ?? 0
          const initialFrameIndex = pendingAnnotation?.instanceId === selectedInstance.id && frameImageIds.length
            ? Math.min(Math.max(pendingAnnotation.frameNumber - 1, 0), frameImageIds.length - 1)
            : Math.min(Math.max(pendingWorkspaceFrameIndex, 0), Math.max(frameImageIds.length - 1, 0))
          const viewport = renderingEngineRef.current?.getViewport(viewportId(index))
          if (!viewport) continue
          const expectedImageId = displayIds[initialFrameIndex]
          let waitForInitialRender: Promise<void> | null = null
          cleanupInitialRender = () => {}
          if (index === 0 && expectedImageId) {
            const element = viewportElementsRef.current[viewportId(index)]
            const renderedEventName = core.Enums?.Events?.IMAGE_RENDERED
            if (element && renderedEventName) {
              let resolveRendered!: () => void
              let isFinished = false
              waitForInitialRender = new Promise<void>((resolve) => {
                resolveRendered = resolve
              })
              const finish = () => {
                if (isFinished) return
                isFinished = true
                element.removeEventListener(renderedEventName, onInitialRender)
                scope.signal.removeEventListener('abort', finish)
                resolveRendered()
              }
              const onInitialRender = (event: Event) => {
                const detail = (event as CustomEvent<{
                  element?: HTMLElement
                  viewportId?: string
                  renderingEngineId?: string
                }>).detail
                if (
                  detail?.element === element
                  && detail.viewportId === viewportId(index)
                  && detail.renderingEngineId === renderingEngineId
                  && viewport.getCornerstoneImage?.()?.imageId === expectedImageId
                ) finish()
              }
              cleanupInitialRender = finish
              element.addEventListener(renderedEventName, onInitialRender)
              scope.signal.addEventListener('abort', finish, { once: true })
            }
          }
          if (index === 0) console.log('[DicomViewer] J setStack starting')
          const stackSet = await setViewportStack(
            viewportId(index),
            viewport,
            displayIds,
            initialFrameIndex,
            isCancelled,
          )
          if (index === 0) console.log('[DicomViewer] K setStack completed')
          if (!stackSet || isCancelled()) {
            cleanupInitialRender()
            cleanupInitialRender = () => {}
            if (isCancelled()) return
            continue
          }
          viewportStackInstanceIndicesRef.current[index] = [selectedIndex]
          viewport.resetCamera({ resetPan: true, resetZoom: true, resetToCenter: true })
          viewport.render?.()
          if (index === 0 && waitForInitialRender) {
            if (viewport.getCornerstoneImage?.()?.imageId === expectedImageId) {
              cleanupInitialRender()
            } else {
              await waitForInitialRender
            }
            cleanupInitialRender()
            cleanupInitialRender = () => {}
            if (isCancelled()) return
          }
          updateState(index, { status: 'ready', showLoadingOverlay: false, numberOfFrames: frameCount, isMultiFrame: frameCount > 1, frameImageIds, currentFrameIndex: initialFrameIndex })
          if (index === 0) onInitialImageReadyRef.current?.(activeStudyId)
          pendingWorkspaceFrameIndexesRef.current.delete(index)
          if (pendingSelection?.seriesIndex === (viewportAssignments[index] ?? selectedSeriesIndex)) {
            pendingImageSelectionsRef.current.delete(index)
          }
          if (index === 0) {
            if (onCurrentIndexChange) {
              internallyNavigatedCurrentIndexRef.current = selectedIndex
              onCurrentIndexChange(selectedIndex)
            }
            thumbnailLoadsEnabledRef.current = true
            if (workspaceMode) setWorkspaceThumbnailsEnabled(true)
            primaryThumbnailSeries = assignedSeries
          }
          if (index === 0 && !initialViewportFitTriggeredRef.current) {
            initialViewportFitTriggeredRef.current = true
            scheduleStructuralViewportFit()
          }
          prefetchJobs.push(() =>
            prefetchRemainingInstances(loader, targetInstances, selectedIndex, context)
          )
        }
        if (!scope.isCurrent()) return
        renderingEngineRef.current?.render()
        console.log('[DicomViewer] L render completed')
        if (primaryThumbnailSeries) {
          void trackViewerTask(loadSeriesThumbnail(primaryThumbnailSeries, scope))
        }
        for (const prefetchJob of prefetchJobs) {
          void trackViewerTask(prefetchJob().catch((error) => {
            if (scope.isCurrent() && !isDicomDownloadCancellation(error)) {
              console.warn('[DicomViewer] background prefetch queue failed', error)
            }
          }))
        }
      } catch (error) {
        cleanupInitialRender()
        if (!reportDicomViewportLoadFailure(
          error,
          () => !isLoadingCancelled(),
          (message, failure) => console.warn(message, failure),
        )) return
        updateState(loadingIndex, { status: 'error', showLoadingOverlay: false, errorMessage: t('imaging.unableToLoadImage') })
        if (loadingIndex === 0) onInitialImageErrorRef.current?.(activeStudyId)
        stopCine()
      }
    }
    void trackViewerTask(loadViewports())
    return () => {
      cancelled = true
      controller.abort()
      delayedViewportLoadingRef.current?.cancelAll()
      if (activeLoadScopeRef.current === scope) activeLoadScopeRef.current = null
      if (loadGenerationRef.current === generationId) loadGenerationRef.current += 1
      thumbnailGenerationRef.current += 1
      effectGenerations.forEach((generation, index) => {
        if (viewportGenerationRef.current[index] === generation) {
          viewportGenerationRef.current[index] += 1
        }
      })
      stopCine()
      console.log('[DicomViewer] CLEANUP viewport load effect')
    }
  }, [viewportContentKey, selectedSeriesIndex, viewportAssignments, study?.id, layout, viewportCount, workspaceRetryKey, t])

  useEffect(() => {
    if (!cinePlaying || cineViewportRef.current === null) return
    const index = cineViewportRef.current
    cineTimerRef.current = window.setInterval(() => {
      setViewportStates((current) => current.map((state, stateIndex) => stateIndex === index ? { ...state, currentFrameIndex: (state.currentFrameIndex + 1) % state.numberOfFrames } : state))
    }, 1000 / cineFps)
    return () => { if (cineTimerRef.current !== null) window.clearInterval(cineTimerRef.current); cineTimerRef.current = null }
  }, [cinePlaying, cineFps])

  useEffect(() => {
    if (disposedRef.current) return
    const scope = activeLoadScopeRef.current
    if (!scope?.isCurrent()) return
    const state = viewportStates[activeViewportIndex]
    const viewport = renderingEngineRef.current?.getViewport(viewportId(activeViewportIndex))
    if (!viewport || state?.status !== 'ready') return
    const stackIndices = viewportStackInstanceIndicesRef.current[activeViewportIndex]
    const stackIndex = stackIndices.indexOf(state.instanceIndex)
    const imageIndex = state.isMultiFrame
      ? state.currentFrameIndex
      : stackIndex >= 0
        ? stackIndex
        : null
    if (imageIndex === null) return
    const operation = Promise.resolve(viewport.setImageIdIndex(imageIndex)).catch((error) => {
      if (scope.isCurrent() && !isDicomDownloadCancellation(error)) {
        console.warn('[DicomViewer] image index change failed', error)
      }
    })
    void trackViewerTask(operation)
  }, [activeViewportIndex, viewportStates])

  useEffect(() => {
    if (previousStudyIdRef.current === study?.id) return
    previousStudyIdRef.current = study?.id
    if (hasSharedAnnotationLoadManagerRef.current) {
      annotationLoadManagerRef.current?.cancelAllViewports()
    } else {
      annotationLoadManagerRef.current?.clear()
    }
    annotationViewportScopesRef.current.clear()
    annotationAppliedScopesRef.current.clear()
    annotationPendingScopesRef.current.clear()
    annotationPlaybackClearedRef.current.clear()
  }, [study?.id])

  useEffect(() => {
    viewportStates.forEach((state, index) => {
      if (state.status !== 'ready') {
        annotationLoadManagerRef.current?.cancelViewport(index)
        annotationViewportScopesRef.current.delete(index)
        annotationAppliedScopesRef.current.delete(index)
        annotationPendingScopesRef.current.delete(index)
        annotationPlaybackClearedRef.current.delete(index)
        return
      }

      const context = getViewportContext(index)
      if (!context?.element) {
        annotationLoadManagerRef.current?.cancelViewport(index)
        annotationViewportScopesRef.current.delete(index)
        annotationAppliedScopesRef.current.delete(index)
        annotationPendingScopesRef.current.delete(index)
        annotationPlaybackClearedRef.current.delete(index)
        return
      }

      const isCineViewport = cinePlaying && cineViewportRef.current === index
      if (isCineViewport) {
        annotationLoadManagerRef.current?.cancelViewport(index)
        annotationPendingScopesRef.current.delete(index)
        if (!annotationPlaybackClearedRef.current.has(index)) {
          clearAnnotationsForViewport(context.element)
          annotationAppliedScopesRef.current.delete(index)
          annotationPlaybackClearedRef.current.add(index)
        }
        return
      }
      annotationPlaybackClearedRef.current.delete(index)

      const requestId = getAnnotationRequestIdForInstance(context.imagingInstanceId)
      const scopeKey = `${requestId ?? ''}:${context.imagingInstanceId}:${context.frameNumber}:${context.imageId}`
      if (annotationViewportScopesRef.current.get(index) !== scopeKey) {
        annotationLoadManagerRef.current?.cancelViewport(index)
        annotationPendingScopesRef.current.delete(index)
        clearAnnotationsForViewport(context.element)
        annotationAppliedScopesRef.current.delete(index)
        annotationViewportScopesRef.current.set(index, scopeKey)
      }

      if (annotationAppliedScopesRef.current.get(index) === scopeKey) return
      if (annotationPendingScopesRef.current.get(index)?.scopeKey === scopeKey) return
      if (!readOnly || canViewAnnotations) {
        void trackViewerTask(loadAnnotationsForViewport(index, context, scopeKey))
      }
    })
  }, [
    viewportStates,
    viewportAssignments,
    series,
    instances,
    selectedSeriesIndex,
    canViewAnnotations,
    loadInstanceAnnotations,
    annotationRequestId,
    cinePlaying,
    study?.id,
  ])

  const activateTool = (toolName: string) => {
    const toolGroup = toolGroupRef.current
    if (!toolGroup) {
      return
    }

    const { MouseBindings } = cornerstoneToolsModule.Enums
    if (toolName === 'Selection') {
      const toolsToDisable = new Set([activeTool, 'WindowLevel', 'Pan'])
      toolsToDisable.forEach((currentTool) => {
        if (currentTool !== 'Selection' && toolGroup.getToolOptions(currentTool)) {
          toolGroup.setToolPassive(currentTool, { removeAllBindings: true })
        }
      })
      setActiveTool('Selection')
      return
    }
    if (activeTool !== 'Selection' && activeTool !== toolName) {
      toolGroup.setToolPassive(activeTool, {
        removeAllBindings: [{ mouseButton: MouseBindings.Primary }],
      })
    }
    toolGroup.setToolActive(toolName, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    })
    setActiveTool(toolName)
  }

  const getAnnotationState = () => cornerstoneToolsModule?.annotation?.state

  const getViewportContext = (index: number) => {
    const state = viewportStatesRef.current[index]
    if (!state || state.status !== 'ready') return null
    const assignedSeries = series[viewportAssignments[index] ?? selectedSeriesIndex]
    const targetInstances = index === 0 && !assignedSeries
      ? instances
      : assignedSeries?.instances.filter((item) => item.storageStatus === 'LocalAndS3') ?? []
    const targetInstance = targetInstances[state.instanceIndex]
    const viewport = renderingEngineRef.current?.getViewport(viewportId(index))
    if (!targetInstance || !viewport) return null
    const frameIndex = state.isMultiFrame ? state.currentFrameIndex : 0
    const baseImageId = imageCacheRef.current.get(targetInstance.id)?.imageId
    if (!baseImageId) return null
    return {
      viewport,
      element: viewportElementsRef.current[viewportId(index)],
      imagingInstanceId: targetInstance.id,
      frameNumber: toDatabaseFrameNumber(frameIndex),
      imageId: state.isMultiFrame ? `${baseImageId}&frame=${frameIndex + 1}` : baseImageId,
      frameOfReferenceUID: viewport.getFrameOfReferenceUID?.(),
      viewPlaneNormal: viewport.getCamera?.().viewPlaneNormal,
      viewUp: viewport.getCamera?.().viewUp,
    }
  }

  const getInstanceIdForImageId = (imageId: string | undefined): string | null => {
    if (!imageId) return null
    for (const [instanceId, cached] of imageCacheRef.current.entries()) {
      if (imageId === cached.imageId || imageId.startsWith(`${cached.imageId}&frame=`)) {
        return instanceId
      }
    }
    return null
  }

  const getAnnotationLocation = (annotation: any): AnnotationLocation | null => {
    if (
      typeof annotation?.__location?.instanceId === 'string'
      && typeof annotation.__location.frameNumber === 'number'
    ) return annotation.__location

    const annotationUid = annotation?.annotationUID
    const knownLocation = annotationUid
      ? annotationLocationsByUidRef.current.get(annotationUid)
      : undefined
    if (knownLocation) return knownLocation

    const imageId = annotation?.metadata?.referencedImageId
    const instanceId = getInstanceIdForImageId(imageId)
    if (!instanceId) return null
    const frame = typeof imageId === 'string' ? /[?&]frame=(\d+)/.exec(imageId) : null
    return {
      instanceId,
      frameNumber: frame ? Number(frame[1]) : 1,
    }
  }

  const findAnnotationViewport = (annotation: any) => {
    const referencedImageId = annotation.metadata?.referencedImageId
    const location = getAnnotationLocation(annotation)
    for (let index = 0; index < viewportCount; index += 1) {
      const context = getViewportContext(index)
      if (!context) continue
      if (location && context.imagingInstanceId === location.instanceId && context.frameNumber === location.frameNumber) return context
      if (!location && (!referencedImageId || context.imageId === referencedImageId)) return context
    }
    return location ? null : getViewportContext(activeViewportIndexRef.current)
  }

  const getAnnotationRequestIdForInstance = (instanceId: string): string | null => {
    return resolveAnnotationRequestIdForInstance(
      instanceId,
      resolveAnnotationRequestIdRef.current,
      annotationRequestIdRef.current,
    )
  }

  const cacheSavedAnnotation = (annotation: ImagingAnnotation) => {
    const requestId = getAnnotationRequestIdForInstance(annotation.imagingInstanceId)
    if (!requestId) return
    annotationLoadManagerRef.current?.upsert(
      requestId,
      annotation.imagingInstanceId,
      annotation.frameNumber,
      annotation.id,
      annotation,
    )
  }

  const removeCachedAnnotation = (
    instanceId: string,
    frameNumber: number,
    annotationId: string,
  ) => {
    const requestId = getAnnotationRequestIdForInstance(instanceId)
    if (!requestId) return
    annotationLoadManagerRef.current?.remove(
      requestId,
      instanceId,
      frameNumber,
      annotationId,
    )
  }

  const removeAnnotationFromViewer = (
    annotationUid: string,
    annotationId: string | undefined,
    location: AnnotationLocation | null,
  ) => {
    if (annotationId && location) {
      removeCachedAnnotation(location.instanceId, location.frameNumber, annotationId)
    }
    const annotationState = getAnnotationState()
    const annotationExists = !!annotationState?.getAnnotation(annotationUid)
    try {
      if (annotationExists) {
        const selectedUids = cornerstoneToolsModule?.annotation?.selection?.getAnnotationsSelected?.() ?? []
        if (selectedUids.includes(annotationUid)) {
          cornerstoneToolsModule?.annotation?.selection?.deselectAnnotation?.(annotationUid)
        }
        annotationState?.removeAnnotation(annotationUid)
      }
    } finally {
      annotationIdsByUidRef.current.delete(annotationUid)
      annotationLocationsByUidRef.current.delete(annotationUid)
      persistedAnnotationUidsRef.current.delete(annotationUid)
      localAnnotationUidsRef.current.delete(annotationUid)
      try {
        renderingEngineRef.current?.render()
      } finally {
        setAnnotationPanelRevision((revision) => revision + 1)
      }
    }
  }

  const persistCompletedAnnotation = async (annotation: any) => {
    const toolName = annotation?.metadata?.toolName
    const isMarker = isSideMarkerToolName(toolName)
    const isMeasurement = isMeasurementToolName(toolName)
    if (
      (readOnly && !(isMarker && createMarkerAnnotation) && !(isMeasurement && createMeasurementAnnotation))
      || disposedRef.current
    ) return
    const annotationUid = annotation?.annotationUID
    if (!annotationUid || !toolName || !persistedToolNames.has(toolName)) return
    if (persistedAnnotationUidsRef.current.has(annotationUid) || savingAnnotationUidsRef.current.has(annotationUid)) return

    savingAnnotationUidsRef.current.add(annotationUid)
    try {
      const context = findAnnotationViewport(annotation)
      if (!context) return
      annotationLocationsByUidRef.current.set(annotationUid, {
        instanceId: context.imagingInstanceId,
        frameNumber: context.frameNumber,
      })
      const request: CreateImagingAnnotationRequest = {
        imagingInstanceId: context.imagingInstanceId,
        frameNumber: context.frameNumber,
        annotationUid,
        toolName,
        geometry: serializeAnnotationGeometry(annotation),
        label: typeof annotation.data?.label === 'string' ? annotation.data.label : null,
      }
      console.log('[DicomViewer][Annotations] LIVE LENGTH', getAnnotationDiagnostics(annotation))
      console.log('[DicomViewer][Annotations] COMPLETE', { annotationUid, toolName, imagingInstanceId: request.imagingInstanceId, frameNumber: request.frameNumber })
      console.log('[DicomViewer][Annotations] SAVE START', { annotationUid, toolName, imagingInstanceId: request.imagingInstanceId, frameNumber: request.frameNumber })
      const createdAnnotation = isMarker && createMarkerAnnotation
        ? await createMarkerAnnotation(request)
        : readOnly && isMeasurement && createMeasurementAnnotation
          ? await createMeasurementAnnotation(request)
        : await imagingService.createImagingAnnotation(request)
      cacheSavedAnnotation(createdAnnotation)
      if (disposedRef.current) return
      annotationIdsByUidRef.current.set(annotationUid, createdAnnotation.id)
      annotationLocationsByUidRef.current.set(annotationUid, {
        instanceId: createdAnnotation.imagingInstanceId,
        frameNumber: createdAnnotation.frameNumber,
      })
      persistedAnnotationUidsRef.current.add(annotationUid)
      localAnnotationUidsRef.current.delete(annotationUid)
      lastObservedAnnotationSnapshotRef.current = createAnnotationHistorySnapshot()
      setAnnotationPanelRevision((revision) => revision + 1)
      console.log('[DicomViewer][Annotations] SAVE SUCCESS', { annotationUid, toolName, imagingInstanceId: request.imagingInstanceId, frameNumber: request.frameNumber })
    } catch (error) {
      console.error('[DicomViewer][Annotations] SAVE FAILED', { annotationUid, toolName, error })
      if (readOnly && isMeasurement) {
        showViewerToast(workspaceMode, 'error', t('interpreter.viewer.measurementSaveFailed'))
        const location = getAnnotationLocation(annotation)
        const requestId = location ? getAnnotationRequestIdForInstance(location.instanceId) : null
        if (requestId) {
          try {
            await refreshStudyAnnotations(requestId)
          } catch (refreshError) {
            console.error('[DicomViewer][Annotations] REFRESH AFTER SAVE FAILED', { annotationUid, requestId, refreshError })
            setAnnotationPanelRevision((revision) => revision + 1)
            showViewerToast(workspaceMode, 'error', t('interpreter.viewer.measurementRefreshFailed'))
          }
        }
      }
    } finally {
      savingAnnotationUidsRef.current.delete(annotationUid)
    }
  }

  const updateAnnotation = async (annotation: any) => {
    const toolName = annotation?.metadata?.toolName
    const isInterpreterMarker = readOnly && isSideMarkerToolName(toolName) && !!updateMarkerAnnotation
    const isInterpreterMeasurement = readOnly && isMeasurementToolName(toolName) && !!updateMeasurementAnnotation
    if ((readOnly && !isInterpreterMarker && !isInterpreterMeasurement) || disposedRef.current) return
    const annotationUid = annotation?.annotationUID
    const annotationId = annotationUid ? annotationIdsByUidRef.current.get(annotationUid) : undefined
    if (!annotationUid || !annotationId || deletingAnnotationUidsRef.current.has(annotationUid)) return
    if (updatingAnnotationUidsRef.current.has(annotationUid)) {
      pendingAnnotationUpdatesRef.current.set(annotationUid, annotation)
      return
    }

    updatingAnnotationUidsRef.current.add(annotationUid)
    let resolveUpdate: () => void = () => undefined
    const updateComplete = new Promise<void>((resolve) => { resolveUpdate = resolve })
    annotationUpdatePromisesRef.current.set(annotationUid, updateComplete)
    try {
      const request: UpdateImagingAnnotationRequest = {
        geometry: serializeAnnotationGeometry(annotation),
        label: typeof annotation.data?.label === 'string' ? annotation.data.label : null,
      }
      console.log('[DicomViewer][Annotations] UPDATE START', { annotationUid, annotationId })
      const updatedAnnotation = isInterpreterMarker && updateMarkerAnnotation
        ? await updateMarkerAnnotation(annotationId, request)
        : isInterpreterMeasurement && updateMeasurementAnnotation
          ? await updateMeasurementAnnotation(annotationId, request)
        : await imagingService.updateImagingAnnotation(annotationId, request)
      cacheSavedAnnotation(updatedAnnotation)
      if (!disposedRef.current) lastObservedAnnotationSnapshotRef.current = createAnnotationHistorySnapshot()
      console.log('[DicomViewer][Annotations] UPDATE SUCCESS', { annotationUid, annotationId })
    } catch (error) {
      console.error('[DicomViewer][Annotations] UPDATE FAILED', { annotationUid, annotationId, error })
      if (!disposedRef.current && isInterpreterMeasurement) {
        showViewerToast(workspaceMode, 'error', t('interpreter.viewer.measurementSaveFailed'))
        const location = getAnnotationLocation(annotation)
        const requestId = location ? getAnnotationRequestIdForInstance(location.instanceId) : null
        if (requestId) {
          try {
            await refreshStudyAnnotations(requestId)
          } catch (refreshError) {
            console.error('[DicomViewer][Annotations] REFRESH AFTER UPDATE FAILED', { annotationUid, requestId, refreshError })
            localAnnotationUidsRef.current.add(annotationUid)
            setAnnotationPanelRevision((revision) => revision + 1)
            showViewerToast(workspaceMode, 'error', t('interpreter.viewer.measurementRefreshFailed'))
          }
        }
      } else if (!disposedRef.current) {
        showViewerToast(workspaceMode, 'error', 'Unable to save the annotation changes.')
      }
    } finally {
      updatingAnnotationUidsRef.current.delete(annotationUid)
      annotationUpdatePromisesRef.current.delete(annotationUid)
      resolveUpdate()
      const pending = pendingAnnotationUpdatesRef.current.get(annotationUid)
      pendingAnnotationUpdatesRef.current.delete(annotationUid)
      if (pending && !deletingAnnotationUidsRef.current.has(annotationUid) && !disposedRef.current) scheduleAnnotationUpdate(pending)
    }
  }

  const scheduleAnnotationUpdate = (annotation: any) => {
    const annotationUid = annotation?.annotationUID
    const isInterpreterMarker = readOnly && isSideMarkerToolName(annotation?.metadata?.toolName) && !!updateMarkerAnnotation
    const isInterpreterMeasurement = readOnly && isMeasurementToolName(annotation?.metadata?.toolName) && !!updateMeasurementAnnotation
    if (disposedRef.current || (readOnly && !isInterpreterMarker && !isInterpreterMeasurement) || !annotationUid || restoringAnnotationsRef.current || !annotationIdsByUidRef.current.has(annotationUid)) return
    pendingAnnotationUpdatesRef.current.set(annotationUid, annotation)
    const existingTimer = annotationUpdateTimersRef.current.get(annotationUid)
    if (existingTimer !== undefined) window.clearTimeout(existingTimer)
    const timer = window.setTimeout(() => {
      if (disposedRef.current) return
      annotationUpdateTimersRef.current.delete(annotationUid)
      const pending = pendingAnnotationUpdatesRef.current.get(annotationUid)
      pendingAnnotationUpdatesRef.current.delete(annotationUid)
      if (pending) void updateAnnotation(pending)
    }, 250)
    annotationUpdateTimersRef.current.set(annotationUid, timer)
  }

  const handleAnnotationModified = (event: Event) => {
    if (restoringAnnotationsRef.current) return
    const detail = (event as CustomEvent<{ annotation?: any; changeType?: string }>).detail
    if (detail?.changeType && detail.changeType !== 'HandlesUpdated') return
    scheduleAnnotationUpdate(detail?.annotation)
  }

  const handleAnnotationCompleted = (event: Event) => {
    const annotation = (event as CustomEvent<{ annotation?: any }>).detail?.annotation
    const annotationUid = annotation?.annotationUID
    const isInterpreterMarker = readOnly && isSideMarkerToolName(annotation?.metadata?.toolName) && !!createMarkerAnnotation
    const isInterpreterMeasurement = readOnly && isMeasurementToolName(annotation?.metadata?.toolName) && !!createMeasurementAnnotation
    if (readOnly && allowLocalAnnotations && annotationUid && !isInterpreterMarker && !isInterpreterMeasurement) {
      localAnnotationUidsRef.current.add(annotationUid)
      const location = getAnnotationLocation(annotation)
      if (location) annotationLocationsByUidRef.current.set(annotationUid, location)
      setAnnotationPanelRevision((revision) => revision + 1)
      return
    }
    if (isInterpreterMeasurement && annotationUid) {
      localAnnotationUidsRef.current.add(annotationUid)
      const location = getAnnotationLocation(annotation)
      if (location) annotationLocationsByUidRef.current.set(annotationUid, location)
      setAnnotationPanelRevision((revision) => revision + 1)
    }
    const savePromise = persistCompletedAnnotation(annotation)
    if (annotationUid) {
      annotationSavePromisesRef.current.set(annotationUid, savePromise)
      void savePromise.finally(() => annotationSavePromisesRef.current.delete(annotationUid))
    }
  }

  const clearAnnotationsForViewport = (element: HTMLDivElement) => {
    const annotationState = getAnnotationState()
    if (!annotationState) return
    persistedToolNames.forEach((toolName) => {
      annotationState.getAnnotations(toolName, element).forEach((annotation: any) => {
        if (annotation.annotationUID) annotationState.removeAnnotation(annotation.annotationUID)
      })
    })
  }

  const loadAnnotationsForViewport = async (
    index: number,
    context: NonNullable<ReturnType<typeof getViewportContext>>,
    scopeKey: string,
  ) => {
    const manager = annotationLoadManagerRef.current
    const element = context.element
    if (!manager || !element || disposedRef.current) return
    const pendingScope = { scopeKey }
    annotationPendingScopesRef.current.set(index, pendingScope)
    const requestStudyId = study?.id
    const requestAnnotationId = getAnnotationRequestIdForInstance(context.imagingInstanceId)
    const isCurrent = () => {
      if (
        disposedRef.current
        || getAnnotationRequestIdForInstance(context.imagingInstanceId) !== requestAnnotationId
        || currentStudyIdRef.current !== requestStudyId
        || (cinePlayingRef.current && cineViewportRef.current === index)
        || viewportElementsRef.current[viewportId(index)] !== element
        || !element.isConnected
        || renderingEngineRef.current?.getViewport(viewportId(index)) !== context.viewport
      ) {
        return false
      }

      const currentContext = getViewportContext(index)
      return currentContext !== null
        && currentContext.element === element
        && currentContext.viewport === context.viewport
        && currentContext.imagingInstanceId === context.imagingInstanceId
        && currentContext.frameNumber === context.frameNumber
        && currentContext.imageId === context.imageId
    }

    console.log('[DicomViewer][Annotations] LOAD START', {
      imagingInstanceId: context.imagingInstanceId,
      frameNumber: context.frameNumber,
    })
    try {
      const annotations = await manager.loadVisible(index, {
        requestId: requestAnnotationId ?? undefined,
        instanceId: context.imagingInstanceId,
        frameNumber: context.frameNumber,
        cinePlaying: false,
        isCurrent,
        load: (signal) => loadInstanceAnnotations
          ? loadInstanceAnnotations(context.imagingInstanceId, context.frameNumber, signal)
          : imagingService.getImagingAnnotations(context.imagingInstanceId, context.frameNumber, signal),
      })
      if (!annotations) return

      const restored = applyAnnotationsIfCurrent(annotations, isCurrent, (visibleAnnotations) => {
        const annotationState = getAnnotationState()
        const localUids = new Set(annotationState?.getAllAnnotations().map((item: any) => item.annotationUID) ?? [])
        restoringAnnotationsRef.current = true
        try {
          visibleAnnotations.forEach((stored: ImagingAnnotation) => {
            try {
              if (!persistedToolNames.has(stored.toolName)) return
              annotationIdsByUidRef.current.set(stored.annotationUid, stored.id)
              annotationLocationsByUidRef.current.set(stored.annotationUid, {
                instanceId: stored.imagingInstanceId,
                frameNumber: stored.frameNumber,
              })
              persistedAnnotationUidsRef.current.add(stored.annotationUid)
              localAnnotationUidsRef.current.delete(stored.annotationUid)
              if (localUids.has(stored.annotationUid)) return
              const geometry = parseAnnotationGeometry(stored.geometry)
              console.log('[DicomViewer][Annotations] RESTORE SOURCE', {
                id: stored.id,
                annotationUid: stored.annotationUid,
                toolName: stored.toolName,
                imagingInstanceId: stored.imagingInstanceId,
                frameNumber: stored.frameNumber,
                geometryKeys: Object.keys(geometry),
                dataKeys: Object.keys(geometry.data ?? {}),
                metadataKeys: Object.keys(geometry.metadata ?? {}),
              })
              const restoredAnnotation = {
                annotationUID: stored.annotationUid,
                metadata: {
                  toolName: stored.toolName,
                  FrameOfReferenceUID: context.frameOfReferenceUID,
                  referencedImageId: context.imageId,
                  viewPlaneNormal: context.viewPlaneNormal,
                  viewUp: context.viewUp,
                },
                data: {
                  ...geometry.data,
                  handles: {
                    ...(geometry.data.handles as Record<string, unknown>),
                    activeHandleIndex: null,
                  },
                  ...(stored.label !== null && stored.label !== undefined ? { label: stored.label } : {}),
                },
                highlighted: false,
                isLocked: readOnly && !isSideMarkerToolName(stored.toolName),
                isVisible: true,
                invalidated: true,
                isSelected: false,
              }
              console.log('[DicomViewer][Annotations] RESTORE OBJECT', getAnnotationDiagnostics(restoredAnnotation))
              annotationState?.addAnnotation(restoredAnnotation, element)
              const foundAfterAdd = !!annotationState?.getAnnotation(stored.annotationUid)
              console.log('[DicomViewer][Annotations] RESTORE ADDED', {
                annotationUid: stored.annotationUid,
                foundAfterAdd,
                viewportId: context.viewport.id,
                currentImageId: context.imageId,
              })
            } catch (error) {
              console.error('[DicomViewer][Annotations] RESTORE FAILED', {
                annotationUid: stored.annotationUid,
                toolName: stored.toolName,
                error,
              })
            }
          })
        } finally {
          restoringAnnotationsRef.current = false
        }
        const pendingSelection = pendingAnnotationSelectionRef.current
        if (
          pendingSelection?.instanceId === context.imagingInstanceId
          && pendingSelection.frameNumber === context.frameNumber
          && annotationState?.getAnnotation(pendingSelection.annotationUid)
        ) {
          cornerstoneToolsModule?.annotation?.selection?.deselectAnnotation?.()
          cornerstoneToolsModule?.annotation?.selection?.setAnnotationSelected?.(pendingSelection.annotationUid)
          pendingAnnotationSelectionRef.current = null
        }
        if (!disposedRef.current) lastObservedAnnotationSnapshotRef.current = createAnnotationHistorySnapshot()
        if (!disposedRef.current) setAnnotationPanelRevision((revision) => revision + 1)
        console.log('[DicomViewer][Annotations] LOAD RESULT', { count: visibleAnnotations.length })
        context.viewport.render?.()
        renderingEngineRef.current?.render()
        console.log('[DicomViewer][Annotations] RESTORE RENDER')
      })
      if (restored) annotationAppliedScopesRef.current.set(index, scopeKey)
    } catch (error) {
      if (shouldReportAnnotationLoadFailure(error, isCurrent)) {
        console.error('[DicomViewer][Annotations] LOAD FAILED', {
          imagingInstanceId: context.imagingInstanceId,
          frameNumber: context.frameNumber,
          error,
        })
      }
    } finally {
      if (annotationPendingScopesRef.current.get(index) === pendingScope) {
        annotationPendingScopesRef.current.delete(index)
      }
    }
  }

  const refreshStudyAnnotations = async (requestId: string) => {
    if (!reloadStudyAnnotations || !annotationLoadManagerRef.current) {
      throw new Error('The saved annotations cannot be refreshed.')
    }

    const controller = new AbortController()
    const annotations = await reloadStudyAnnotations(requestId, controller.signal)
    if (disposedRef.current) return []

    annotationLoadManagerRef.current.replaceRequestAnnotations(
      requestId,
      annotations,
      (annotation) => ({
        instanceId: annotation.imagingInstanceId,
        frameNumber: annotation.frameNumber,
      }),
    )
    const refreshedUids = new Set(annotations.map((annotation) => annotation.annotationUid))
    const annotationState = getAnnotationState()
    const visibleAnnotations = annotationState?.getAllAnnotations() ?? []
    visibleAnnotations.forEach((annotation: any) => {
      const annotationUid = annotation.annotationUID
      const referencedImageId = annotation.metadata?.referencedImageId
      const instanceId = getInstanceIdForImageId(referencedImageId)
      if (
        !annotationUid
        || !persistedAnnotationUidsRef.current.has(annotationUid)
        || !instanceId
        || getAnnotationRequestIdForInstance(instanceId) !== requestId
      ) return

      annotationState?.removeAnnotation(annotationUid)
      if (!refreshedUids.has(annotationUid)) {
        annotationIdsByUidRef.current.delete(annotationUid)
        annotationLocationsByUidRef.current.delete(annotationUid)
        persistedAnnotationUidsRef.current.delete(annotationUid)
      }
    })
    annotations.forEach((annotation) => {
      annotationIdsByUidRef.current.set(annotation.annotationUid, annotation.id)
      annotationLocationsByUidRef.current.set(annotation.annotationUid, {
        instanceId: annotation.imagingInstanceId,
        frameNumber: annotation.frameNumber,
      })
      localAnnotationUidsRef.current.delete(annotation.annotationUid)
      persistedAnnotationUidsRef.current.add(annotation.annotationUid)
    })

    const reloadVisibleViewports: Promise<void>[] = []
    for (let index = 0; index < viewportCount; index += 1) {
      const context = getViewportContext(index)
      if (!context || getAnnotationRequestIdForInstance(context.imagingInstanceId) !== requestId) continue
      annotationLoadManagerRef.current.cancelViewport(index)
      annotationPendingScopesRef.current.delete(index)
      const scopeKey = `${requestId}:${context.imagingInstanceId}:${context.frameNumber}:${context.imageId}`
      annotationViewportScopesRef.current.set(index, scopeKey)
      annotationAppliedScopesRef.current.delete(index)
      reloadVisibleViewports.push(loadAnnotationsForViewport(index, context, scopeKey))
    }

    await Promise.all(reloadVisibleViewports.map((reload) => trackViewerTask(reload)))
    renderingEngineRef.current?.render()
    setAnnotationPanelRevision((revision) => revision + 1)
    return annotations
  }

  const cloneAnnotations = (annotations: any[]) => {
    if (typeof structuredClone === 'function') {
      return structuredClone(annotations)
    }

    return JSON.parse(JSON.stringify(annotations))
  }

  const saveAnnotationHistory = () => {
    const annotationState = getAnnotationState()
    if (!annotationState) return

    annotationHistoryRef.current.push(createAnnotationHistorySnapshot())
    if (annotationHistoryRef.current.length > 30) {
      annotationHistoryRef.current.shift()
    }
    annotationFutureRef.current = []
  }

  const createAnnotationHistorySnapshot = (excludedAnnotationUid?: string): AnnotationHistorySnapshot => {
    const annotationState = getAnnotationState()
    if (!annotationState) return []

    return annotationState.getAllAnnotations()
      .filter((annotation: any) => annotation.annotationUID !== excludedAnnotationUid)
      .map((annotation: any) => {
      const context = findAnnotationViewport(annotation)
      return {
        annotation: cloneAnnotations([annotation])[0],
        imagingInstanceId: context?.imagingInstanceId ?? '',
        frameNumber: context?.frameNumber ?? 1,
        annotationId: annotation.annotationUID ? annotationIdsByUidRef.current.get(annotation.annotationUID) : undefined,
      }
    })
  }

  const restoreAnnotations = (snapshot: AnnotationHistorySnapshot) => {
    const annotationState = getAnnotationState()
    if (!annotationState) return

    historyApplyingRef.current = true
    restoringAnnotationsRef.current = true
    try {
      annotationState.removeAllAnnotations()
      snapshot.forEach((item) => {
        const context = getViewportContextForIdentity(item.imagingInstanceId, item.frameNumber)
        annotationState.addAnnotation(item.annotation, context?.element ?? containerRef.current ?? undefined)
      })
      renderingEngineRef.current?.render()
    } finally {
      historyApplyingRef.current = false
      restoringAnnotationsRef.current = false
    }
  }

  const getViewportContextForIdentity = (imagingInstanceId: string, frameNumber: number) => {
    for (let index = 0; index < viewportCount; index += 1) {
      const context = getViewportContext(index)
      if (context?.imagingInstanceId === imagingInstanceId && context.frameNumber === frameNumber) return context
    }
    return getViewportContext(activeViewportIndexRef.current)
  }

  const cancelPendingAnnotationUpdate = (annotationUid: string) => {
    const timer = annotationUpdateTimersRef.current.get(annotationUid)
    if (timer !== undefined) window.clearTimeout(timer)
    annotationUpdateTimersRef.current.delete(annotationUid)
    pendingAnnotationUpdatesRef.current.delete(annotationUid)
  }

  const createAnnotationFromHistory = async (item: AnnotationHistoryItem) => {
    const annotationUid = item.annotation.annotationUID
    if (!annotationUid || persistedAnnotationUidsRef.current.has(annotationUid)) return
    if (!item.imagingInstanceId) throw new Error(`Missing persistence context for annotation ${annotationUid}`)
    const request: CreateImagingAnnotationRequest = {
      imagingInstanceId: item.imagingInstanceId,
      frameNumber: item.frameNumber,
      annotationUid,
      toolName: item.annotation.metadata?.toolName ?? '',
      geometry: serializeAnnotationGeometry(item.annotation),
      label: typeof item.annotation.data?.label === 'string' ? item.annotation.data.label : null,
    }
    const created = await imagingService.createImagingAnnotation(request)
    cacheSavedAnnotation(created)
    annotationIdsByUidRef.current.set(annotationUid, created.id)
    persistedAnnotationUidsRef.current.add(annotationUid)
    return created.id
  }

  const reconcileHistory = async (before: AnnotationHistorySnapshot, after: AnnotationHistorySnapshot): Promise<boolean> => {
    const beforeByUid = new Map(before.map((item) => [item.annotation.annotationUID, item]))
    const afterByUid = new Map(after.map((item) => [item.annotation.annotationUID, item]))
    const allUids = new Set([...beforeByUid.keys(), ...afterByUid.keys()])
    const completedOperations: Array<{ operation: 'POST' | 'PUT' | 'DELETE'; before?: AnnotationHistoryItem; after?: AnnotationHistoryItem; annotationId?: string }> = []

    for (const annotationUid of allUids) {
      if (!annotationUid) continue
      if (disposedRef.current) return false
      const beforeItem = beforeByUid.get(annotationUid)
      const afterItem = afterByUid.get(annotationUid)
      const isDeleting = !!beforeItem && !afterItem
      if (isDeleting) deletingAnnotationUidsRef.current.add(annotationUid)
      try {
        cancelPendingAnnotationUpdate(annotationUid)
        await annotationSavePromisesRef.current.get(annotationUid)
        await annotationUpdatePromisesRef.current.get(annotationUid)
        if (beforeItem && !afterItem) {
          const annotationId = annotationIdsByUidRef.current.get(annotationUid) ?? beforeItem.annotationId
          if (annotationId) {
            await imagingService.deleteImagingAnnotation(annotationId)
            removeCachedAnnotation(beforeItem.imagingInstanceId, beforeItem.frameNumber, annotationId)
          }
          annotationIdsByUidRef.current.delete(annotationUid)
          persistedAnnotationUidsRef.current.delete(annotationUid)
          if (annotationId) completedOperations.push({ operation: 'DELETE', before: beforeItem, annotationId })
        } else if (!beforeItem && afterItem) {
          const annotationId = await createAnnotationFromHistory(afterItem)
          completedOperations.push({ operation: 'POST', after: afterItem, annotationId })
        } else if (beforeItem && afterItem) {
          const beforeGeometry = JSON.stringify(serializeAnnotationGeometry(beforeItem.annotation))
          const afterGeometry = JSON.stringify(serializeAnnotationGeometry(afterItem.annotation))
          const beforeLabel = beforeItem.annotation.data?.label ?? null
          const afterLabel = afterItem.annotation.data?.label ?? null
          const annotationId = annotationIdsByUidRef.current.get(annotationUid) ?? afterItem.annotationId ?? beforeItem.annotationId
          if (annotationId && (beforeGeometry !== afterGeometry || beforeLabel !== afterLabel)) {
            const updated = await imagingService.updateImagingAnnotation(annotationId, {
              geometry: serializeAnnotationGeometry(afterItem.annotation),
              label: typeof afterLabel === 'string' ? afterLabel : null,
            })
            cacheSavedAnnotation(updated)
            completedOperations.push({ operation: 'PUT', before: beforeItem, after: afterItem, annotationId })
          }
        }
      } catch (error) {
        console.error('[DicomViewer][Annotations] HISTORY FAILED', { annotationUid, operation: beforeItem && !afterItem ? 'DELETE' : !beforeItem && afterItem ? 'POST' : 'PUT', error })
        if (!disposedRef.current) showViewerToast(workspaceMode, 'error', 'Unable to persist the annotation history change.')
        for (const completed of completedOperations.reverse()) {
          try {
            if (completed.operation === 'DELETE' && completed.before) {
              await createAnnotationFromHistory(completed.before)
            } else if (completed.operation === 'POST' && completed.annotationId && completed.after?.annotation.annotationUID) {
              await imagingService.deleteImagingAnnotation(completed.annotationId)
              removeCachedAnnotation(completed.after.imagingInstanceId, completed.after.frameNumber, completed.annotationId)
              annotationIdsByUidRef.current.delete(completed.after.annotation.annotationUID)
              persistedAnnotationUidsRef.current.delete(completed.after.annotation.annotationUID)
            } else if (completed.operation === 'PUT' && completed.annotationId && completed.before) {
              const restored = await imagingService.updateImagingAnnotation(completed.annotationId, {
                geometry: serializeAnnotationGeometry(completed.before.annotation),
                label: typeof completed.before.annotation.data?.label === 'string' ? completed.before.annotation.data.label : null,
              })
              cacheSavedAnnotation(restored)
            }
          } catch (compensationError) {
            console.error('[DicomViewer][Annotations] HISTORY COMPENSATION FAILED', { annotationUid, operation: completed.operation, error: compensationError })
          }
        }
        return false
      } finally {
        if (isDeleting) deletingAnnotationUidsRef.current.delete(annotationUid)
      }
    }
    return true
  }

  const enqueueHistoryPersistence = (before: AnnotationHistorySnapshot, after: AnnotationHistorySnapshot, onFailure?: () => void): Promise<boolean> => {
    const operation = historyPersistenceQueueRef.current
      .then(async () => {
        if (disposedRef.current) return false
        const success = await reconcileHistory(before, after)
        if (!success) onFailure?.()
        return success
      })
      .catch((error) => {
        console.error('[DicomViewer][Annotations] HISTORY QUEUE FAILED', error)
        if (!disposedRef.current) showViewerToast(workspaceMode, 'error', 'Unable to persist the annotation history change.')
        return false
      })
    historyPersistenceQueueRef.current = operation.then(() => undefined)
    return operation
  }

  const enqueueHistoryAction = (direction: 'undo' | 'redo'): Promise<boolean> => {
    const operation = historyPersistenceQueueRef.current
      .then(async () => {
        if (disposedRef.current) return false
        const annotationState = getAnnotationState()
        if (!annotationState) return false
        const target = direction === 'undo'
          ? annotationHistoryRef.current.pop()
          : annotationFutureRef.current.pop()
        if (!target) return false
        const current = createAnnotationHistorySnapshot()
        if (direction === 'undo') annotationFutureRef.current.push(current)
        else annotationHistoryRef.current.push(current)
        restoreAnnotations(target)
        const success = await reconcileHistory(current, target)
        if (success) {
          lastObservedAnnotationSnapshotRef.current = target
          return true
        }
        if (!disposedRef.current) {
          restoreAnnotations(current)
          lastObservedAnnotationSnapshotRef.current = current
          if (direction === 'undo') {
            annotationFutureRef.current.pop()
            annotationHistoryRef.current.push(target)
          } else {
            annotationHistoryRef.current.pop()
            annotationFutureRef.current.push(target)
          }
        }
        return false
      })
      .catch((error) => {
        console.error('[DicomViewer][Annotations] HISTORY ACTION FAILED', { direction, error })
        if (!disposedRef.current) showViewerToast(workspaceMode, 'error', 'Unable to persist the annotation history change.')
        return false
      })
    historyPersistenceQueueRef.current = operation.then(() => undefined)
    return operation
  }

  const handleDeleteAnnotations = (annotationUids?: string[], annotationCandidates?: any[]) => {
    if (readOnly && deletingAllMeasurementsRef.current) return
    const deleteActionStartedAt = performance.now()
    const selection = cornerstoneToolsModule?.annotation?.selection
    const annotationState = getAnnotationState()
    const selectedUids = annotationUids ?? selection?.getAnnotationsSelected?.() ?? []
    const selected = selectedUids
      .map((annotationUid: string) =>
        annotationState?.getAnnotation(annotationUid)
        ?? annotationCandidates?.find((annotation) => annotation.annotationUID === annotationUid),
      )
      .filter(Boolean)
    if (selected.length === 0) return

    if (readOnly) {
      const selectedDeletable = selected.filter((annotation: any) =>
        !deletingAnnotationUidsRef.current.has(annotation.annotationUID)
        && (isSideMarkerToolName(annotation.metadata?.toolName)
          || isMeasurementToolName(annotation.metadata?.toolName)
          || (allowLocalAnnotations && localAnnotationUidsRef.current.has(annotation.annotationUID)))
      )
      if (selectedDeletable.length === 0) return
      const visibleAnnotationRowsAtDeleteStart = new Set(
        Array.from(document.querySelectorAll<HTMLElement>('[data-annotation-uid]'))
          .map((row) => row.dataset.annotationUid)
          .filter((uid): uid is string => !!uid),
      )

      const localOnly = selectedDeletable.filter((annotation: any) =>
        localAnnotationUidsRef.current.has(annotation.annotationUID)
        && !annotationIdsByUidRef.current.has(annotation.annotationUID)
      )
      localOnly.forEach((annotation: any) => {
        removeAnnotationFromViewer(
          annotation.annotationUID,
          undefined,
          getAnnotationLocation(annotation),
        )
      })
      if (localOnly.length > 0) {
        console.info('[DicomViewer][Annotations] DELETE TIMING', {
          phase: 'local-ui-removed',
          count: localOnly.length,
          clickToUiRemovedMs: performance.now() - deleteActionStartedAt,
        })
      }

      const serverItems = selectedDeletable.filter((annotation: any) => !localOnly.includes(annotation))
      const missingIds = serverItems.filter((annotation: any) =>
        !annotationIdsByUidRef.current.has(annotation.annotationUID)
      )
      const deletableItems = serverItems.filter((annotation: any) =>
        annotationIdsByUidRef.current.has(annotation.annotationUID)
      )
      const busyUids: string[] = deletableItems.map((annotation: any) => annotation.annotationUID as string)
      busyUids.forEach((uid) => deletingAnnotationUidsRef.current.add(uid))
      if (busyUids.length > 0) {
        setDeletingAnnotationUids((current) => new Set([...current, ...busyUids]))
      }

      void (async () => {
        let failedCount = missingIds.length
        const deletionResults = await Promise.all(deletableItems.map(async (annotation: any) => {
          const annotationUid = annotation.annotationUID
          const toolName = annotation.metadata?.toolName
          const location = getAnnotationLocation(annotation)
          const annotationId = annotationIdsByUidRef.current.get(annotationUid)
          const requestId = location ? getAnnotationRequestIdForInstance(location.instanceId) : null
          let deleteConfirmed = false
          let requestStartedAt: number | null = null
          let responseReceivedAt: number | null = null
          const releaseBusyState = () => {
            deletingAnnotationUidsRef.current.delete(annotationUid)
            setDeletingAnnotationUids((current) => {
              const next = new Set(current)
              next.delete(annotationUid)
              return next
            })
          }
          try {
            cancelPendingAnnotationUpdate(annotationUid)
            const pendingUpdate = annotationUpdatePromisesRef.current.get(annotationUid)
            if (pendingUpdate) await pendingUpdate
            if (!annotationId) throw new Error('The saved annotation ID is unavailable.')

            requestStartedAt = performance.now()
            console.info('[DicomViewer][Annotations] DELETE START', {
              annotationUid,
              annotationId,
              toolName,
              requestId,
              expectedStatus: '2xx; response body optional',
            })
            console.info('[DicomViewer][Annotations] DELETE TIMING', {
              phase: 'request-start',
              annotationUid,
              clickToRequestMs: requestStartedAt - deleteActionStartedAt,
            })
            if (isSideMarkerToolName(toolName) && deleteMarkerAnnotation) {
              await deleteMarkerAnnotation(annotationId)
            } else if (isMeasurementToolName(toolName) && deleteMeasurementAnnotation) {
              await deleteMeasurementAnnotation(annotationId)
            } else {
              throw new Error(`No delete operation is available for ${toolName}.`)
            }
            responseReceivedAt = performance.now()
            deleteConfirmed = true
            console.info('[DicomViewer][Annotations] DELETE CONFIRMED', {
              annotationUid,
              annotationId,
              toolName,
              requestId,
            })
            console.info('[DicomViewer][Annotations] DELETE TIMING', {
              phase: 'response-received',
              annotationUid,
              requestToResponseMs: responseReceivedAt - requestStartedAt,
            })
          } catch (error) {
            const status = typeof error === 'object' && error !== null && 'status' in error
              ? (error as { status?: unknown }).status
              : undefined
            console.error('[DicomViewer][Annotations] DELETE FAILED', {
              annotationUid,
              annotationId,
              toolName,
              status,
              error,
            })
            if (requestStartedAt !== null) {
              console.info('[DicomViewer][Annotations] DELETE TIMING', {
                phase: 'request-failed',
                annotationUid,
                requestToFailureMs: performance.now() - requestStartedAt,
              })
            }
            releaseBusyState()
            return false
          }

          try {
            removeAnnotationFromViewer(annotationUid, annotationId, location)
            const confirmedAt = responseReceivedAt
            if (confirmedAt !== null) {
              console.info('[DicomViewer][Annotations] DELETE TIMING', {
                phase: 'state-removed',
                annotationUid,
                responseToUiRemovedMs: performance.now() - confirmedAt,
              })
              window.requestAnimationFrame(() => {
                const rowStillRendered = Array.from(document.querySelectorAll<HTMLElement>('[data-annotation-uid]'))
                  .some((row) => row.dataset.annotationUid === annotationUid)
                console.info('[DicomViewer][Annotations] DELETE TIMING', {
                  phase: 'render-frame',
                  annotationUid,
                  responseToFrameMs: performance.now() - confirmedAt,
                  listRowWasVisible: visibleAnnotationRowsAtDeleteStart.has(annotationUid),
                  listRowRemoved: visibleAnnotationRowsAtDeleteStart.has(annotationUid) ? !rowStillRendered : null,
                })
              })
            }
          } catch (reconcileError) {
            console.error('[DicomViewer][Annotations] DELETE CONFIRMED BUT VIEW UPDATE FAILED', {
              annotationUid,
              annotationId,
              requestId,
              error: reconcileError,
            })
            if (requestId) {
              const refreshStartedAt = performance.now()
              void refreshStudyAnnotations(requestId)
                .then(() => {
                  console.info('[DicomViewer][Annotations] DELETE TIMING', {
                    phase: 'post-delete-refresh',
                    annotationUid,
                    requestId,
                    refreshMs: performance.now() - refreshStartedAt,
                  })
                })
                .catch((refreshError) => {
                  console.error('[DicomViewer][Annotations] REFRESH AFTER CONFIRMED DELETE FAILED', {
                    annotationUid,
                    requestId,
                    refreshError,
                  })
                  showViewerToast(workspaceMode, 'error', t('interpreter.viewer.deleteSucceededRefreshFailed'))
                })
            } else {
              showViewerToast(workspaceMode, 'error', t('interpreter.viewer.deleteSucceededRefreshFailed'))
            }
          } finally {
            releaseBusyState()
          }
          return deleteConfirmed
        }))
        failedCount += deletionResults.filter((success) => !success).length
        setAnnotationPanelRevision((revision) => revision + 1)
        if (failedCount > 0) showViewerToast(workspaceMode, 'error', t('interpreter.viewer.deleteAnnotationsFailed', { count: failedCount }))
      })()
      return
    }

    if (!annotationState) return
    saveAnnotationHistory()
    selected.forEach((annotation: any) => annotationState.removeAnnotation(annotation.annotationUID))
    renderingEngineRef.current?.render()
    const before = annotationHistoryRef.current[annotationHistoryRef.current.length - 1] ?? []
    const after = createAnnotationHistorySnapshot()
    void enqueueHistoryPersistence(
      before,
      after,
      () => {
        if (!disposedRef.current) {
          restoreAnnotations(before)
          lastObservedAnnotationSnapshotRef.current = before
          annotationHistoryRef.current.pop()
        }
      }
    ).then((success) => {
      if (success) {
        lastObservedAnnotationSnapshotRef.current = after
      }
    })
  }
  const handleDeleteAnnotation = () => handleDeleteAnnotations()

  const handleClearAnnotations = () => {
    if (readOnly) return
    const annotationState = getAnnotationState()
    if (!annotationState || annotationState.getAllAnnotations().length === 0) return

    saveAnnotationHistory()
    annotationState.removeAllAnnotations()
    renderingEngineRef.current?.render()
    const before = annotationHistoryRef.current[annotationHistoryRef.current.length - 1] ?? []
    const after = createAnnotationHistorySnapshot()
    void enqueueHistoryPersistence(
      before,
      after,
      () => {
        if (!disposedRef.current) {
          restoreAnnotations(before)
          lastObservedAnnotationSnapshotRef.current = before
          annotationHistoryRef.current.pop()
        }
      }
    ).then((success) => {
      if (success) {
        lastObservedAnnotationSnapshotRef.current = after
      }
    })
  }

  const handleDeleteLocalAnnotation = (annotationUid: string) => {
    if (!readOnly || !allowLocalAnnotations) return
    const annotationState = getAnnotationState()
    const annotation = annotationState?.getAnnotation(annotationUid)
    if (!annotationState || !annotation || !localAnnotationUidsRef.current.has(annotationUid)) return

    const selectedUids = cornerstoneToolsModule?.annotation?.selection?.getAnnotationsSelected?.() ?? []
    if (selectedUids.includes(annotationUid)) {
      cornerstoneToolsModule?.annotation?.selection?.deselectAnnotation?.(annotationUid)
    }
    annotationState.removeAnnotation(annotationUid)
    localAnnotationUidsRef.current.delete(annotationUid)
    annotationLocationsByUidRef.current.delete(annotationUid)
    renderingEngineRef.current?.render()
    setAnnotationPanelRevision((revision) => revision + 1)
  }

  const handleClearLocalAnnotations = () => {
    if (!readOnly || !allowLocalAnnotations) return
    const annotationState = getAnnotationState()
    if (!annotationState) return

    localAnnotationUidsRef.current.forEach((annotationUid) => {
      if (annotationState.getAnnotation(annotationUid)) {
        const selectedUids = cornerstoneToolsModule?.annotation?.selection?.getAnnotationsSelected?.() ?? []
        if (selectedUids.includes(annotationUid)) {
          cornerstoneToolsModule?.annotation?.selection?.deselectAnnotation?.(annotationUid)
        }
      }
      annotationState.removeAnnotation(annotationUid)
      annotationLocationsByUidRef.current.delete(annotationUid)
    })
    localAnnotationUidsRef.current.clear()
    renderingEngineRef.current?.render()
    setAnnotationPanelRevision((revision) => revision + 1)
  }

  const handleDeleteAllMeasurements = () => {
    const requestId = activeWorkspaceStudy?.requestId ?? annotationRequestId
    if (
      !readOnly
      || !requestId
      || !deleteAllMeasurementAnnotations
      || deletingAllMeasurementsRef.current
      || deletingAnnotationUidsRef.current.size > 0
      || deleteAllConfirmationRequestId
    ) return
    if (workspaceMode) {
      setDeleteAllConfirmationRequestId(requestId)
      return
    }
    if (!window.confirm(t('interpreter.viewer.confirmDeleteAllMeasurements', { requestId }))) return
    performDeleteAllMeasurements(requestId)
  }

  const confirmDeleteAllMeasurements = () => {
    const requestId = deleteAllConfirmationRequestId
    setDeleteAllConfirmationRequestId(null)
    if (requestId) performDeleteAllMeasurements(requestId)
  }

  const performDeleteAllMeasurements = (requestId: string) => {
    const deleteMeasurements = deleteAllMeasurementAnnotations
    if (!deleteMeasurements || deletingAllMeasurementsRef.current || deletingAnnotationUidsRef.current.size > 0) return
    const deleteActionStartedAt = performance.now()
    const visibleAnnotationRowsAtDeleteStart = new Set(
      Array.from(document.querySelectorAll<HTMLElement>('[data-annotation-uid]'))
        .filter((row) => isMeasurementToolName(row.dataset.annotationTool ?? ''))
        .map((row) => row.dataset.annotationUid)
        .filter((uid): uid is string => !!uid),
    )
    deletingAllMeasurementsRef.current = true
    setDeletingAllMeasurements(true)
    const savedMeasurements = (annotationLoadManager?.getRequestAnnotations(requestId) ?? [])
      .filter((annotation) => isMeasurementToolName(annotation.toolName))
    const savedMeasurementRecords = new Map<string, DeletedMeasurement>(savedMeasurements.map((annotation) => [
      annotation.annotationUid,
      {
        id: annotation.id,
        imagingInstanceId: annotation.imagingInstanceId,
        frameNumber: annotation.frameNumber,
        annotationUid: annotation.annotationUid,
      },
    ]))
    const savedMeasurementUids = new Set(savedMeasurementRecords.keys())
    const annotationState = getAnnotationState()
    annotationIdsByUidRef.current.forEach((annotationId, annotationUid) => {
      const location = annotationLocationsByUidRef.current.get(annotationUid)
      const annotation = annotationState?.getAnnotation(annotationUid)
      if (
        location
        && getAnnotationRequestIdForInstance(location.instanceId) === requestId
        && annotation
        && isMeasurementToolName(annotation.metadata?.toolName)
      ) {
        savedMeasurementUids.add(annotationUid)
        savedMeasurementRecords.set(annotationUid, {
          id: annotationId,
          imagingInstanceId: location.instanceId,
          frameNumber: location.frameNumber,
          annotationUid,
        })
      }
    })
    const localMeasurements = (getAnnotationState()?.getAllAnnotations() ?? []).filter((annotation: any) => {
      const location = getAnnotationLocation(annotation)
      return localAnnotationUidsRef.current.has(annotation.annotationUID)
        && !annotationIdsByUidRef.current.has(annotation.annotationUID)
        && isMeasurementToolName(annotation.metadata?.toolName)
        && !!location
        && getAnnotationRequestIdForInstance(location.instanceId) === requestId
    })
    const localMeasurementUids = localMeasurements.map((annotation: any) => annotation.annotationUID as string)
    const busyUids = [...new Set([...savedMeasurementUids, ...localMeasurementUids])]
    busyUids.forEach((uid) => deletingAnnotationUidsRef.current.add(uid))
    setDeletingAnnotationUids((current) => new Set([...current, ...busyUids]))
    localMeasurements.forEach((annotation: any) => {
      removeAnnotationFromViewer(
        annotation.annotationUID,
        undefined,
        getAnnotationLocation(annotation),
      )
    })
    if (localMeasurements.length > 0) {
      console.info('[DicomViewer][Annotations] DELETE ALL TIMING', {
        phase: 'local-ui-removed',
        requestId,
        count: localMeasurements.length,
        clickToUiRemovedMs: performance.now() - deleteActionStartedAt,
      })
    }

    void (async () => {
      let deleted: DeletedMeasurement[]
      let requestStartedAt = 0
      let responseReceivedAt: number | null = null
      let refreshAfterNoContent = false
      try {
        requestStartedAt = performance.now()
        console.info('[DicomViewer][Annotations] DELETE ALL TIMING', {
          phase: 'request-start',
          requestId,
          clickToRequestMs: requestStartedAt - deleteActionStartedAt,
        })
        const response = await deleteMeasurements(requestId)
        responseReceivedAt = performance.now()
        refreshAfterNoContent = !Array.isArray(response)
        deleted = Array.isArray(response) ? response : [...savedMeasurementRecords.values()]
        console.info('[DicomViewer][Annotations] DELETE ALL TIMING', {
          phase: 'response-received',
          requestId,
          requestToResponseMs: responseReceivedAt - requestStartedAt,
          responseItemCount: Array.isArray(response) ? response.length : null,
          assumedDeletedFromNoContent: !Array.isArray(response),
        })
      } catch (deleteError) {
        console.error('[DicomViewer][Annotations] DELETE ALL FAILED', { requestId, error: deleteError })
        if (requestStartedAt > 0) {
          console.info('[DicomViewer][Annotations] DELETE ALL TIMING', {
            phase: 'request-failed',
            requestId,
            requestToFailureMs: performance.now() - requestStartedAt,
          })
        }
        try {
          const remaining = await refreshStudyAnnotations(requestId)
          const remainingMeasurements = remaining.filter((annotation) => isMeasurementToolName(annotation.toolName))
          if (remainingMeasurements.length === 0) {
            showViewerToast(workspaceMode, 'success', t('interpreter.viewer.measurementsDeleted', {
              count: savedMeasurementUids.size + localMeasurementUids.length,
            }))
          } else {
            showViewerToast(workspaceMode, 'error', t('interpreter.viewer.deleteAllMeasurementsFailed', {
              requestId,
              count: remainingMeasurements.length,
            }))
          }
        } catch (refreshError) {
          console.error('[DicomViewer][Annotations] DELETE ALL REFRESH FAILED', { requestId, refreshError })
          showViewerToast(workspaceMode, 'error', t('interpreter.viewer.deleteAllMeasurementsUnverified', {
            count: savedMeasurementUids.size,
          }))
        } finally {
          deletingAllMeasurementsRef.current = false
          busyUids.forEach((uid) => deletingAnnotationUidsRef.current.delete(uid))
          if (!disposedRef.current) {
            setDeletingAllMeasurements(false)
            setDeletingAnnotationUids((current) => {
              const next = new Set(current)
              busyUids.forEach((uid) => next.delete(uid))
              return next
            })
          }
        }
        return
      }

      const deletedUids = new Set(deleted.map((item) => item.annotationUid))
      let viewUpdateFailed = false
      const uiRemovalStartedAt = performance.now()
      deleted.forEach((item) => {
        try {
          removeAnnotationFromViewer(
            item.annotationUid,
            item.id,
            { instanceId: item.imagingInstanceId, frameNumber: item.frameNumber },
          )
        } catch (error) {
          viewUpdateFailed = true
          console.error('[DicomViewer][Annotations] DELETE CONFIRMED BUT VIEW UPDATE FAILED', {
            annotationUid: item.annotationUid,
            annotationId: item.id,
            requestId,
            error,
          })
        }
      })
      if (responseReceivedAt !== null) {
        const confirmedAt = responseReceivedAt
        console.info('[DicomViewer][Annotations] DELETE ALL TIMING', {
          phase: 'ui-removed',
          requestId,
          responseToUiRemovedMs: performance.now() - confirmedAt,
          viewRemovalWorkMs: performance.now() - uiRemovalStartedAt,
          deletedCount: deleted.length,
        })
        window.requestAnimationFrame(() => {
          const renderedRows = new Set(
            Array.from(document.querySelectorAll<HTMLElement>('[data-annotation-uid]'))
              .map((row) => row.dataset.annotationUid)
              .filter((uid): uid is string => !!uid),
          )
          console.info('[DicomViewer][Annotations] DELETE ALL TIMING', {
            phase: 'render-frame',
            requestId,
            responseToFrameMs: performance.now() - confirmedAt,
            visibleRowsAtDeleteStart: visibleAnnotationRowsAtDeleteStart.size,
            remainingVisibleRows: [...visibleAnnotationRowsAtDeleteStart].filter((uid) => renderedRows.has(uid)).length,
          })
        })
      }

      let remainingCount = [...savedMeasurementUids]
        .filter((annotationUid) => !deletedUids.has(annotationUid)).length
      if (refreshAfterNoContent) {
        showViewerToast(workspaceMode, 'success', t('interpreter.viewer.measurementsDeletionConfirmed'))
      } else if (deleted.length + localMeasurementUids.length === 0) {
        showViewerToast(workspaceMode, 'info', t('interpreter.viewer.noMeasurementsToDelete'))
      } else if (remainingCount > 0) {
        showViewerToast(workspaceMode, 'warning', t('interpreter.viewer.deleteAllMeasurementsPartial', {
          deleted: deleted.length + localMeasurementUids.length,
          remaining: remainingCount,
        }))
      } else {
        showViewerToast(workspaceMode, 'success', t('interpreter.viewer.measurementsDeleted', {
          count: deleted.length + localMeasurementUids.length,
        }))
      }

      if (viewUpdateFailed || refreshAfterNoContent) {
        const refreshStartedAt = performance.now()
        void refreshStudyAnnotations(requestId)
          .then((remaining) => {
            remainingCount = remaining.filter((annotation) => isMeasurementToolName(annotation.toolName)).length
            console.info('[DicomViewer][Annotations] DELETE ALL TIMING', {
              phase: 'post-delete-refresh',
              requestId,
              refreshMs: performance.now() - refreshStartedAt,
              remainingMeasurementCount: remainingCount,
            })
            if (remainingCount > 0) {
              showViewerToast(workspaceMode, 'warning', t('interpreter.viewer.deleteAllMeasurementsPartial', {
                deleted: deleted.length + localMeasurementUids.length,
                remaining: remainingCount,
              }))
            }
          })
          .catch((refreshError) => {
            console.error('[DicomViewer][Annotations] REFRESH AFTER CONFIRMED BULK DELETE FAILED', {
              requestId,
              refreshError,
            })
            console.info('[DicomViewer][Annotations] DELETE ALL TIMING', {
              phase: 'post-delete-refresh-failed',
              requestId,
              refreshMs: performance.now() - refreshStartedAt,
            })
            showViewerToast(workspaceMode, 'error', t('interpreter.viewer.deleteSucceededRefreshFailed'))
          })
      }

      deletingAllMeasurementsRef.current = false
      busyUids.forEach((uid) => deletingAnnotationUidsRef.current.delete(uid))
      if (!disposedRef.current) {
        setDeletingAllMeasurements(false)
        setDeletingAnnotationUids((current) => {
          const next = new Set(current)
          busyUids.forEach((uid) => next.delete(uid))
          return next
        })
      }
    })()
  }

  const handleUndo = () => {
    if (readOnly) return
    void enqueueHistoryAction('undo')
  }

  const handleRedo = () => {
    if (readOnly) return
    void enqueueHistoryAction('redo')
  }

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen()
        return
      }

      const target = getFullscreenTarget()
      if (!target || typeof target.requestFullscreen !== 'function') {
        throw new Error('Fullscreen is not available for the interpreter viewer.')
      }
      await target.requestFullscreen()
    } catch (error) {
      console.warn('Could not change interpreter viewer fullscreen state', error)
      showViewerToast(workspaceMode, 'error', t('interpreter.viewer.menu.fullscreenUnavailable'))
    }
  }, [getFullscreenTarget, t])

  useEffect(() => {
    if (!workspaceMode) return

    const closeMenuOnOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !workspaceHeaderRef.current?.contains(event.target)) {
        setOpenWorkspaceMenu(null)
      }
    }

    document.addEventListener('pointerdown', closeMenuOnOutsidePointer)
    return () => document.removeEventListener('pointerdown', closeMenuOnOutsidePointer)
  }, [workspaceMode])

  useEffect(() => {
    if (!workspaceMode) return

    const handleWorkspaceShortcut = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenWorkspaceMenu(null)
        if (document.fullscreenElement === getFullscreenTarget()) {
          event.preventDefault()
          void document.exitFullscreen()
        }
        return
      }

      const target = event.target
      if (
        target instanceof HTMLElement
        && (
          target.isContentEditable
          || target.closest('input, textarea, select, [contenteditable="true"], [data-report-editor="true"]')
        )
      ) return
      if (event.altKey || event.ctrlKey || event.metaKey) return

      const shortcutLayouts: Record<string, '1x1' | '1x2' | '2x1' | '2x2'> = {
        '1': '1x1',
        '2': '1x2',
        '3': '2x1',
        '4': '2x2',
      }
      if (shortcutLayouts[event.key]) {
        event.preventDefault()
        setLayout(shortcutLayouts[event.key])
        return
      }
      if (event.code === 'KeyF' && !event.repeat) {
        event.preventDefault()
        void toggleFullscreen()
      }
    }

    document.addEventListener('keydown', handleWorkspaceShortcut)
    return () => document.removeEventListener('keydown', handleWorkspaceShortcut)
  }, [getFullscreenTarget, toggleFullscreen, workspaceMode])

  const updateViewport = (update: (viewport: any) => void) => {
    const id = viewportId(activeViewportIndex)
    const engine = renderingEngineRef.current
    const viewport = engine?.getViewport(id)

    console.log('[DicomViewer] COMMAND TARGET', {
      activeViewportIndex,
      viewportId: id,
      hasEngine: !!engine,
      hasViewport: !!viewport,
      viewportType: viewport?.constructor?.name,
    })

    if (!viewport) {
      console.warn('[DicomViewer] COMMAND ABORTED - viewport not found', id)
      return
    }

    update(viewport)
    viewport.render?.()
    engine.render()
  }

  const rotate = (delta: number) => {
    updateViewport((viewport) => {
      const presentation = viewport.getViewPresentation()
      console.log('[DicomViewer] ROTATE BEFORE', { rotation: presentation.rotation })
      const rotation = (((presentation.rotation ?? 0) + delta) % 360 + 360) % 360
      viewport.setViewPresentation({ ...presentation, rotation })
      console.log('[DicomViewer] ROTATE AFTER', { rotation: viewport.getViewPresentation().rotation })
    })
  }

  const flip = (axis: 'horizontal' | 'vertical') => {
    updateViewport((viewport) => {
      const presentation = viewport.getViewPresentation()
      console.log(`[DicomViewer] FLIP ${axis === 'horizontal' ? 'H' : 'V'} BEFORE`, {
        flipHorizontal: presentation.flipHorizontal,
        flipVertical: presentation.flipVertical,
      })
      viewport.setViewPresentation({
        ...presentation,
        flipHorizontal: axis === 'horizontal' ? !presentation.flipHorizontal : presentation.flipHorizontal,
        flipVertical: axis === 'vertical' ? !presentation.flipVertical : presentation.flipVertical,
      })
      console.log(`[DicomViewer] FLIP ${axis === 'horizontal' ? 'H' : 'V'} AFTER`, viewport.getViewPresentation())
    })
  }

  const toggleInvert = () => {
    updateViewport((viewport) => {
      const properties = viewport.getProperties()
      console.log('[DicomViewer] INVERT BEFORE', { invert: properties.invert })
      viewport.setProperties({ ...properties, invert: !properties.invert })
      console.log('[DicomViewer] INVERT AFTER', { invert: viewport.getProperties().invert })
    })
  }

  const resetWindowLevel = () => {
    updateViewport((viewport) => viewport.resetProperties())
  }

  const handleFit = () => {
    updateViewport((viewport) => viewport.resetCamera({ resetPan: true, resetZoom: true, resetToCenter: true }))
  }

  const handleActualSize = () => {
    updateViewport((viewport) => viewport.setZoom(1))
  }

  const resetView = () => {
    updateViewport((viewport) => {
      viewport.resetCamera({ resetPan: true, resetZoom: true, resetToCenter: true })
      viewport.setCamera({ ...viewport.getCamera(), rotation: 0, flipHorizontal: false, flipVertical: false })
      viewport.resetProperties()
    })
  }

  const navigateToInstance = async (
    targetIndex: number,
    index = activeViewportIndex,
    targetSeriesIndex = viewportAssignments[index] ?? selectedSeriesIndex,
    targetFrameNumber = 1,
  ) => {
    const state = viewportStatesRef.current[index] ?? viewportStates[index]
    const parentScope = activeLoadScopeRef.current
    const navigationAlreadyPending =
      state?.status === 'loading' && navigationControllersRef.current.has(index)
    if (
      !state ||
      (state.status !== 'ready' && !navigationAlreadyPending) ||
      disposedRef.current ||
      !parentScope?.isCurrent()
    ) return

    const id = viewportId(index)
    const viewport = renderingEngineRef.current?.getViewport(id)
    const element = viewportElementsRef.current[id]
    const renderedEventName = cornerstoneCoreModule?.Enums?.Events?.IMAGE_RENDERED
    if (!viewport || !element || !renderedEventName) return

    const assignedSeries = series[targetSeriesIndex]
    const targetInstances = index === 0 && !assignedSeries
      ? instances
      : assignedSeries?.instances.filter((item) => item.storageStatus === 'LocalAndS3') ?? []
    const targetInstance = targetInstances[targetIndex]
    if (!targetInstance) return

    stopCine()
    navigationControllersRef.current.get(index)?.abort()
    const navigationGeneration = ++viewportNavigationGenerationRef.current[index]
    const loadGeneration = viewportGenerationRef.current[index]
    const context = createChildLoadScope(
      parentScope,
      () =>
        navigationGeneration === viewportNavigationGenerationRef.current[index] &&
        loadGeneration === viewportGenerationRef.current[index],
    )
    navigationControllersRef.current.set(index, context.controller)
    const isCancelled = () =>
      !context.isCurrent() || context.signal.aborted || disposedRef.current

    const loadingGeneration = delayedViewportLoadingRef.current?.begin({
      viewportIndex: index,
      viewportId: id,
      renderingEngineId,
      element,
      renderedEventName,
      getDisplayedImageId: () => viewport.getCornerstoneImage?.()?.imageId,
    })
    if (loadingGeneration === undefined) return

    updateState(index, {
      status: 'loading',
      showLoadingOverlay: false,
      errorMessage: '',
      instanceIndex: targetIndex,
      currentFrameIndex: 0,
    })

    let navigationSucceeded = false
    try {
      const { loader } = await ensureCornerstoneReady()
      if (isCancelled()) return
      const imageIds = await loadImageIds(
        loader,
        targetInstances,
        targetIndex,
        'foreground',
        context,
      )
      if (isCancelled()) return

      const targetImageId = imageIds[targetIndex]
      const frameCount = await getFrameCount(loader, targetInstance.id, targetImageId, context)
      if (isCancelled()) return

      const frameImageIds = frameCount > 1
        ? Array.from({ length: frameCount }, (_, frame) => `${targetImageId}&frame=${frame + 1}`)
        : []
      const targetFrameIndex = frameImageIds.length
        ? Math.min(Math.max(targetFrameNumber - 1, 0), frameImageIds.length - 1)
        : 0
      delayedViewportLoadingRef.current?.setExpectedImageId(
        index,
        loadingGeneration,
        frameImageIds[targetFrameIndex] ?? targetImageId,
      )

      const currentStackIndices = viewportStackInstanceIndicesRef.current[index]
      const currentStackIndex = currentStackIndices.indexOf(targetIndex)
      if (frameCount > 1 || currentStackIndex < 0) {
        const stackImageIds = frameImageIds.length ? frameImageIds : imageIds
        const stackSet = await setViewportStack(
          id,
          viewport,
          stackImageIds,
          frameImageIds.length ? targetFrameIndex : targetIndex,
          isCancelled,
        )
        if (!stackSet || isCancelled()) return
        viewportStackInstanceIndicesRef.current[index] = frameImageIds.length
          ? [targetIndex]
          : Array.from({ length: targetIndex + 1 }, (_, stackIndex) => stackIndex)
      }

      if (isCancelled()) return
      updateState(index, {
        status: 'ready',
        errorMessage: '',
        instanceIndex: targetIndex,
        numberOfFrames: frameCount,
        isMultiFrame: frameCount > 1,
        frameImageIds,
        currentFrameIndex: targetFrameIndex,
      })
      navigationSucceeded = true
      if (index === 0 && onCurrentIndexChange) {
        internallyNavigatedCurrentIndexRef.current = targetIndex
        onCurrentIndexChange(targetIndex)
      }
    } catch (error) {
      delayedViewportLoadingRef.current?.cancel(index, loadingGeneration)
      if (isCancelled() || isDicomDownloadCancellation(error)) return
      console.warn('[DicomViewer] instance navigation failed', {
        instanceId: targetInstance.id,
        error,
      })
      updateState(index, {
        status: 'error',
        showLoadingOverlay: false,
        errorMessage: t('imaging.unableToLoadImage'),
      })
    } finally {
      if (!navigationSucceeded) {
        delayedViewportLoadingRef.current?.cancel(index, loadingGeneration)
      }
      context.controller.abort()
      context.cleanup()
      if (navigationControllersRef.current.get(index) === context.controller) {
        navigationControllersRef.current.delete(index)
      }
    }
  }

  const canNavigateFromState = (state: ViewportState, index: number) =>
    state.status === 'ready' ||
    (state.status === 'loading' && navigationControllersRef.current.has(index))

  const selectWorkspaceInstance = (seriesIndex: number, instanceIndex: number, viewportIndex = activeViewportIndex) => {
    if (!Number.isInteger(seriesIndex) || !Number.isInteger(instanceIndex) || !Number.isInteger(viewportIndex)) return
    if (!series[seriesIndex]?.instances[instanceIndex]) return

    setActiveViewportIndex(viewportIndex)
    const assignedSeriesIndex = viewportAssignments[viewportIndex] ?? selectedSeriesIndex
    if (assignedSeriesIndex !== seriesIndex) {
      pendingImageSelectionsRef.current.set(viewportIndex, { seriesIndex, instanceIndex })
      setViewportAssignments((current) => current.map((value, index) => index === viewportIndex ? seriesIndex : value))
      return
    }

    const state = viewportStatesRef.current[viewportIndex]
    if (state?.status === 'ready' || navigationControllersRef.current.has(viewportIndex)) {
      void trackViewerTask(navigateToInstance(instanceIndex, viewportIndex, seriesIndex))
      return
    }

    pendingImageSelectionsRef.current.set(viewportIndex, { seriesIndex, instanceIndex })
    setViewportAssignments((current) => [...current])
  }

  const handlePrevious = () => {
    const state = viewportStatesRef.current[activeViewportIndex] ?? activeState
    if (!canNavigateFromState(state, activeViewportIndex) || state.instanceIndex <= 0) return
    void trackViewerTask(navigateToInstance(state.instanceIndex - 1))
  }

  const handleNext = () => {
    const state = viewportStatesRef.current[activeViewportIndex] ?? activeState
    if (!canNavigateFromState(state, activeViewportIndex) || state.instanceIndex >= activeInstances.length - 1) return
    void trackViewerTask(navigateToInstance(state.instanceIndex + 1))
  }

  const handlePreviousFrame = () => {
    if (!isMultiFrame || currentFrameIndex <= 0) return
    stopCine()
    updateState(activeViewportIndex, { currentFrameIndex: currentFrameIndex - 1 })
  }

  const handleNextFrame = () => {
    if (!isMultiFrame || currentFrameIndex >= numberOfFrames - 1) return
    stopCine()
    updateState(activeViewportIndex, { currentFrameIndex: currentFrameIndex + 1 })
  }

  navigateToInstanceRef.current = navigateToInstance

  useEffect(() => {
    const previousContext = controlledIndexContextRef.current
    const contextChanged =
      previousContext.studyId !== controlledIndexContext.studyId ||
      previousContext.instanceIdsKey !== controlledIndexContext.instanceIdsKey ||
      previousContext.selectedSeriesIndex !== controlledIndexContext.selectedSeriesIndex ||
      previousContext.firstViewportSeriesIndex !== controlledIndexContext.firstViewportSeriesIndex
    const indexChanged = lastControlledCurrentIndexRef.current !== currentIndex
    controlledIndexContextRef.current = controlledIndexContext
    lastControlledCurrentIndexRef.current = currentIndex
    if (contextChanged) {
      internallyNavigatedCurrentIndexRef.current = null
      pendingControlledCurrentIndexRef.current = null
      return
    }
    if (!indexChanged) return
    if (internallyNavigatedCurrentIndexRef.current === currentIndex) {
      internallyNavigatedCurrentIndexRef.current = null
      return
    }
    internallyNavigatedCurrentIndexRef.current = null
    pendingControlledCurrentIndexRef.current = currentIndex
    const state = viewportStatesRef.current[0]
    if (state?.status === 'ready') {
      pendingControlledCurrentIndexRef.current = null
      if (state.instanceIndex !== currentIndex) {
        void trackViewerTask(navigateToInstanceRef.current(currentIndex))
      }
    }
  }, [
    currentIndex,
    controlledIndexContext.studyId,
    controlledIndexContext.instanceIdsKey,
    controlledIndexContext.selectedSeriesIndex,
    controlledIndexContext.firstViewportSeriesIndex,
  ])

  useEffect(() => {
    const targetIndex = pendingControlledCurrentIndexRef.current
    const state = viewportStatesRef.current[0]
    if (targetIndex === null || state?.status !== 'ready') return
    pendingControlledCurrentIndexRef.current = null
    if (state.instanceIndex !== targetIndex) {
      void trackViewerTask(navigateToInstanceRef.current(targetIndex))
    }
  }, [viewportStates])

  const handlePlayCine = () => {
    if (isMultiFrame && numberOfFrames > 1) {
      cineViewportRef.current = activeViewportIndex
      setCinePlaying(true)
    }
  }

  const handlePauseCine = () => {
    stopCine()
  }

  const handleZoomIn = () => {
    const viewport = renderingEngineRef.current?.getViewport(viewportId(activeViewportIndex))
    if (!viewport) {
      return
    }

    const nextZoom = Math.min((viewport.getZoom() || 1) * 1.2, 20)
    console.log('[DicomViewer] zoom in', { from: viewport.getZoom(), to: nextZoom })
    viewport.setZoom(nextZoom)
    renderingEngineRef.current?.render()
  }

  const handleZoomOut = () => {
    const viewport = renderingEngineRef.current?.getViewport(viewportId(activeViewportIndex))
    if (!viewport) {
      return
    }

    const nextZoom = Math.max((viewport.getZoom() || 1) / 1.2, 0.05)
    console.log('[DicomViewer] zoom out', { from: viewport.getZoom(), to: nextZoom })
    viewport.setZoom(nextZoom)
    renderingEngineRef.current?.render()
  }

  const toolButtons = [
    { name: 'WindowLevel', label: t('imaging.windowLevel'), icon: SunMedium },
    { name: 'Pan', label: t('imaging.pan'), icon: Hand },
    { name: 'Zoom', label: t('imaging.zoom'), icon: ZoomIn },
    { name: 'Length', label: t('imaging.length'), optional: 'LengthTool', icon: Ruler },
    { name: 'Bidirectional', label: t('imaging.bidirectional'), optional: 'BidirectionalTool', icon: MoveHorizontal },
    { name: 'Angle', label: t('imaging.angle'), optional: 'AngleTool', icon: CornerUpRight },
    { name: 'Probe', label: t('imaging.probe'), optional: 'ProbeTool', icon: Crosshair },
    { name: 'EllipticalROI', label: t('imaging.ellipse'), optional: 'EllipticalROITool', icon: Circle },
    { name: 'RectangleROI', label: t('imaging.rectangle'), optional: 'RectangleROITool', icon: RectangleHorizontal },
    { name: 'ArrowAnnotate', label: t('imaging.arrow'), optional: 'ArrowAnnotateTool', icon: ArrowUpRight },
  ]

  const availableToolButtons = toolButtons.filter((tool) => !tool.optional || cornerstoneToolsModule?.[tool.optional])
  const canUseMeasurementTools = (!readOnly || allowLocalAnnotations) && activeState.status === 'ready'
  const lengthToolAvailable = availableToolButtons.some((tool) => tool.name === 'Length')
    && canUseMeasurementTools
  const workspaceToolButtonClass = (active: boolean) => `inline-flex h-9 w-9 shrink-0 items-center justify-center rounded border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:cursor-not-allowed disabled:opacity-40 ${
    active
      ? 'border-amber-600 bg-amber-800/70 text-amber-50'
      : 'border-slate-600 bg-[#303033] text-slate-200 hover:border-slate-400 hover:bg-[#3a3b3e]'
  }`
  const handleWorkspaceMenuAction = (action: () => void) => {
    action()
    setOpenWorkspaceMenu(null)
  }
  const toolbarButtonSize = isFullscreen ? 'h-[34px] w-[34px]' : 'h-8 w-8'
  const toolbarIconSize = isFullscreen ? 17 : 16
  const toolbarButtonClass = `inline-flex ${toolbarButtonSize} shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-not-allowed disabled:opacity-40`
  const bottomControlButtonClass = `inline-flex ${isFullscreen ? 'h-10 w-10' : 'h-9 w-9'} shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 ${workspaceMode ? 'focus-visible:ring-amber-500' : 'focus-visible:ring-violet-500'} disabled:cursor-not-allowed disabled:opacity-40`
  const bottomControlIconSize = isFullscreen ? 18 : 16
  const toolbarGroupClass = 'flex shrink-0 items-center gap-1 border-e border-slate-700/70 pe-2'
  const activeSeriesIndex = viewportAssignments[activeViewportIndex] ?? selectedSeriesIndex
  const gridClass = layout === '1x1'
    ? 'grid-cols-1 grid-rows-1'
    : layout === '1x2'
      ? 'grid-cols-2 grid-rows-1'
      : layout === '2x1'
        ? 'grid-cols-1 grid-rows-2'
        : 'grid-cols-2 grid-rows-2'
  const mainViewerGridClass = workspaceMode
    ? ''
    : isAnnotationsExpanded
      ? 'lg:grid-cols-[104px_minmax(0,1fr)_280px] xl:grid-cols-[128px_minmax(0,1fr)_320px]'
      : 'lg:grid-cols-[104px_minmax(0,1fr)_72px] xl:grid-cols-[128px_minmax(0,1fr)_72px]'
  const workspacePanelVisible = workspacePanelOpen && workspacePanelContent !== undefined && workspacePanelContent !== null
  const workspaceGridTemplateColumns = `minmax(min(140px, 22vw), min(220px, 22vw)) minmax(0, 1fr) ${workspacePanelVisible ? 'minmax(0, min(420px, 38vw)) ' : ''}${activeViewerTab ? 'minmax(min(190px, 30vw), min(300px, 38vw)) 42px' : '42px'}`
  const activeWorkspaceStudy = workspaceStudies.find((item) => item.requestId === selectedWorkspaceStudyId)
    ?? workspaceStudies.find((item) => item.requestId === activeStudyId)
    ?? workspaceStudies[0]
  const workspacePatients = useMemo(() => {
    const patients = new Map<string, {
      patientId: string
      patientName: string
      studies: typeof workspaceStudies
    }>()
    workspaceStudies.forEach((workspaceStudy) => {
      const patientId = workspaceStudy.patientId || workspaceStudy.requestId
      const patient = patients.get(patientId) ?? {
        patientId,
        patientName: workspaceStudy.patientName,
        studies: [],
      }
      patient.studies.push(workspaceStudy)
      patients.set(patientId, patient)
    })
    patients.forEach((patient) => {
      patient.studies.sort((left, right) =>
        Date.parse(right.scheduledStartTime) - Date.parse(left.scheduledStartTime)
      )
    })
    return [...patients.values()]
  }, [workspaceStudies])
  const activeWorkspacePatient = workspacePatients.find((patient) =>
    patient.patientId === (activeWorkspaceStudy?.patientId || activeWorkspaceStudy?.requestId)
  )
  const workspaceImages = useMemo(
    () => workspaceMode
      ? series.flatMap((targetSeries, seriesIndex) =>
          activeWorkspaceStudy?.seriesIds.includes(targetSeries.id)
            ? targetSeries.instances.flatMap((target, instanceIndex) =>
                target.storageStatus === 'LocalAndS3' ? [{ target, seriesIndex, instanceIndex }] : []
              )
            : []
        )
      : [],
    [activeWorkspaceStudy, series, workspaceMode],
  )
  useEffect(() => {
    const imageList = workspaceImageListRef.current
    if (!workspaceMode || !imageList) return
    return attachWorkspaceImageWheelScroll(imageList)
  }, [workspaceImages.length, workspaceMode])
  const saveWorkspaceViewportSnapshot = (requestId: string) => {
    const snapshot = viewportStatesRef.current.map((state, index) => {
      const seriesIndex = state?.seriesIndex ?? viewportAssignments[index] ?? selectedSeriesIndex
      const targetSeries = series[seriesIndex]
      const targetInstances = targetSeries?.instances.filter((item) => item.storageStatus === 'LocalAndS3') ?? []
      return {
        seriesId: targetSeries?.id ?? null,
        instanceId: targetInstances[state?.instanceIndex ?? 0]?.id ?? null,
        frameIndex: state?.currentFrameIndex ?? 0,
      }
    })
    workspaceViewportSnapshotsRef.current.set(requestId, snapshot)
  }
  const selectWorkspaceStudy = (requestId: string) => {
    if (requestId === activeWorkspaceStudy?.requestId) return
    if (activeWorkspaceStudy) saveWorkspaceViewportSnapshot(activeWorkspaceStudy.requestId)
    setSelectedWorkspaceStudyId(requestId)
    onActiveStudyChange?.(requestId)
  }
  const activeWorkspaceStudies = activeWorkspacePatient?.studies ?? []
  const getWorkspaceStudyForSeries = (seriesIndex: number) => {
    const seriesId = series[seriesIndex]?.id
    return workspaceStudies.find((item) => item.seriesIds.includes(seriesId))
  }
  const formatWorkspaceStudyDate = (value: string) => {
    const date = new Date(value)
    return Number.isNaN(date.getTime())
      ? value
      : new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' }).format(date)
  }
  const activeWorkspaceInstanceIds = new Set(
    workspaceMode && activeWorkspaceStudy
      ? series
        .filter((targetSeries) => activeWorkspaceStudy.seriesIds.includes(targetSeries.id))
        .flatMap((targetSeries) => targetSeries.instances.map((target) => target.id))
      : series.flatMap((targetSeries) => targetSeries.instances.map((target) => target.id)),
  )
  const annotationState = getAnnotationState()
  const cachedRequestAnnotations = workspaceMode && activeWorkspaceStudy
    ? annotationLoadManager?.getRequestAnnotations(activeWorkspaceStudy.requestId) ?? []
    : []
  const cachedAnnotationRows = cachedRequestAnnotations.map((stored) => {
    return {
      annotationUID: stored.annotationUid,
      __annotationId: stored.id,
      metadata: { toolName: stored.toolName },
      data: stored.label !== null && stored.label !== undefined ? { label: stored.label } : {},
      __location: {
        instanceId: stored.imagingInstanceId,
        frameNumber: stored.frameNumber,
      },
    }
  })
  const annotationPanelAnnotations = [...new Map(
    [...cachedAnnotationRows, ...(annotationState?.getAllAnnotations?.() ?? [])]
      .filter((annotation: any) => !!annotation.annotationUID)
      .map((annotation: any) => [annotation.annotationUID, annotation]),
  ).values()].filter((annotation: any) => {
    const toolName = annotation.metadata?.toolName ?? ''
    const label = annotation.data?.label ?? ''
    const location = getAnnotationLocation(annotation)
    const matchesActiveStudy = !workspaceMode || (!!location && activeWorkspaceInstanceIds.has(location.instanceId))
    const isMarker = isSideMarkerToolName(toolName) || ['ArrowAnnotate', 'Text'].includes(toolName)
    const matchesTab = annotationPanelTab === 'all'
      || (annotationPanelTab === 'measurements' && (workspaceMode
        ? isMeasurementToolName(toolName)
        : !['ArrowAnnotate', 'Text'].includes(toolName)))
      || (annotationPanelTab === 'markers' && workspaceMode && isMarker)
      || (annotationPanelTab === 'text' && !workspaceMode && ['ArrowAnnotate', 'Text'].includes(toolName))
    const matchesQuery = !annotationPanelQuery.trim()
      || `${toolName} ${label}`.toLowerCase().includes(annotationPanelQuery.trim().toLowerCase())
    return matchesActiveStudy && matchesTab && matchesQuery
  })
  const selectedAnnotationUidsForDeletion: string[] =
    cornerstoneToolsModule?.annotation?.selection?.getAnnotationsSelected?.() ?? []
  const selectedSideMarkerUidForDeletion = selectedAnnotationUidsForDeletion.find((annotationUid) => {
    const annotation = annotationState?.getAnnotation(annotationUid)
    return isSideMarkerToolName(annotation?.metadata?.toolName)
      && (localAnnotationUidsRef.current.has(annotationUid)
        || (!!deleteMarkerAnnotation && annotationIdsByUidRef.current.has(annotationUid)))
  })
  const isSelectedAnnotationDeleting = selectedAnnotationUidsForDeletion.some((uid) =>
    deletingAnnotationUids.has(uid) || deletingAnnotationUidsRef.current.has(uid),
  )
  const hasSelectedMeasurementForDeletion = selectedAnnotationUidsForDeletion
    .some((annotationUid: string) => {
      const annotation = annotationState?.getAnnotation(annotationUid)
      return isMeasurementToolName(annotation?.metadata?.toolName)
        && (localAnnotationUidsRef.current.has(annotationUid) || annotationIdsByUidRef.current.has(annotationUid))
    })
  const workspaceTabs = [
    { id: 'display', label: t('interpreter.viewer.display'), icon: LayoutGrid },
    { id: 'imageTools', label: t('interpreter.viewer.imageTools'), icon: Contrast },
    { id: 'measurement', label: t('interpreter.viewer.measurement'), icon: Ruler },
  ] as const
  const isPanelAnnotationSelected = (annotationUid: string) => {
    if (!annotationState?.getAnnotation(annotationUid)) return false
    const selectedUids = cornerstoneToolsModule?.annotation?.selection?.getAnnotationsSelected?.() ?? []
    return selectedUids.includes(annotationUid)
  }
  const handleDeleteAnnotationFromPanel = (annotation: any) => {
    const annotationUid = annotation.annotationUID
    if (!annotationUid) return
    const annotationId = annotationIdsByUidRef.current.get(annotationUid) ?? annotation.__annotationId
    const location = getAnnotationLocation(annotation)
    if (annotationId) annotationIdsByUidRef.current.set(annotationUid, annotationId)
    if (location) annotationLocationsByUidRef.current.set(annotationUid, location)
    if (localAnnotationUidsRef.current.has(annotationUid) && !annotationId) {
      handleDeleteLocalAnnotation(annotationUid)
      return
    }
    handleDeleteAnnotations([annotationUid], [annotation])
  }
  const renderMeasurementEntries = () => annotationPanelAnnotations.map((annotation: any) => {
    const uid = annotation.annotationUID
    const selected = isPanelAnnotationSelected(uid)
    const isLocal = localAnnotationUidsRef.current.has(uid)
    const isDeleting = deletingAnnotationUids.has(uid)
    const label = annotation.data?.label || annotation.metadata?.toolName || 'Annotation'
    const toolName = annotation.metadata?.toolName ?? ''
    const stats = Object.values(annotation.data?.cachedStats ?? {})[0] as any
    const measurement = stats?.length ?? stats?.area ?? stats?.mean
    const location = getAnnotationLocation(annotation)
    const annotationId = annotationIdsByUidRef.current.get(uid) ?? annotation.__annotationId
    const canDeleteSavedMeasurement = isMeasurementToolName(toolName)
      && !!deleteMeasurementAnnotation
      && !!annotationId
    const canDeleteSavedMarker = isSideMarkerToolName(toolName)
      && !!deleteMarkerAnnotation
      && !!annotationId
    const canDeleteWorkspaceRow = workspaceMode && readOnly && (
      (allowLocalAnnotations && isLocal)
      || canDeleteSavedMeasurement
      || canDeleteSavedMarker
    )
    const deleteLabel = isSideMarkerToolName(toolName)
      ? t('interpreter.viewer.deleteSelectedMarker')
      : t('interpreter.viewer.deleteSelectedMeasurement')
    const annotationInstanceId = location?.instanceId
    const annotationSeriesIndex = series.findIndex(targetSeries =>
      targetSeries.instances.some(target => target.id === annotationInstanceId)
    )
    const annotationStudy = getWorkspaceStudyForSeries(annotationSeriesIndex)
    return (
      <div data-annotation-uid={uid} data-annotation-tool={annotation.metadata?.toolName ?? ''} key={uid} className={`border-b ${workspaceMode ? 'border-[#b8b6aa]/60' : 'border-slate-800/50'} border-l-2 p-3 ${selected ? 'border-l-amber-500 bg-amber-950/10' : 'border-l-transparent'}`}>
        <button type="button" onClick={() => selectAnnotationFromPanel(uid)} className="w-full text-start">
          <div className="flex items-center justify-between gap-2">
            <span className={`truncate text-xs font-semibold ${workspaceMode ? 'text-white' : 'text-slate-200'}`}>{label}</span>
            <span className={`shrink-0 text-[10px] ${workspaceMode ? 'text-white' : 'text-slate-500'}`}>{isDeleting ? t('interpreter.viewer.deleting') : isLocal ? (workspaceMode ? t('interpreter.viewer.notSavedYet') : 'זמני') : annotation.metadata?.toolName}</span>
          </div>
          {measurement !== undefined && <div className={`mt-1 text-xs ${workspaceMode ? 'text-white' : 'text-slate-300'}`}>{Array.isArray(measurement) ? measurement.join(' × ') : String(measurement)}</div>}
          <div className={`mt-1 truncate text-[10px] ${workspaceMode ? 'text-white' : 'text-slate-500'}`}>
            {annotationStudy ? `${annotationStudy.patientName} · ${annotationStudy.accessionNumber}` : study?.accessionNumber || t('imaging.study')}
            {workspaceMode && location ? ` · ${t('imaging.instance')} ${Math.max(1, (series[annotationSeriesIndex]?.instances.findIndex((target) => target.id === annotationInstanceId) ?? -1) + 1)} · ${t('imaging.frame')} ${location.frameNumber}` : ''}
          </div>
        </button>
        {!readOnly ? (
          <div className="mt-2 flex justify-end">
            <button type="button" onClick={() => { selectAnnotationFromPanel(uid); handleDeleteAnnotation() }} title={t('imaging.deleteAnnotation')} aria-label={t('imaging.deleteAnnotation')} className="inline-flex h-6 w-6 items-center justify-center rounded text-red-400 hover:bg-red-950/40"><Trash2 size={13} /></button>
          </div>
        ) : canDeleteWorkspaceRow ? (
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              onClick={() => handleDeleteAnnotationFromPanel(annotation)}
              disabled={isDeleting || deletingAnnotationUidsRef.current.has(uid) || deletingAllMeasurements}
              title={deleteLabel}
              aria-label={deleteLabel}
              className="inline-flex h-8 w-8 items-center justify-center rounded text-[#FCA5A5] hover:bg-red-950/40 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 size={18} />
            </button>
          </div>
        ) : allowLocalAnnotations && isLocal && !isSideMarkerToolName(annotation.metadata?.toolName) ? (
          <div className="mt-2 flex justify-end">
            <button type="button" onClick={() => handleDeleteLocalAnnotation(uid)} title="Delete local measurement" aria-label="Delete local measurement" className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-white"><Trash2 size={13} /></button>
          </div>
        ) : null}
      </div>
    )
  })
  const selectAnnotationFromPanel = (annotationUid: string) => {
    const selected = annotationState?.getAnnotation?.(annotationUid)
      ?? annotationPanelAnnotations.find((annotation: any) => annotation.annotationUID === annotationUid)
    const location = selected ? getAnnotationLocation(selected) : null
    if (!selected || !location) return

    const targetSeriesIndex = series.findIndex((targetSeries) =>
      targetSeries.instances.some((target) => target.id === location.instanceId),
    )
    if (targetSeriesIndex < 0) return
    const targetInstances = series[targetSeriesIndex].instances
      .filter((target) => target.storageStatus === 'LocalAndS3')
    const targetInstanceIndex = targetInstances.findIndex((target) => target.id === location.instanceId)
    if (targetInstanceIndex < 0) return

    let targetViewportIndex = activeViewportIndex
    for (let index = 0; index < viewportCount; index += 1) {
      if (getViewportContext(index)?.imagingInstanceId === location.instanceId) {
        targetViewportIndex = index
        break
      }
    }

    pendingAnnotationSelectionRef.current = {
      annotationUid,
      instanceId: location.instanceId,
      frameNumber: location.frameNumber,
    }
    setActiveViewportIndex(targetViewportIndex)
    const context = getViewportContext(targetViewportIndex)
    if (context?.imagingInstanceId === location.instanceId) {
      if (context.frameNumber === location.frameNumber) {
        if (annotationState?.getAnnotation?.(annotationUid)) {
          cornerstoneToolsModule?.annotation?.selection?.deselectAnnotation?.()
          cornerstoneToolsModule?.annotation?.selection?.setAnnotationSelected?.(annotationUid)
          pendingAnnotationSelectionRef.current = null
          context.viewport.render?.()
          renderingEngineRef.current?.render()
        } else {
          const requestId = getAnnotationRequestIdForInstance(location.instanceId)
          const scopeKey = `${requestId ?? ''}:${location.instanceId}:${location.frameNumber}:${context.imageId}`
          void trackViewerTask(loadAnnotationsForViewport(targetViewportIndex, context, scopeKey))
        }
      } else {
        const targetState = viewportStatesRef.current[targetViewportIndex]
        updateState(targetViewportIndex, {
          currentFrameIndex: Math.min(
            Math.max(location.frameNumber - 1, 0),
            Math.max((targetState?.numberOfFrames ?? 1) - 1, 0),
          ),
        })
      }
    } else if (context && (viewportAssignments[targetViewportIndex] ?? selectedSeriesIndex) === targetSeriesIndex) {
      void navigateToInstance(targetInstanceIndex, targetViewportIndex, targetSeriesIndex, location.frameNumber)
    } else {
      pendingImageSelectionsRef.current.set(targetViewportIndex, {
        seriesIndex: targetSeriesIndex,
        instanceIndex: targetInstanceIndex,
      })
      setViewportAssignments((current) =>
        current.map((value, index) => index === targetViewportIndex ? targetSeriesIndex : value),
      )
    }
    setAnnotationPanelRevision((revision) => revision + 1)
  }
  const changeActiveViewport = (index: number) => {
    if (index !== activeViewportIndex) stopCine()
    setActiveViewportIndex(index)
  }

  useEffect(() => {
    if (previousActiveStudyPropRef.current === activeStudyId) return
    previousActiveStudyPropRef.current = activeStudyId
    if (activeStudyId) setSelectedWorkspaceStudyId(activeStudyId)
  }, [activeStudyId])

  useEffect(() => {
    if (!workspaceMode || !activeWorkspaceStudy) return
    const requestId = activeWorkspaceStudy.requestId
    if (previousWorkspaceStudyIdRef.current === requestId) return

    const previousRequestId = previousWorkspaceStudyIdRef.current
    if (previousRequestId) saveWorkspaceViewportSnapshot(previousRequestId)

    const firstSeriesIndex = series.findIndex((targetSeries) =>
      activeWorkspaceStudy.seriesIds.includes(targetSeries.id),
    )
    if (firstSeriesIndex < 0) return
    previousWorkspaceStudyIdRef.current = requestId
    const savedSnapshot = workspaceViewportSnapshotsRef.current.get(requestId)
    const restoredStates = Array.from({ length: 4 }, (_, index) => {
      const saved = savedSnapshot?.[index]
      const savedSeriesIndex = saved?.seriesId
        ? series.findIndex((targetSeries) =>
            targetSeries.id === saved.seriesId && activeWorkspaceStudy.seriesIds.includes(targetSeries.id),
          )
        : -1
      const seriesIndex = savedSeriesIndex >= 0
        ? savedSeriesIndex
        : (() => {
            const fallbackSeriesId = activeWorkspaceStudy.seriesIds[Math.min(index, activeWorkspaceStudy.seriesIds.length - 1)]
            const fallbackIndex = series.findIndex((targetSeries) => targetSeries.id === fallbackSeriesId)
            return fallbackIndex >= 0 ? fallbackIndex : firstSeriesIndex
          })()
      const targetInstances = series[seriesIndex]?.instances.filter((item) => item.storageStatus === 'LocalAndS3') ?? []
      const instanceIndex = saved?.instanceId
        ? Math.max(0, targetInstances.findIndex((target) => target.id === saved.instanceId))
        : 0
      const frameIndex = saved?.instanceId === targetInstances[instanceIndex]?.id
        ? saved.frameIndex
        : 0
      pendingWorkspaceFrameIndexesRef.current.set(index, frameIndex)
      return { seriesIndex, instanceIndex, frameIndex }
    })

    setActiveViewportIndex(0)
    setViewportAssignments(restoredStates.map((state) => state.seriesIndex))
    setViewportStates((current) => current.map((state, index) => ({
      ...state,
      seriesIndex: restoredStates[index].seriesIndex,
      instanceIndex: restoredStates[index].instanceIndex,
      currentFrameIndex: restoredStates[index].frameIndex,
      numberOfFrames: 1,
      isMultiFrame: false,
      frameImageIds: [],
      status: 'loading',
      showLoadingOverlay: true,
      errorMessage: '',
    })))
  }, [activeWorkspaceStudy?.requestId, activeWorkspaceStudy?.seriesIds, series, workspaceMode])

  useEffect(() => {
    if (!workspaceMode || !workspaceThumbnailsEnabled) return
    workspaceImages.forEach(({ target }) => {
      void trackViewerTask(loadWorkspaceImageThumbnail(target))
    })
  }, [workspaceImages, workspaceMode, workspaceThumbnailsEnabled])

  const workspaceMenus = [
    { id: 'file', label: t('interpreter.viewer.menu.file') },
    { id: 'view', label: t('interpreter.viewer.menu.view') },
    { id: 'dicomTools', label: t('interpreter.viewer.menu.dicomTools') },
    { id: 'help', label: t('interpreter.viewer.menu.help') },
  ] as const
  const layoutOptions = ['1x1', '1x2', '2x1', '2x2'] as const
  const workspaceMenuItemClass = 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-xs text-slate-200 hover:bg-[#414246]'
  const renderWorkspaceMenuContent = (menuId: 'file' | 'view' | 'dicomTools' | 'help') => (
    <div role="menu" aria-label={t(`interpreter.viewer.menu.${menuId}`)} dir={i18n.dir()} className="absolute start-0 top-full z-50 mt-1 min-w-48 rounded border border-slate-600 bg-[#2b2d30] p-1.5 text-slate-100 shadow-xl">
      {menuId === 'file' && (
        <>
          {onOpenReport && activeWorkspaceStudy && (
            <button type="button" role="menuitem" onClick={() => handleWorkspaceMenuAction(() => onOpenReport(activeWorkspaceStudy.requestId))} className={workspaceMenuItemClass}>
              <FileText size={14} />
              {t('interpreter.viewer.menu.openInterpretation')}
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => handleWorkspaceMenuAction(() => onBackToExaminations ? onBackToExaminations() : navigate('/interpreter/requests'))} className={workspaceMenuItemClass}>
            <ChevronLeft size={14} />
            {t('interpreter.viewer.menu.backToRequests')}
          </button>
        </>
      )}
      {menuId === 'view' && (
        <div className="space-y-1">
          <div className="px-2 py-1 text-[10px] font-semibold text-slate-400">{t('imaging.layout')}</div>
          {layoutOptions.map((option, index) => (
            <button key={option} type="button" role="menuitemradio" aria-checked={layout === option} onClick={() => handleWorkspaceMenuAction(() => setLayout(option))} className={`${workspaceMenuItemClass} justify-between ${layout === option ? 'bg-amber-800/50 text-amber-100' : ''}`}>
              <span>{t(`interpreter.viewer.layout.${option}`)}</span>
              <kbd className="rounded border border-slate-600 px-1 text-[10px] text-slate-300">{index + 1}</kbd>
            </button>
          ))}
          <div className="my-1 border-t border-slate-600" />
          <button type="button" role="menuitemcheckbox" aria-checked={showMetadata} onClick={() => handleWorkspaceMenuAction(() => setShowMetadata((visible) => !visible))} className={workspaceMenuItemClass}>
            <span className="w-4">{showMetadata && <Check size={14} className="text-amber-300" />}</span>
            {t('interpreter.viewer.menu.showMetadata')}
          </button>
          <button type="button" role="menuitem" onClick={() => handleWorkspaceMenuAction(() => { void toggleFullscreen() })} className={workspaceMenuItemClass}>
            {isFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
            {isFullscreen ? t('imaging.exitFullscreen') : t('imaging.fullscreen')}
          </button>
        </div>
      )}
      {menuId === 'dicomTools' && (
        <div className="max-h-[70vh] space-y-2 overflow-y-auto">
          <div className="grid grid-cols-2 gap-1">
            {availableToolButtons.map((tool) => {
              const Icon = tool.icon
              const disabled = (!!tool.optional && !canUseMeasurementTools)
                || (tool.name === 'Length' && !lengthToolAvailable)
              return (
                <button key={tool.name} type="button" role="menuitem" disabled={disabled} title={tool.label} aria-label={tool.label} aria-pressed={activeTool === tool.name} onClick={() => handleWorkspaceMenuAction(() => activateTool(tool.name))} className={`flex min-w-0 items-center gap-2 rounded border p-1.5 text-start text-[11px] disabled:cursor-not-allowed disabled:opacity-40 ${activeTool === tool.name ? 'border-amber-600 bg-amber-800/50 text-amber-100' : 'border-slate-600 text-slate-200 hover:bg-[#414246]'}`}>
                  <Icon size={14} className="shrink-0" />
                  <span className="truncate">{tool.label}</span>
                </button>
              )
            })}
          </div>
          <div className="grid grid-cols-2 gap-1 border-t border-slate-600 pt-2">
            {[
              { icon: RotateCcw, label: t('imaging.rotateLeft'), action: () => rotate(-90) },
              { icon: RotateCw, label: t('imaging.rotateRight'), action: () => rotate(90) },
              { icon: FlipHorizontal2, label: t('imaging.flipHorizontal'), action: () => flip('horizontal') },
              { icon: FlipVertical2, label: t('imaging.flipVertical'), action: () => flip('vertical') },
              { icon: Contrast, label: t('imaging.invert'), action: toggleInvert },
            ].map(({ icon: Icon, label, action }) => (
              <button key={label} type="button" role="menuitem" title={label} aria-label={label} onClick={() => handleWorkspaceMenuAction(action)} className={workspaceMenuItemClass}>
                <Icon size={14} />
                {label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-1 border-t border-slate-600 pt-2">
            {sideMarkerLabels.map((label) => {
              const markerLabel = t('imaging.placeSideMarker', { marker: label })
              return (
                <button key={label} type="button" role="menuitemradio" aria-checked={activeSideMarker === label} disabled={!canUseMeasurementTools} title={markerLabel} aria-label={markerLabel} onClick={() => handleWorkspaceMenuAction(() => { setActiveSideMarker(label); activateTool(`${label}Marker`) })} className={`rounded border px-2 py-1.5 text-xs font-semibold disabled:opacity-40 ${activeSideMarker === label ? 'border-amber-600 bg-amber-800/50 text-amber-100' : 'border-slate-600 text-slate-200 hover:bg-[#414246]'}`}>
                  {label}
                </button>
              )
            })}
          </div>
        </div>
      )}
      {menuId === 'help' && (
        <div className="min-w-52 space-y-2 p-1">
          <div className="pb-1 text-xs font-semibold text-slate-100">{t('interpreter.viewer.menu.keyboardShortcuts')}</div>
          <div className="flex items-center justify-between gap-4 text-[11px] text-slate-300">
            <span>{t('interpreter.viewer.menu.layoutShortcut')}</span>
            <kbd className="rounded border border-slate-600 px-1.5 py-0.5">{t('interpreter.viewer.menu.layoutKeys')}</kbd>
          </div>
          <div className="flex items-center justify-between gap-4 text-[11px] text-slate-300">
            <span>{t('interpreter.viewer.menu.fullscreenShortcut')}</span>
            <kbd className="rounded border border-slate-600 px-1.5 py-0.5">{t('interpreter.viewer.menu.fullscreenKey')}</kbd>
          </div>
          <div className="flex items-center justify-between gap-4 text-[11px] text-slate-300">
            <span>{t('interpreter.viewer.menu.exitFullscreenShortcut')}</span>
            <kbd className="rounded border border-slate-600 px-1.5 py-0.5">{t('interpreter.viewer.menu.escapeKey')}</kbd>
          </div>
        </div>
      )}
    </div>
  )

  if (!instance) {
    return null
  }

  return (
    <div ref={fullscreenRef} className={`flex min-h-0 flex-col overflow-hidden text-white [&:fullscreen]:h-screen [&:fullscreen]:min-h-0 [&:fullscreen]:w-screen ${workspaceMode ? 'bg-[#4B4A3F]' : 'bg-black'}`} style={{ height: workspaceMode ? '100%' : 'calc(100vh - 64px)', backgroundColor: workspaceMode ? '#4B4A3F' : '#000000' }}>
      <header ref={workspaceHeaderRef} className={`relative z-30 shrink-0 border-b px-2 py-0 ${workspaceMode ? 'border-[#b8b6aa] overflow-visible bg-[#4B4A3F]' : 'border-slate-700 bg-black'}`} style={{ backgroundColor: workspaceMode ? '#4B4A3F' : '#000000' }}>
        {workspaceMode ? (
          <>
            <nav aria-label={t('interpreter.viewer.menu.menuBar')} dir={i18n.dir()} className="flex h-7 items-center gap-1 border-b border-[#b8b6aa]">
              {workspaceMenus.map((menu) => (
                <div key={menu.id} className="relative h-full">
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={openWorkspaceMenu === menu.id}
                    onClick={() => setOpenWorkspaceMenu((current) => current === menu.id ? null : menu.id)}
                    className={`h-full rounded px-2 text-[10px] font-medium transition ${openWorkspaceMenu === menu.id ? 'bg-[#3a3b3e] text-white' : 'text-slate-300 hover:bg-[#303033] hover:text-white'}`}
                  >
                    {menu.label}
                  </button>
                  {openWorkspaceMenu === menu.id && renderWorkspaceMenuContent(menu.id)}
                </div>
              ))}
            </nav>
            <div dir="ltr" className="flex h-11 w-full min-w-0 items-center gap-1 overflow-visible">
              <div className="relative shrink-0">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={openWorkspaceMenu === 'layout'}
                  aria-label={t('imaging.layout')}
                  title={t('imaging.layout')}
                  onClick={() => setOpenWorkspaceMenu((current) => current === 'layout' ? null : 'layout')}
                  className={`${workspaceToolButtonClass(openWorkspaceMenu === 'layout' || layout !== '1x1')} relative`}
                >
                  <LayoutGrid size={18} />
                  <ChevronDown size={10} className="absolute bottom-0.5 right-0.5" />
                </button>
                {openWorkspaceMenu === 'layout' && (
                  <div role="menu" aria-label={t('imaging.layout')} className="absolute left-0 top-full z-50 mt-1 min-w-44 rounded border border-slate-600 bg-[#2b2d30] p-1.5 shadow-xl">
                    {layoutOptions.map((option, index) => (
                      <button
                        key={option}
                        type="button"
                        role="menuitemradio"
                        aria-checked={layout === option}
                        title={t(`interpreter.viewer.layout.${option}`)}
                        onClick={() => handleWorkspaceMenuAction(() => setLayout(option))}
                        className={`flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-start text-xs ${layout === option ? 'bg-amber-800/50 text-amber-100' : 'text-slate-200 hover:bg-[#414246]'}`}
                      >
                        <span>{t(`interpreter.viewer.layout.${option}`)}</span>
                        <kbd className="rounded border border-slate-600 px-1 text-[10px]">{index + 1}</kbd>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <span className="mx-0.5 h-5 shrink-0 border-l border-[#b8b6aa]" />
              <button
                type="button"
                onClick={() => activateTool('Length')}
                disabled={!lengthToolAvailable}
                title={t('imaging.length')}
                aria-label={t('imaging.length')}
                aria-pressed={activeTool === 'Length'}
                className={`hidden sm:inline-flex ${workspaceToolButtonClass(activeTool === 'Length')}`}
              >
                <Ruler size={18} />
              </button>
              <button type="button" onClick={handleFit} title={t('imaging.fit')} aria-label={t('imaging.fit')} className={workspaceToolButtonClass(false)}><Scan size={18} /></button>
              <button type="button" onClick={() => activateTool('Zoom')} title={t('imaging.zoom')} aria-label={t('imaging.zoom')} aria-pressed={activeTool === 'Zoom'} className={workspaceToolButtonClass(activeTool === 'Zoom')}><ZoomIn size={18} /></button>
              <button type="button" onClick={() => activateTool('Pan')} title={t('imaging.pan')} aria-label={t('imaging.pan')} aria-pressed={activeTool === 'Pan'} className={`hidden sm:inline-flex ${workspaceToolButtonClass(activeTool === 'Pan')}`}><Hand size={18} /></button>
              <button type="button" onClick={() => activateTool('WindowLevel')} title={t('imaging.windowLevel')} aria-label={t('imaging.windowLevel')} aria-pressed={activeTool === 'WindowLevel'} className={`hidden sm:inline-flex ${workspaceToolButtonClass(activeTool === 'WindowLevel')}`}><SunMedium size={18} /></button>
              <button type="button" onClick={resetView} title={t('imaging.reset')} aria-label={t('imaging.reset')} className={`hidden sm:inline-flex ${workspaceToolButtonClass(false)}`}><RefreshCw size={18} /></button>
              <div className="relative sm:hidden">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={openWorkspaceMenu === 'more'}
                  aria-label={t('interpreter.viewer.menu.more')}
                  title={t('interpreter.viewer.menu.more')}
                  onClick={() => setOpenWorkspaceMenu((current) => current === 'more' ? null : 'more')}
                  className={workspaceToolButtonClass(openWorkspaceMenu === 'more')}
                >
                  <MoreHorizontal size={18} />
                </button>
                {openWorkspaceMenu === 'more' && (
                  <div role="menu" aria-label={t('interpreter.viewer.menu.more')} className="absolute left-0 top-full z-50 mt-1 min-w-48 rounded border border-slate-600 bg-[#2b2d30] p-1.5 shadow-xl">
                    <button type="button" role="menuitem" onClick={() => handleWorkspaceMenuAction(() => activateTool('Pan'))} title={t('imaging.pan')} className={`${workspaceMenuItemClass} ${activeTool === 'Pan' ? 'bg-amber-800/50 text-amber-100' : ''}`}><Hand size={16} />{t('imaging.pan')}</button>
                    <button type="button" role="menuitem" onClick={() => handleWorkspaceMenuAction(() => activateTool('WindowLevel'))} title={t('imaging.windowLevel')} className={`${workspaceMenuItemClass} ${activeTool === 'WindowLevel' ? 'bg-amber-800/50 text-amber-100' : ''}`}><SunMedium size={16} />{t('imaging.windowLevel')}</button>
                    <button type="button" role="menuitem" onClick={() => handleWorkspaceMenuAction(resetView)} title={t('imaging.reset')} className={workspaceMenuItemClass}><RefreshCw size={16} />{t('imaging.reset')}</button>
                    {lengthToolAvailable && <button type="button" role="menuitem" onClick={() => handleWorkspaceMenuAction(() => activateTool('Length'))} title={t('imaging.length')} aria-pressed={activeTool === 'Length'} className={`${workspaceMenuItemClass} ${activeTool === 'Length' ? 'bg-amber-800/50 text-amber-100' : ''}`}><Ruler size={16} />{t('imaging.length')}</button>}
                  </div>
                )}
              </div>
              {onOpenReport && activeWorkspaceStudy && (
                <button
                  type="button"
                  onClick={() => onOpenReport(activeWorkspaceStudy.requestId)}
                  title={workspacePanelActionLabel ?? t('interpreter.viewer.menu.openInterpretation')}
                  aria-label={workspacePanelActionLabel ?? t('interpreter.viewer.menu.openInterpretation')}
                  aria-pressed={workspacePanelOpen}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded border border-slate-500 bg-[#303033] px-2 text-xs font-semibold text-slate-100 transition hover:border-amber-500 hover:bg-[#3a3b3e] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                >
                  <FileText size={16} />
                  <span className="hidden sm:inline">{workspacePanelActionLabel ?? t('interpreter.viewer.menu.openInterpretation')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                title={workspaceMode
                  ? t(isFullscreen ? 'interpreter.viewer.menu.exitFullscreenTooltip' : 'interpreter.viewer.menu.fullscreenTooltip')
                  : t(isFullscreen ? 'imaging.exitFullscreen' : 'imaging.fullscreen')}
                aria-label={workspaceMode
                  ? t(isFullscreen ? 'interpreter.viewer.menu.exitFullscreenTooltip' : 'interpreter.viewer.menu.fullscreenTooltip')
                  : t(isFullscreen ? 'imaging.exitFullscreen' : 'imaging.fullscreen')}
                aria-pressed={isFullscreen}
                className="ms-auto inline-flex h-10 w-10 shrink-0 items-center justify-center rounded border border-amber-400 bg-amber-700 text-white shadow-sm transition hover:bg-amber-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
              >
                {isFullscreen ? <Minimize size={22} /> : <Maximize size={22} />}
              </button>
            </div>
          </>
        ) : (
        <div className="flex flex-col gap-1">
          <div className="flex w-full min-w-0 flex-wrap items-center justify-start gap-x-2 gap-y-1 lg:flex-nowrap lg:gap-x-1">
            <div className={toolbarGroupClass} role="group" aria-label="View tools">
              <span className="whitespace-nowrap text-[9px] font-semibold uppercase tracking-wide text-slate-400">View</span>
              <div className="flex items-center gap-0.5">
                {[{ name: 'WindowLevel', icon: SunMedium, label: t('imaging.windowLevel') }, { name: 'Pan', icon: Hand, label: t('imaging.pan') }, { name: 'Zoom', icon: ZoomIn, label: t('imaging.zoom') }, { name: 'Fit', icon: Scan, label: t('imaging.fit'), onClick: handleFit }, { name: 'ActualSize', icon: null, label: t('imaging.actualSize'), onClick: handleActualSize }].map((tool) => {
                  const Icon = tool.icon
                  return <button key={tool.name} type="button" onClick={tool.onClick ?? (() => activateTool(tool.name))} title={tool.label} aria-label={tool.label} aria-pressed={activeTool === tool.name} className={`${toolbarButtonClass} ${activeTool === tool.name ? 'border-violet-400 bg-violet-600 text-white hover:bg-violet-500' : ''}`}>{Icon ? <Icon size={toolbarIconSize} /> : <span className="text-[10px] font-bold">1:1</span>}</button>
                })}
                <button type="button" onClick={handleZoomOut} title={t('imaging.zoomOut')} aria-label={t('imaging.zoomOut')} className={toolbarButtonClass}><Minus size={toolbarIconSize} /></button>
                <button type="button" onClick={handleZoomIn} title={t('imaging.zoomIn')} aria-label={t('imaging.zoomIn')} className={toolbarButtonClass}><Plus size={toolbarIconSize} /></button>
                <button type="button" onClick={resetWindowLevel} title={t('imaging.resetWindowLevel')} aria-label={t('imaging.resetWindowLevel')} className={toolbarButtonClass}><RefreshCw size={toolbarIconSize} /></button>
                <button type="button" onClick={() => void toggleFullscreen()} title={isFullscreen ? t('imaging.exitFullscreen') : t('imaging.fullscreen')} aria-label={isFullscreen ? t('imaging.exitFullscreen') : t('imaging.fullscreen')} className={`${toolbarButtonClass} border-violet-500/80 bg-violet-600/20 text-violet-200 hover:border-violet-400 hover:bg-violet-600 hover:text-white`}>{isFullscreen ? <Minimize size={toolbarIconSize} /> : <Maximize size={toolbarIconSize} />}</button>
              </div>
            </div>
            {(!readOnly || allowLocalAnnotations) && <div className={toolbarGroupClass} role="group" aria-label="Measurement tools">
              <span className="whitespace-nowrap text-[9px] font-semibold uppercase tracking-wide text-slate-400">Measurements</span>
              <div className="flex items-center gap-0.5">
                {availableToolButtons.filter((tool) => tool.optional).map((tool) => {
                  const Icon = tool.icon
                  return <button key={tool.name} type="button" onClick={() => activateTool(tool.name)} title={tool.label} aria-label={tool.label} aria-pressed={activeTool === tool.name} className={`${toolbarButtonClass} ${activeTool === tool.name ? 'border-violet-400 bg-violet-600 text-white hover:bg-violet-500' : ''}`}><Icon size={toolbarIconSize} /></button>
                })}
              </div>
            </div>}
            {!readOnly && <div className={toolbarGroupClass} role="group" aria-label="History tools">
              <span className="whitespace-nowrap text-[9px] font-semibold uppercase tracking-wide text-slate-400">History</span>
              <div className="flex items-center gap-0.5">
                <button type="button" onClick={handleUndo} title={t('imaging.undo')} aria-label={t('imaging.undo')} className={toolbarButtonClass}><Undo2 size={toolbarIconSize} /></button>
                <button type="button" onClick={handleRedo} title={t('imaging.redo')} aria-label={t('imaging.redo')} className={toolbarButtonClass}><Redo2 size={toolbarIconSize} /></button>
                <button type="button" onClick={handleDeleteAnnotation} title={t('imaging.deleteAnnotation')} aria-label={t('imaging.deleteAnnotation')} className={`${toolbarButtonClass} border-red-900 bg-red-950/40 text-red-400 hover:border-red-700 hover:bg-red-950/70 hover:text-red-300`}><Trash2 size={toolbarIconSize} /></button>
                <button type="button" onClick={handleClearAnnotations} title={t('imaging.clearMeasurements')} aria-label={t('imaging.clearMeasurements')} className={`${toolbarButtonClass} border-red-900 bg-red-950/40 text-red-400 hover:border-red-700 hover:bg-red-950/70 hover:text-red-300`}><Eraser size={toolbarIconSize} /></button>
              </div>
            </div>}
          </div>

          <div className="flex w-full min-w-0 flex-wrap items-center justify-start gap-x-2 gap-y-1 lg:flex-nowrap lg:gap-x-1">
            <div className="flex shrink-0 items-center gap-1">
              <span className="whitespace-nowrap text-[9px] font-semibold uppercase tracking-wide text-slate-400">Viewer</span>
              <div className="flex items-center gap-0.5 rounded-md border border-slate-700 bg-slate-900 p-0.5" role="group" aria-label={t('imaging.layout')}>
                <LayoutGrid size={14} className="mx-1 text-slate-400" />
                {(['1x1', '1x2', '2x1', '2x2'] as const).map((option) => <button key={option} type="button" onClick={() => setLayout(option)} aria-pressed={layout === option} aria-label={t(`interpreter.viewer.layout.${option}`)} title={t(`interpreter.viewer.layout.${option}`)} className={`h-7 min-w-8 rounded px-1.5 text-[11px] font-semibold ${layout === option ? 'bg-violet-600 text-white' : 'text-slate-300 hover:bg-slate-800'}`}>{option.replace('x', ':')}</button>)}
              </div>
              <button type="button" onClick={resetView} title={t('imaging.reset')} aria-label={t('imaging.reset')} className={toolbarButtonClass}><RefreshCw size={toolbarIconSize} /></button>
            </div>
            <div className={toolbarGroupClass} role="group" aria-label="Transform tools">
              <span className="whitespace-nowrap text-[9px] font-semibold uppercase tracking-wide text-slate-400">Transform</span>
              <div className="flex items-center gap-0.5">
                {[{ icon: RotateCcw, label: t('imaging.rotateLeft'), onClick: () => rotate(-90) }, { icon: RotateCw, label: t('imaging.rotateRight'), onClick: () => rotate(90) }, { icon: FlipHorizontal2, label: t('imaging.flipHorizontal'), onClick: () => flip('horizontal') }, { icon: FlipVertical2, label: t('imaging.flipVertical'), onClick: () => flip('vertical') }, { icon: Contrast, label: t('imaging.invert'), onClick: toggleInvert }].map((tool) => <button key={tool.label} type="button" onClick={tool.onClick} title={tool.label} aria-label={tool.label} className={toolbarButtonClass}><tool.icon size={toolbarIconSize} /></button>)}
              </div>
            </div>
            {(!readOnly || allowLocalAnnotations) && <div className={toolbarGroupClass} role="group" aria-label="Side marker tools">
              <span className="whitespace-nowrap text-[9px] font-semibold uppercase tracking-wide text-slate-400">{t('imaging.sideMarkers')}</span>
              <div className="flex items-center gap-0.5">
                {sideMarkerLabels.map((label) => {
                  const toolName = `${label}Marker`
                  return <button key={toolName} type="button" onClick={() => { setActiveSideMarker(label); activateTool(toolName) }} title={t('imaging.placeSideMarker', { marker: label })} aria-label={t('imaging.placeSideMarker', { marker: label })} aria-pressed={activeSideMarker === label} className={`${toolbarButtonClass} px-1 text-xs font-bold ${activeSideMarker === label ? 'border-violet-400 bg-violet-600 text-white hover:bg-violet-500' : ''}`}>{label}</button>
                })}
                {readOnly && deleteMarkerAnnotation && <button type="button" onClick={handleDeleteAnnotation} disabled={isSelectedAnnotationDeleting || deletingAllMeasurements} title={isSelectedAnnotationDeleting ? t('interpreter.viewer.deleting') : t('imaging.deleteAnnotation')} aria-label={isSelectedAnnotationDeleting ? t('interpreter.viewer.deleting') : t('imaging.deleteAnnotation')} className={`${toolbarButtonClass} border-red-900 bg-red-950/40 text-red-400 hover:border-red-700 hover:bg-red-950/70 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40`}>{isSelectedAnnotationDeleting ? <Loader2 className="animate-spin" size={toolbarIconSize} /> : <Trash2 size={toolbarIconSize} />}</button>}
              </div>
            </div>}
          </div>
        </div>
        )}
      </header>

      <div
        className={`grid min-h-0 flex-1 grid-cols-1 ${mainViewerGridClass}`}
        dir={workspaceMode ? 'ltr' : undefined}
        style={workspaceMode ? { gridTemplateColumns: workspaceGridTemplateColumns } : undefined}
      >
        <aside
          dir={workspaceMode ? i18n.dir() : undefined}
          className={workspaceMode
            ? 'flex min-h-0 min-w-0 flex-col border-r border-[#b8b6aa] bg-[#4B4A3F]'
            : 'order-2 flex max-h-40 min-h-0 flex-col border-b border-slate-800 bg-black lg:order-1 lg:max-h-none lg:border-b-0 lg:border-r'}
          style={{ backgroundColor: workspaceMode ? '#4B4A3F' : '#000000' }}
        >
          {workspaceMode ? (
            <>
              <div className="border-b border-[#b8b6aa] p-2">
                <label className="block text-[10px] font-semibold text-slate-400">
                  {t('interpreter.viewer.selectPatient')}
                  <select
                    value={activeWorkspacePatient?.patientId ?? ''}
                    onChange={(event) => {
                      const patient = workspacePatients.find((item) => item.patientId === event.target.value)
                      const currentStudy = patient?.studies[0]
                      if (currentStudy) selectWorkspaceStudy(currentStudy.requestId)
                    }}
                    className="mt-1 h-9 w-full rounded border border-slate-700 bg-[#17191c] px-2 text-xs font-medium text-white outline-none focus:border-amber-600"
                    aria-label={t('interpreter.viewer.selectPatient')}
                  >
                    {workspacePatients.map((patient) => (
                      <option key={patient.patientId} value={patient.patientId}>{patient.patientName}</option>
                    ))}
                  </select>
                </label>
                {workspaceLoadError && (
                  <div role="alert" className="mt-2 rounded border border-red-900/70 bg-red-950/30 p-2 text-[10px] text-red-200">
                    <p>{t('interpreter.viewer.examinationsLoadFailed')}</p>
                    <div className="mt-2 flex gap-2">
                      <button type="button" onClick={onRetryWorkspaceLoad} className="rounded border border-red-800 px-2 py-1 hover:bg-red-900/50">{t('interpreter.viewer.tryAgain')}</button>
                      <button type="button" onClick={() => onBackToExaminations ? onBackToExaminations() : navigate('/interpreter/requests')} className="rounded border border-slate-700 px-2 py-1 text-slate-200 hover:bg-slate-800">{t('interpreter.viewer.backToExaminations')}</button>
                    </div>
                  </div>
                )}
              </div>
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="border-b border-[#b8b6aa] px-3 py-2 text-xs font-semibold text-slate-300">
                  {t('interpreter.viewer.imagesAndClips')}
                  <span className="ms-2 text-[10px] font-normal text-white">{workspaceImages.length}</span>
                </div>
                <div
                  ref={workspaceImageListRef}
                  className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden overscroll-contain p-2"
                >
                  {workspaceImages.map(({ target, seriesIndex, instanceIndex }) => {
                    const thumbnailKey = `workspace-${target.id}`
                    const isSelected = activeState.seriesIndex === seriesIndex && activeState.instanceIndex === instanceIndex
                    return (
                      <button
                        key={target.id}
                        type="button"
                        draggable
                        aria-label={t('imaging.imageXOfY', { current: instanceIndex + 1, total: series[seriesIndex].instances.length })}
                        aria-pressed={isSelected}
                        onClick={() => selectWorkspaceInstance(seriesIndex, instanceIndex)}
                        onDragStart={(event) => {
                          event.dataTransfer.setData('application/x-clienta-dicom-image', JSON.stringify({ seriesIndex, instanceIndex }))
                          event.dataTransfer.effectAllowed = 'copy'
                        }}
                        onMouseEnter={() => void trackViewerTask(loadWorkspaceImageThumbnail(target))}
                        onFocus={() => void trackViewerTask(loadWorkspaceImageThumbnail(target))}
                        className={`relative flex min-w-[100px] shrink-0 flex-col gap-1 rounded border bg-[#2b2d30] p-1 text-start transition lg:min-w-0 ${
                          isSelected ? 'border-amber-600/80' : 'border-slate-700 hover:border-slate-500'
                        }`}
                      >
                        <div ref={(element) => registerThumbnailElement(`thumbnail-${thumbnailKey}`, element)} className="relative aspect-[4/3] w-full overflow-hidden rounded bg-black">
                          {(thumbnailStates[thumbnailKey] === 'error' || !thumbnailStates[thumbnailKey]) && <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950/80"><FileImage className="h-5 w-5 text-slate-500" /></div>}
                          {thumbnailStates[thumbnailKey] === 'loading' && <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950/80"><Loader2 className="h-4 w-4 animate-spin text-slate-400" /></div>}
                          {(thumbnailFrameCounts[thumbnailKey] ?? 1) > 1 && <span className="absolute bottom-1 end-1 z-10 rounded bg-black/75 p-1 text-white"><Play className="h-3 w-3 fill-current" /></span>}
                        </div>
                        <span className="truncate text-[10px] font-semibold text-slate-200">{series[seriesIndex].seriesDescription || t('imaging.seriesX', { number: seriesIndex + 1 })}</span>
                        <span className="text-[10px] text-slate-400">{t('imaging.image')} {instanceIndex + 1}</span>
                      </button>
                    )
                  })}
                  {workspaceImages.length === 0 && <p className="p-3 text-center text-xs text-slate-500">{t('interpreter.viewer.noImages')}</p>}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2"><span className="text-xs font-semibold uppercase tracking-wide text-slate-300">Series</span><span className="text-[10px] text-slate-500">{series.length}</span></div>
              <div className="flex gap-2 overflow-x-auto p-2 lg:flex-col lg:overflow-y-auto">
                {series.map((targetSeries, index) => <button
                  key={targetSeries.id}
                  type="button"
                  onClick={() => {
                    if ((viewportAssignments[activeViewportIndex] ?? selectedSeriesIndex) === index) return
                    stopCine()
                    abortActiveLoadScope()
                    viewportGenerationRef.current[activeViewportIndex] += 1
                    viewportNavigationGenerationRef.current[activeViewportIndex] += 1
                    thumbnailGenerationRef.current += 1
                    thumbnailLoadsEnabledRef.current = false
                    setViewportAssignments((current) => current.map((value, viewportIndex) => viewportIndex === activeViewportIndex ? index : value))
                    if (activeViewportIndex === 0) onSeriesChange?.(index)
                  }}
                  onMouseEnter={() => void trackViewerTask(loadSeriesThumbnail(targetSeries))}
                  onFocus={() => void trackViewerTask(loadSeriesThumbnail(targetSeries))}
                  aria-pressed={activeSeriesIndex === index}
                  className={`flex min-w-[100px] shrink-0 flex-col gap-1 rounded border bg-slate-900 p-1 text-left transition lg:min-w-0 ${selectedSeriesIndex === index ? 'border-violet-500 ring-1 ring-violet-500/40' : 'border-slate-800 hover:border-violet-400'}`}
                >
                  <div ref={(element) => registerThumbnailElement(`thumbnail-${targetSeries.id}`, element)} className="relative aspect-[4/3] w-full overflow-hidden rounded bg-black" aria-label={t('imaging.seriesX', { number: targetSeries.seriesNumber ?? index + 1 })}>
                    {thumbnailStates[targetSeries.id] === 'loading' && <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 bg-slate-950/90 p-2 text-center text-[10px] text-slate-400"><Loader2 className="h-4 w-4 animate-spin text-slate-500" />טוען תצוגה מקדימה</div>}
                    {(thumbnailStates[targetSeries.id] === 'unavailable' || thumbnailStates[targetSeries.id] === 'error' || !thumbnailStates[targetSeries.id]) && <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 bg-slate-950/95 p-2 text-center text-[10px] text-slate-400"><FileImage className="h-5 w-5 text-slate-500" />תצוגה מקדימה לא זמינה</div>}
                  </div>
                  <span className="truncate text-[10px] font-semibold text-slate-200">{targetSeries.seriesNumber ?? index + 1}. {targetSeries.seriesDescription || t('imaging.seriesX', { number: index + 1 })}</span>
                  <span className="text-[10px] text-slate-400">{targetSeries.instances.length} {t('imaging.instance')}</span>
                </button>)}
              </div>
            </>
          )}
        </aside>

        <main
          ref={diagnosticAreaRef}
          dir={workspaceMode ? i18n.dir() : undefined}
          className={workspaceMode ? 'flex min-h-0 min-w-0 flex-col' : 'order-1 flex min-h-0 min-w-0 flex-col lg:order-2'}
          style={{ backgroundColor: workspaceMode ? '#4B4A3F' : '#000000' }}
        >
          {workspaceMode && activeWorkspaceStudies.length > 1 && (
            <div role="tablist" aria-label={t('interpreter.viewer.examinationsForPatient')} className="flex shrink-0 gap-1 overflow-x-auto border-b border-[#b8b6aa] bg-[#4B4A3F] px-2 py-1.5">
              {activeWorkspaceStudies.map((workspaceStudy, index) => {
                const isActive = workspaceStudy.requestId === activeWorkspaceStudy?.requestId
                return (
                  <button
                    key={workspaceStudy.requestId}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => selectWorkspaceStudy(workspaceStudy.requestId)}
                    className={`shrink-0 rounded border px-3 py-1.5 text-start text-xs transition ${
                      isActive
                        ? 'border-amber-600/80 bg-amber-800/35 text-amber-100'
                        : 'border-slate-700 bg-[#2b2d30] text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {index === 0 ? t('interpreter.viewer.currentExamination') : t('interpreter.viewer.previousExamination')}
                    <span className="ms-2 text-[10px] text-slate-400">{formatWorkspaceStudyDate(workspaceStudy.scheduledStartTime)}</span>
                  </button>
                )
              })}
            </div>
          )}
          <div className="relative min-h-0 min-w-0 flex-1" style={{ backgroundColor: workspaceMode ? '#4B4A3F' : '#000000' }}>
            <div className={`grid h-full ${gridClass}`} style={{ backgroundColor: workspaceMode ? '#4B4A3F' : '#000000', gap: workspaceMode && layout !== '1x1' ? '4px' : '0px' }}>
              {Array.from({ length: viewportCount }, (_, index) => {
                const assignedSeriesIndex = viewportStates[index]?.seriesIndex ?? viewportAssignments[index] ?? 0
                const assignedSeries = series[assignedSeriesIndex]
                const workspaceStudy = workspaceMode ? getWorkspaceStudyForSeries(assignedSeriesIndex) : null
                return <div
                  key={index}
                  ref={viewportRefCallbacks[index]}
                  onClick={() => changeActiveViewport(index)}
                  onDragOver={(event) => {
                    if (workspaceMode) event.preventDefault()
                  }}
                  onDrop={(event) => {
                    if (!workspaceMode) return
                    event.preventDefault()
                    const payload = event.dataTransfer.getData('application/x-clienta-dicom-image')
                    if (!payload) return
                    try {
                      const selection = JSON.parse(payload) as { seriesIndex?: unknown; instanceIndex?: unknown }
                      if (typeof selection.seriesIndex === 'number' && typeof selection.instanceIndex === 'number') {
                        selectWorkspaceInstance(selection.seriesIndex, selection.instanceIndex, index)
                      }
                    } catch (error) {
                      console.warn('[DicomViewer] ignored invalid image drag payload', error)
                    }
                  }}
                  className={`relative min-h-0 overflow-hidden ${workspaceMode ? `border ${activeViewportIndex === index ? 'border-amber-400' : 'border-[#b8b6aa]'}` : activeViewportIndex === index ? 'ring-2 ring-inset ring-violet-500' : ''}`}
                  style={{ backgroundColor: '#000000' }}
                >
                {showMetadata && <div className="pointer-events-none absolute left-3 top-3 z-10 max-w-[90%] rounded bg-black/65 px-2 py-1 text-[11px] leading-4 text-white">
                  {workspaceMode && workspaceStudy ? (
                    <>
                      <div className="font-semibold">{workspaceStudy.patientName}</div>
                      <div>{workspaceStudy.accessionNumber} · {workspaceStudy.modality}</div>
                      <div>{formatWorkspaceStudyDate(workspaceStudy.scheduledStartTime)}</div>
                    </>
                  ) : <div>{study?.accessionNumber || t('imaging.study')}</div>}
                  <div>{assignedSeries?.seriesDescription || t('imaging.seriesX', { number: assignedSeriesIndex + 1 })}</div>
                  <div>{t('imaging.instance')} {(viewportStates[index]?.instanceIndex ?? 0) + 1}</div>
                </div>}
                {index === activeViewportIndex && <span className={`pointer-events-none absolute bottom-2 end-2 z-10 rounded px-2 py-1 text-[10px] font-semibold text-white ${workspaceMode ? 'bg-amber-800/80' : 'bg-violet-600/90'}`}>{t('interpreter.viewer.activeWindow')}</span>}
                {viewportStates[index]?.showLoadingOverlay && (
                  <div
                    role="status"
                    aria-live="polite"
                    className={`absolute inset-0 z-10 flex items-center justify-center p-4 text-sm ${workspaceMode ? 'bg-black/75 text-white' : 'bg-slate-100/80 text-slate-600'}`}
                  >
                    {workspaceMode
                      ? <span className="flex flex-col items-center gap-3 text-center"><Loader2 className="h-8 w-8 animate-spin text-amber-400" />{t('interpreter.viewer.preparingExamination')}</span>
                      : t('imaging.loadingImage')}
                  </div>
                )}
                {viewportStates[index]?.status === 'error' && (
                  workspaceMode
                    ? <div role="alert" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-slate-950/95 p-4 text-center text-sm text-red-200">
                      <p>{t('interpreter.viewer.imageLoadFailed')}</p>
                      <div className="flex flex-wrap justify-center gap-2">
                        <button type="button" onClick={() => setWorkspaceRetryKey((current) => current + 1)} className="rounded border border-amber-700 bg-amber-900/40 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-800/60">{t('interpreter.viewer.tryAgain')}</button>
                        <button type="button" onClick={() => onBackToExaminations ? onBackToExaminations() : navigate('/interpreter/requests')} className="rounded border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:bg-slate-700">{t('interpreter.viewer.backToExaminations')}</button>
                      </div>
                    </div>
                    : <div className="absolute inset-0 z-10 flex items-center justify-center bg-red-50/90 p-4 text-center text-sm text-red-700">{viewportStates[index]?.errorMessage || t('imaging.unableToLoadImage')}</div>
                )}
                {index > 0 && series.length > 0 && <select value={viewportAssignments[index] ?? selectedSeriesIndex} onChange={(event) => {
                  const seriesIndex = Number(event.target.value)
                  changeActiveViewport(index)
                  if (workspaceMode) {
                    selectWorkspaceInstance(seriesIndex, 0, index)
                    return
                  }
                  stopCine()
                  abortActiveLoadScope()
                  viewportGenerationRef.current[index] += 1
                  viewportNavigationGenerationRef.current[index] += 1
                  thumbnailGenerationRef.current += 1
                  thumbnailLoadsEnabledRef.current = false
                  setViewportAssignments((current) => { const next = [...current]; next[index] = seriesIndex; return next })
                }} onClick={(event) => event.stopPropagation()} className="absolute bottom-2 left-2 z-10 max-w-[calc(100%-1rem)] rounded border border-white/40 bg-black/70 px-2 py-1 text-xs text-white" aria-label={t('imaging.assignSeries')}>{series.map((targetSeries, seriesIndex) => {
                  const targetStudy = workspaceMode ? getWorkspaceStudyForSeries(seriesIndex) : null
                  return <option key={targetSeries.id} value={seriesIndex}>{targetStudy ? `${targetStudy.patientName} · ${targetStudy.accessionNumber} · ` : ''}{targetSeries.seriesDescription || t('imaging.seriesX', { number: seriesIndex + 1 })}</option>
                })}</select>}
              </div>
              })}
            </div>
          </div>
          <div
            className={`flex min-h-14 flex-wrap items-center gap-2 border-t px-3 py-2 text-white ${workspaceMode ? 'border-[#b8b6aa] bg-[#4B4A3F]' : 'border-slate-800 bg-black'}`}
            style={{ backgroundColor: workspaceMode ? '#4B4A3F' : '#000000' }}
          >
            <button type="button" onClick={handlePrevious} disabled={!canNavigateFromState(activeState, activeViewportIndex) || activeState.instanceIndex <= 0} title={t('imaging.previous')} aria-label={t('imaging.previous')} className={bottomControlButtonClass}><ChevronLeft size={bottomControlIconSize} /></button>
            <span className="min-w-20 text-center text-xs text-slate-400">{instanceIndex} / {totalInstances}</span>
            <button type="button" onClick={handleNext} disabled={!canNavigateFromState(activeState, activeViewportIndex) || activeState.instanceIndex >= activeInstances.length - 1} title={t('imaging.next')} aria-label={t('imaging.next')} className={bottomControlButtonClass}><ChevronRight size={bottomControlIconSize} /></button>
            {isMultiFrame && numberOfFrames > 1 && <>
              <button type="button" onClick={handlePreviousFrame} disabled={currentFrameIndex === 0} title={t('imaging.previousFrame')} aria-label={t('imaging.previousFrame')} className={bottomControlButtonClass}><ChevronLeft size={bottomControlIconSize} /></button>
              <button type="button" onClick={cinePlaying ? handlePauseCine : handlePlayCine} title={cinePlaying ? t('imaging.pause') : t('imaging.play')} aria-label={cinePlaying ? t('imaging.pause') : t('imaging.play')} className={`${bottomControlButtonClass} ${workspaceMode ? 'border-amber-700 bg-amber-800/70 text-white hover:border-amber-600 hover:bg-amber-700' : 'border-violet-500 bg-violet-600 text-white hover:border-violet-400 hover:bg-violet-500'}`}>
                {cinePlaying ? <Pause size={isFullscreen ? 20 : 18} /> : <Play size={isFullscreen ? 20 : 18} />}
              </button>
              <button type="button" onClick={handleNextFrame} disabled={currentFrameIndex >= numberOfFrames - 1} title={t('imaging.nextFrame')} aria-label={t('imaging.nextFrame')} className={bottomControlButtonClass}><ChevronRight size={bottomControlIconSize} /></button>
              <span className="text-xs text-slate-400">{currentFrameIndex + 1} / {numberOfFrames}</span>
              <input type="range" min="0" max={numberOfFrames - 1} value={currentFrameIndex} onChange={(event) => { stopCine(); updateState(activeViewportIndex, { currentFrameIndex: Number(event.target.value) }) }} aria-label={t('imaging.frame')} className={`min-w-[120px] flex-1 ${workspaceMode ? 'accent-amber-500' : 'accent-violet-500'}`} />
              <label className="flex items-center gap-1 text-[10px] text-white">FPS<select value={cineFps} onChange={(event) => setCineFps(Number(event.target.value))} className="rounded border border-slate-700 bg-slate-900 px-1 py-1 text-xs text-white">{[5, 10, 15, 20, 25, 30].map((fps) => <option key={fps} value={fps}>{fps}</option>)}</select></label>
            </>}
          </div>
        </main>

        {workspaceMode && workspacePanelContent != null && (
          <aside
            dir={i18n.dir()}
            data-report-editor="true"
            className={workspacePanelVisible
              ? 'flex min-h-0 min-w-0 flex-col overflow-y-auto border-s border-[#b8b6aa] bg-[#4B4A3F]'
              : 'hidden'}
            style={{ backgroundColor: '#4B4A3F' }}
          >
            {workspacePanelContent}
          </aside>
        )}

        {workspaceMode ? (
          <aside
            dir="ltr"
            className="flex min-h-0 min-w-0 flex-row-reverse overflow-hidden border-l border-[#b8b6aa] bg-[#4B4A3F]"
            style={{ backgroundColor: '#4B4A3F', gridColumn: activeViewerTab ? 'span 2' : undefined }}
          >
            <nav dir="ltr" aria-label={t('interpreter.viewer.tools')} className="flex w-[42px] shrink-0 flex-col border-l border-[#b8b6aa] bg-[#403d34]">
              {workspaceTabs.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={activeViewerTab === id}
                  aria-expanded={activeViewerTab === id}
                  aria-label={label}
                  title={label}
                  onClick={() => setActiveViewerTab((current) => current === id ? null : id)}
                  className={`flex min-h-14 flex-1 flex-col items-center justify-center gap-1 border border-[#b8b6aa] border-l-2 bg-[#403d34] px-0.5 text-[9px] font-medium transition ${
                    activeViewerTab === id ? 'border-l-amber-500 bg-[#554a38] text-amber-50' : 'border-l-transparent text-slate-300 hover:bg-[#4a463d] hover:text-white'
                  }`}
                >
                  <Icon size={16} />
                  <span className="whitespace-nowrap text-center leading-3 [writing-mode:vertical-rl]">{label}</span>
                </button>
              ))}
            </nav>
            {activeViewerTab && <div dir={i18n.dir()} className="min-w-0 flex-1 overflow-y-auto bg-[#4B4A3F] p-2">
              {activeViewerTab === 'display' && (
                <div className="space-y-3">
                  <h2 className="text-xs font-semibold text-slate-100">{t('interpreter.viewer.display')}</h2>
                  <div className="grid grid-cols-2 gap-1">
                    {(['1x1', '1x2', '2x1', '2x2'] as const).map((option) => (
                      <button key={option} type="button" onClick={() => setLayout(option)} aria-pressed={layout === option} title={t(`interpreter.viewer.layout.${option}`)} className={`rounded border px-2 py-2 text-xs font-semibold ${layout === option ? 'border-amber-600 bg-amber-800/70 text-white' : 'border-slate-700 bg-[#2b2d30] text-slate-300 hover:bg-slate-800'}`}>
                        <span className="block">{option.replace('x', ' : ')}</span>
                        <span className="mt-1 block text-[9px] font-normal">{t(`interpreter.viewer.layout.${option}`)}</span>
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 rounded border border-slate-800 bg-slate-900 px-2 py-2 text-xs text-slate-300">
                    <input type="checkbox" checked={showMetadata} onChange={(event) => setShowMetadata(event.target.checked)} className="accent-amber-500" />
                    {t('interpreter.viewer.dicomMetadata')}
                  </label>
                  <button type="button" onClick={handleFit} className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800">{t('imaging.fit')}</button>
                </div>
              )}
              {activeViewerTab === 'imageTools' && (
                <div className="space-y-3">
                  <h2 className="text-xs font-semibold text-slate-100">{t('interpreter.viewer.imageTools')}</h2>
                  <div className="grid grid-cols-3 gap-1">
                    {availableToolButtons.filter((tool) => ['WindowLevel', 'Pan', 'Zoom'].includes(tool.name)).map((tool) => {
                      const Icon = tool.icon
                      return <button key={tool.name} type="button" onClick={() => activateTool(tool.name)} aria-label={tool.label} aria-pressed={activeTool === tool.name} title={tool.label} className={`flex flex-col items-center gap-1 rounded border p-2 text-[10px] ${activeTool === tool.name ? 'border-amber-600 bg-amber-800/70 text-white' : 'border-slate-700 bg-[#2b2d30] text-slate-300 hover:bg-slate-800'}`}><Icon size={16} />{tool.label}</button>
                    })}
                    <button type="button" onClick={handleZoomIn} title={t('imaging.zoomIn')} aria-label={t('imaging.zoomIn')} className="rounded border border-slate-700 bg-[#2b2d30] p-2 text-slate-300 hover:bg-slate-800"><Plus size={16} /></button>
                    <button type="button" onClick={handleZoomOut} title={t('imaging.zoomOut')} aria-label={t('imaging.zoomOut')} className="rounded border border-slate-700 bg-[#2b2d30] p-2 text-slate-300 hover:bg-slate-800"><Minus size={16} /></button>
                    <button type="button" onClick={resetWindowLevel} title={t('imaging.resetWindowLevel')} aria-label={t('imaging.resetWindowLevel')} className="rounded border border-slate-700 bg-[#2b2d30] p-2 text-slate-300 hover:bg-slate-800"><RefreshCw size={16} /></button>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    {[
                      { icon: RotateCcw, label: t('imaging.rotateLeft'), onClick: () => rotate(-90) },
                      { icon: RotateCw, label: t('imaging.rotateRight'), onClick: () => rotate(90) },
                      { icon: FlipHorizontal2, label: t('imaging.flipHorizontal'), onClick: () => flip('horizontal') },
                      { icon: FlipVertical2, label: t('imaging.flipVertical'), onClick: () => flip('vertical') },
                      { icon: Contrast, label: t('imaging.invert'), onClick: toggleInvert },
                    ].map(({ icon: Icon, label, onClick }) => (
                      <button key={label} type="button" onClick={onClick} title={label} aria-label={label} className="flex items-center gap-2 rounded border border-slate-700 bg-[#2b2d30] px-2 py-2 text-start text-[10px] text-slate-300 hover:bg-slate-800"><Icon size={15} />{label}</button>
                    ))}
                  </div>
                </div>
              )}
              {activeViewerTab === 'measurement' && (
                <div className="flex min-h-full flex-col">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                    <div><h2 className="text-xs font-semibold text-slate-100">{t('interpreter.viewer.measurement')}</h2><span className="text-[10px] text-white">{annotationPanelAnnotations.length} · {activeWorkspaceStudy?.accessionNumber}</span></div>
                    {allowLocalAnnotations && <button type="button" onClick={handleClearLocalAnnotations} title={t('imaging.clearMeasurements')} aria-label={t('imaging.clearMeasurements')} className="rounded border border-slate-700 bg-[#2b2d30] p-1.5 text-slate-400 hover:bg-slate-800"><Eraser size={14} /></button>}
                  </div>
                  {readOnly && <div className="grid gap-1 border-b border-slate-800 py-2">
                    {(deleteMarkerAnnotation || allowLocalAnnotations) && <button
                      type="button"
                      onClick={() => {
                        if (selectedSideMarkerUidForDeletion) {
                          handleDeleteAnnotations([selectedSideMarkerUidForDeletion])
                        }
                      }}
                      disabled={!selectedSideMarkerUidForDeletion || isSelectedAnnotationDeleting || deletingAllMeasurements}
                      title={isSelectedAnnotationDeleting ? t('interpreter.viewer.deleting') : t('interpreter.viewer.deleteSelectedMarker')}
                      aria-label={isSelectedAnnotationDeleting ? t('interpreter.viewer.deleting') : t('interpreter.viewer.deleteSelectedMarker')}
                      className="inline-flex min-h-8 items-center gap-2 rounded border border-red-900/70 bg-red-950/30 px-2 text-start text-[11px] text-red-200 hover:border-red-700 hover:bg-red-950/60 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {isSelectedAnnotationDeleting ? <Loader2 className="animate-spin" size={14} /> : <Trash2 size={14} />}
                      {isSelectedAnnotationDeleting ? t('interpreter.viewer.deleting') : t('interpreter.viewer.deleteSelectedMarker')}
                    </button>}
                    <button type="button" onClick={handleDeleteAnnotation} disabled={!hasSelectedMeasurementForDeletion || isSelectedAnnotationDeleting || deletingAllMeasurements} title={isSelectedAnnotationDeleting ? t('interpreter.viewer.deleting') : t('interpreter.viewer.deleteSelectedMeasurement')} className="inline-flex min-h-8 items-center gap-2 rounded border border-slate-700 bg-[#2b2d30] px-2 text-start text-[11px] text-slate-200 hover:border-amber-700 hover:bg-[#36312a] disabled:cursor-not-allowed disabled:opacity-40">{isSelectedAnnotationDeleting ? <Loader2 className="animate-spin" size={14} /> : <Trash2 size={14} />}{isSelectedAnnotationDeleting ? t('interpreter.viewer.deleting') : t('interpreter.viewer.deleteSelectedMeasurement')}</button>
                    <button type="button" onClick={handleDeleteAllMeasurements} disabled={!deleteAllMeasurementAnnotations || !annotationRequestId || deletingAllMeasurements || deletingAnnotationUids.size > 0} title={deletingAllMeasurements ? t('interpreter.viewer.deleting') : t('interpreter.viewer.deleteAllMeasurements')} className="inline-flex min-h-8 items-center gap-2 rounded border border-red-900/70 bg-red-950/30 px-2 text-start text-[11px] text-red-200 hover:border-red-700 hover:bg-red-950/60 disabled:cursor-not-allowed disabled:opacity-40">{deletingAllMeasurements ? <Loader2 className="animate-spin" size={14} /> : <Eraser size={14} />}{deletingAllMeasurements ? t('interpreter.viewer.deleting') : t('interpreter.viewer.deleteAllMeasurements')}</button>
                  </div>}
                  <div className="grid grid-cols-3 gap-1 border-b border-slate-800 py-2">
                    <button
                      type="button"
                      onClick={() => activateTool('Selection')}
                      aria-label={t('interpreter.viewer.selectAnnotation')}
                      aria-pressed={activeTool === 'Selection'}
                      title={t('interpreter.viewer.selectAnnotation')}
                      className={`flex h-8 items-center justify-center gap-1 rounded border text-[10px] ${activeTool === 'Selection' ? 'border-amber-600 bg-amber-800/70 text-white' : 'border-slate-700 bg-[#2b2d30] text-slate-300 hover:bg-slate-800'}`}
                    >
                      <MousePointer size={15} />
                      {t('interpreter.viewer.selectAnnotation')}
                    </button>
                    {availableToolButtons.filter((tool) => tool.optional).map((tool) => {
                      const Icon = tool.icon
                      return <button key={tool.name} type="button" onClick={() => activateTool(tool.name)} disabled={!canUseMeasurementTools} aria-label={tool.label} aria-pressed={activeTool === tool.name} title={tool.label} className={`flex h-8 w-8 items-center justify-center rounded border disabled:cursor-not-allowed disabled:opacity-40 ${activeTool === tool.name ? 'border-amber-600 bg-amber-800/70 text-white' : 'border-slate-700 bg-[#2b2d30] text-slate-300 hover:bg-slate-800'}`}><Icon size={15} /></button>
                    })}
                    {sideMarkerLabels.map((label) => {
                      const toolName = `${label}Marker`
                      return <button key={toolName} type="button" onClick={() => { setActiveSideMarker(label); activateTool(toolName) }} disabled={!canUseMeasurementTools} aria-pressed={activeSideMarker === label} aria-label={t('imaging.placeSideMarker', { marker: label })} title={t('imaging.placeSideMarker', { marker: label })} className={`h-8 min-w-8 rounded border px-1 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-40 ${activeSideMarker === label ? 'border-amber-600 bg-amber-800/70 text-white' : 'border-slate-700 bg-[#2b2d30] text-slate-300 hover:bg-slate-800'}`}>{label}</button>
                    })}
                  </div>
                  <input value={annotationPanelQuery} onChange={(event) => setAnnotationPanelQuery(event.target.value)} placeholder={t('interpreter.viewer.searchMeasurements')} className="my-2 h-8 w-full rounded border border-slate-700 bg-slate-950 px-2 text-xs text-white placeholder:text-white outline-none focus:border-amber-600" />
                  <div className="mb-2 flex gap-1">
                    {([['all', t('interpreter.viewer.all')], ['measurements', t('interpreter.viewer.measurement')], ['markers', t('interpreter.viewer.markers')]] as const).map(([tab, label]) => (
                      <button key={tab} type="button" onClick={() => setAnnotationPanelTab(tab)} className={`flex-1 rounded px-1 py-1.5 text-[10px] font-semibold text-white ${annotationPanelTab === tab ? 'bg-amber-700/20' : 'hover:bg-slate-800'}`}>{label}</button>
                    ))}
                  </div>
                  <div className="min-h-0 flex-1">
                    {annotationPanelAnnotations.length === 0 && <div className="p-4 text-center text-xs text-slate-500">{t('interpreter.viewer.noMeasurements')}</div>}
                    {renderMeasurementEntries()}
                  </div>
                </div>
              )}
            </div>}
          </aside>
        ) : ((!readOnly || canViewAnnotations) && <aside className={`order-3 flex min-h-[320px] min-w-0 flex-col border-t border-slate-800 bg-black transition-all duration-200 lg:border-l lg:border-t-0 ${isAnnotationsExpanded ? 'lg:w-auto' : 'lg:w-[72px]'}`} style={{ backgroundColor: '#000000' }}>
          {isAnnotationsExpanded ? (
            <>
              <div className="flex items-center justify-between border-b border-slate-800 px-3 py-3"><div><h2 className="text-sm font-semibold text-slate-100">Measurements &amp; Annotations</h2><span className="text-[11px] text-slate-500">{annotationPanelAnnotations.length} visible</span></div><div className="flex items-center gap-2"><button type="button" onClick={() => setIsAnnotationsExpanded(false)} title="Collapse annotations" className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-white"><ChevronRight size={14} /></button>{!readOnly ? <button type="button" onClick={handleClearAnnotations} title={t('imaging.clearMeasurements')} className="inline-flex h-7 w-7 items-center justify-center rounded border border-red-900 bg-red-950/40 text-red-400 hover:bg-red-950/70 hover:text-red-300"><Trash2 size={14} /></button> : allowLocalAnnotations && <button type="button" onClick={handleClearLocalAnnotations} title="Clear local measurements" className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-white"><Eraser size={14} /></button>}</div></div>
              <div className="border-b border-slate-800 p-2"><input value={annotationPanelQuery} onChange={(event) => setAnnotationPanelQuery(event.target.value)} placeholder="Search annotations..." className="h-8 w-full rounded border border-slate-700 bg-slate-950 px-2 text-xs text-slate-200 placeholder:text-slate-600 outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500/30" /><div className="mt-2 flex gap-1">{([['all', 'All'], ['measurements', 'Measurements'], ['text', 'Text']] as const).map(([tab, label]) => <button key={tab} type="button" onClick={() => setAnnotationPanelTab(tab)} className={`flex-1 rounded px-1 py-1.5 text-[10px] font-semibold ${annotationPanelTab === tab ? 'bg-violet-600/20 text-violet-300' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`}>{label}</button>)}</div></div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {annotationPanelAnnotations.length === 0 && <div className="p-4 text-center text-xs text-slate-500">No annotations</div>}
                {annotationPanelAnnotations.map((annotation: any) => { const uid = annotation.annotationUID; const selected = isPanelAnnotationSelected(uid); const isLocal = localAnnotationUidsRef.current.has(uid); const label = annotation.data?.label || annotation.metadata?.toolName || 'Annotation'; const stats = Object.values(annotation.data?.cachedStats ?? {})[0] as any; const measurement = stats?.length ?? stats?.area ?? stats?.mean; return <div key={uid} className={`border-b border-slate-800/50 border-l-2 p-3 ${selected ? 'border-l-violet-500 bg-violet-950/20' : 'border-l-transparent'}`}><button type="button" onClick={() => selectAnnotationFromPanel(uid)} className="w-full text-left"><div className="flex items-center justify-between gap-2"><span className="truncate text-xs font-semibold text-slate-200">{label}</span><span className="shrink-0 text-[10px] text-slate-500">{isLocal ? 'זמני' : annotation.metadata?.toolName}</span></div>{measurement !== undefined && <div className="mt-1 text-xs text-slate-300">{Array.isArray(measurement) ? measurement.join(' Ã— ') : String(measurement)}</div>}<div className="mt-1 text-[10px] text-slate-500">{study?.accessionNumber || t('imaging.study')} Â· {t('imaging.instance')} {instanceIndex}</div></button>{!readOnly ? <div className="mt-2 flex justify-end"><button type="button" onClick={() => { selectAnnotationFromPanel(uid); handleDeleteAnnotation() }} title={t('imaging.deleteAnnotation')} className="inline-flex h-6 w-6 items-center justify-center rounded text-red-400 hover:bg-red-950/40"><Trash2 size={13} /></button></div> : allowLocalAnnotations && isLocal ? <div className="mt-2 flex justify-end"><button type="button" onClick={() => handleDeleteLocalAnnotation(uid)} title="Delete local measurement" className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-white"><Trash2 size={13} /></button></div> : null}</div> })}
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-start gap-2 border-l border-slate-800 bg-[#0b0f14] p-2">
              <button type="button" onClick={() => setIsAnnotationsExpanded(true)} title="Expand annotations" className="inline-flex h-8 w-8 items-center justify-center rounded border border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-white"><ChevronLeft size={14} /></button>
              <div className="mt-1 text-[9px] font-semibold uppercase tracking-wide text-slate-500">Measure</div>
            </div>
          )}
        </aside>)}
      </div>
      <div
        className={`flex min-h-9 items-center justify-between gap-3 border-t px-3 text-[11px] ${workspaceMode ? 'border-[#b8b6aa] bg-[#4B4A3F] text-slate-200' : 'border-slate-800 bg-black text-slate-500'}`}
        style={{ backgroundColor: workspaceMode ? '#4B4A3F' : '#000000' }}
      >
        <span>Study: {workspaceMode ? activeWorkspaceStudy?.accessionNumber || '—' : study?.accessionNumber || '—'}</span>
        <span className="truncate">{series[activeState.seriesIndex]?.seriesDescription || t('imaging.seriesX', { number: activeState.seriesIndex + 1 })}</span>
        <span>Instance {instanceIndex} / {totalInstances}{isMultiFrame ? ` · Frame ${currentFrameIndex + 1} / ${numberOfFrames}` : ''}</span>
      </div>
      {workspaceMode && deleteAllConfirmationRequestId && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-all-measurements-title"
            dir={i18n.dir()}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl"
          >
            <h2 id="delete-all-measurements-title" className="text-base font-bold">
              {t('interpreter.viewer.deleteAllMeasurements')}
            </h2>
            <p className="mt-2 text-sm text-slate-700">
              {t('interpreter.viewer.confirmDeleteAllMeasurements', { requestId: deleteAllConfirmationRequestId })}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteAllConfirmationRequestId(null)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={confirmDeleteAllMeasurements}
                className="rounded-lg bg-red-700 px-3 py-2 text-sm font-semibold text-white hover:bg-red-800"
              >
                {t('interpreter.viewer.deleteAllMeasurements')}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

export default DicomViewer




