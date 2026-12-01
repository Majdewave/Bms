import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'react-toastify'
import { ArrowUpRight, ChevronLeft, ChevronRight, Circle, Contrast, CornerUpRight, Crosshair, Eraser, FileImage, FlipHorizontal2, FlipVertical2, Hand, LayoutGrid, Loader2, Maximize, Minimize, Minus, MoveHorizontal, Pause, Play, Plus, Redo2, RefreshCw, RectangleHorizontal, Ruler, RotateCcw, RotateCw, Scan, SunMedium, Trash2, Undo2, ZoomIn, ZoomOut } from 'lucide-react'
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
import {
  AnnotationLoadManager,
  applyAnnotationsIfCurrent,
  shouldReportAnnotationLoadFailure,
} from './annotationLoadManager'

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
type SideMarkerLabel = typeof sideMarkerLabels[number]
const sideMarkerToolNames = sideMarkerLabels.map((label) => `${label}Marker`)
const persistedToolNames = new Set([...optionalToolNames.map((name) => name.replace('Tool', '')), ...sideMarkerToolNames])
const isSideMarkerToolName = (toolName: string | undefined): boolean => !!toolName && sideMarkerToolNames.includes(toolName)
type ViewerLoadScope = DicomDownloadContext & { controller: AbortController }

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

const getFrameIndexFromImageId = (imageId: string | undefined): number => {
  const match = imageId?.match(/[?&]frame=(\d+)/)
  const frameNumber = match ? Number(match[1]) : 1
  return Number.isInteger(frameNumber) && frameNumber > 0 ? frameNumber - 1 : 0
}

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
    if (typeof coreModule.init === 'function') {
      await coreModule.init()
    }
    console.log('[DicomViewer] 05 core.init completed')

    cornerstoneToolsModule = await import('@cornerstonejs/tools')
    console.log('[DicomViewer] 06 importing dicom-image-loader')
    const loaderModule = await import('@cornerstonejs/dicom-image-loader')
    const loaderExport = loaderModule && typeof loaderModule.default !== 'undefined' ? loaderModule.default : loaderModule
    console.log('[DicomViewer] 07 dicom-image-loader imported', {
      hasDefault: !!loaderModule.default,
      keys: Object.keys(loaderModule).slice(0, 20),
      loaderType: typeof loaderExport,
      hasInit: typeof loaderExport?.init,
      hasWadouri: !!loaderExport?.wadouri,
      hasWadors: !!loaderExport?.wadors,
    })

    console.log('[DicomViewer] 08 calling dicom loader init')
    if (typeof loaderExport.init === 'function') {
      await loaderExport.init({
        maxWebWorkers: 1,
        useLegacyMetadataProvider: true,
      })
    }
    console.log('[DicomViewer] 09 dicom loader init completed')

    if (!cornerstoneToolsInitialized) {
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
    console.error('[DicomViewer] FAILED AT STAGE: cornerstone import/init', error)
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
  instances: ImagingInstanceDetail[]
  loadInstanceFile?: (instanceId: string, signal: AbortSignal) => Promise<Blob>
  loadInstanceAnnotations?: (
    instanceId: string,
    frameNumber: number,
    signal: AbortSignal,
  ) => Promise<ImagingAnnotation[]>
  createMarkerAnnotation?: (request: CreateImagingAnnotationRequest) => Promise<ImagingAnnotation>
  updateMarkerAnnotation?: (annotationId: string, request: UpdateImagingAnnotationRequest) => Promise<ImagingAnnotation>
  deleteMarkerAnnotation?: (annotationId: string) => Promise<void>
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
  instances,
  loadInstanceFile,
  loadInstanceAnnotations,
  createMarkerAnnotation,
  updateMarkerAnnotation,
  deleteMarkerAnnotation,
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
  const { t } = useTranslation()
  type ViewportState = {
    seriesIndex: number
    instanceIndex: number
    numberOfFrames: number
    currentFrameIndex: number
    isMultiFrame: boolean
    frameImageIds: string[]
    status: 'loading' | 'ready' | 'error' | 'unavailable'
    errorMessage: string
  }
  const emptyState = (seriesIndex: number, instanceIndex = 0): ViewportState => ({
    seriesIndex, instanceIndex, numberOfFrames: 1, currentFrameIndex: 0,
    isMultiFrame: false, frameImageIds: [], status: 'loading', errorMessage: '',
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
  const thumbnailGenerationRef = useRef(0)
  const thumbnailLoadsEnabledRef = useRef(false)
  const fullscreenRef = useRef<HTMLDivElement | null>(null)
  const viewportElementsRef = useRef<Record<string, HTMLDivElement | null>>({})
  const thumbnailElementsRef = useRef<Record<string, HTMLDivElement | null>>({})
  const viewportGenerationRef = useRef<number[]>([0, 0, 0, 0])
  const structuralResizeFrameRef = useRef<number | null>(null)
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
  const annotationLoadManagerRef = useRef<AnnotationLoadManager<ImagingAnnotation> | null>(null)
  if (!annotationLoadManagerRef.current) {
    annotationLoadManagerRef.current = new AnnotationLoadManager<ImagingAnnotation>()
  }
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
  const [activeTool, setActiveTool] = useState('WindowLevel')
  const [activeSideMarker, setActiveSideMarker] = useState<'L' | 'R' | 'AP' | 'PA' | 'LAT' | null>(null)
  const [cineFps, setCineFps] = useState(15)
  const [cinePlaying, setCinePlaying] = useState(false)
  const cinePlayingRef = useRef(cinePlaying)
  cinePlayingRef.current = cinePlaying
  const [layout, setLayout] = useState<'1x1' | '1x2' | '2x2'>('1x1')
  const [activeViewportIndex, setActiveViewportIndex] = useState(0)
  const diagnosticAreaRef = useRef<HTMLDivElement | null>(null)
  const [annotationPanelTab, setAnnotationPanelTab] = useState<'all' | 'measurements' | 'text'>('all')
  const [annotationPanelQuery, setAnnotationPanelQuery] = useState('')
  const [annotationPanelRevision, setAnnotationPanelRevision] = useState(0)
  const [thumbnailStates, setThumbnailStates] = useState<Record<string, 'loading' | 'ready' | 'error' | 'unavailable'>>({})
  const [viewportAssignments, setViewportAssignments] = useState<number[]>([selectedSeriesIndex, selectedSeriesIndex, selectedSeriesIndex, selectedSeriesIndex])
  const [viewportStates, setViewportStates] = useState<ViewportState[]>([
    emptyState(selectedSeriesIndex, currentIndex), emptyState(selectedSeriesIndex), emptyState(selectedSeriesIndex), emptyState(selectedSeriesIndex),
  ])
  const [showMetadata] = useState(true)
  const viewportCount = layout === '1x1' ? 1 : layout === '1x2' ? 2 : 4
  const activeState = viewportStates[activeViewportIndex] ?? emptyState(selectedSeriesIndex)
  const instance = instances[currentIndex] ?? instances[0] ?? null
  const instanceIdsKey = instances.map(({ id }) => id).join('|')
  const numberOfFrames = activeState.numberOfFrames
  const currentFrameIndex = activeState.currentFrameIndex
  const isMultiFrame = activeState.isMultiFrame
  const instanceIndex = activeState.instanceIndex + 1
  const activeInstances = (series[activeState.seriesIndex]?.instances ?? instances).filter((item) => item.storageStatus === 'LocalAndS3')
  const totalInstances = activeInstances.length || 1

  viewportStatesRef.current = viewportStates
  activeViewportIndexRef.current = activeViewportIndex

  const updateState = (index: number, update: Partial<ViewportState>) => {
    if (disposedRef.current) return
    setViewportStates((current) => current.map((state, stateIndex) => stateIndex === index ? { ...state, ...update } : state))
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
        ? loadInstanceFile(target.id, signal)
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

  const loadSeriesThumbnail = async (
    targetSeries: ImagingSeriesDetail,
    parentScope = activeLoadScopeRef.current,
  ) => {
    if (!parentScope?.isCurrent() || !thumbnailLoadsEnabledRef.current || disposedRef.current) return
    const generation = thumbnailGenerationRef.current
    const target = targetSeries.instances.find((item) => item.storageStatus === 'LocalAndS3')
    const element = thumbnailElementsRef.current[`thumbnail-${targetSeries.id}`]
    const id = `thumbnail-${targetSeries.id}`
    if (!target || !element || !renderingEngineRef.current) return
    if (thumbnailLoadsRef.current.has(targetSeries.id)) return
    if (renderingEngineRef.current.getViewport(id)) {
      setThumbnailStates((current) => ({ ...current, [targetSeries.id]: 'ready' }))
      return
    }

    const context = createChildLoadScope(
      parentScope,
      () => generation === thumbnailGenerationRef.current,
    )
    const isCancelled = () =>
      !context.isCurrent() || context.signal.aborted || disposedRef.current
    thumbnailLoadsRef.current.add(targetSeries.id)
    setThumbnailStates((current) => ({ ...current, [targetSeries.id]: 'loading' }))
    try {
      const { core, loader } = await ensureCornerstoneReady()
      if (isCancelled()) return
      const imageId = await loadImageId(loader, target, 'background', context)
      if (isCancelled() || !element.isConnected) return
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
      setThumbnailStates((current) => ({ ...current, [targetSeries.id]: 'ready' }))
    } catch (error) {
      if (!isCancelled() && !isDicomDownloadCancellation(error)) {
        console.warn('[DicomViewer] series thumbnail failed', { seriesId: targetSeries.id, error })
        setThumbnailStates((current) => ({ ...current, [targetSeries.id]: 'error' }))
      }
    } finally {
      context.controller.abort()
      context.cleanup()
      thumbnailLoadsRef.current.delete(targetSeries.id)
    }
  }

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
      core.eventTarget?.addEventListener(tools.Enums.Events.ANNOTATION_COMPLETED, handleAnnotationCompleted)
      core.eventTarget?.addEventListener(tools.Enums.Events.ANNOTATION_MODIFIED, handleAnnotationModified)
      annotationEventsCleanupRef.current = () => {
        annotationEvents.forEach((eventName: string) => core.eventTarget?.removeEventListener(eventName, recordAnnotationChange))
        core.eventTarget?.removeEventListener(tools.Enums.Events.ANNOTATION_COMPLETED, refreshAnnotationPanel)
        core.eventTarget?.removeEventListener(tools.Enums.Events.ANNOTATION_MODIFIED, refreshAnnotationPanel)
        core.eventTarget?.removeEventListener(tools.Enums.Events.ANNOTATION_REMOVED, refreshAnnotationPanel)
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
      activeLoadScopeRef.current?.controller.abort()
      activeLoadScopeRef.current = null
      navigationControllersRef.current.forEach((controller) => controller.abort())
      navigationControllersRef.current.clear()
      annotationLoadManagerRef.current?.clear()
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
      setIsFullscreen(document.fullscreenElement === fullscreenRef.current)
      scheduleStructuralViewportFit()
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange)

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
  }, [scheduleStructuralViewportFit])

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
      let loadingIndex = activeViewportIndex
      let isLoadingCancelled = () => !scope.isCurrent()
      try {
        console.log('[DicomViewer] A init effect entered')
        const { loader } = await ensureCornerstoneReady()
        if (!scope.isCurrent()) return
        await enableVisibleViewports()
        if (!scope.isCurrent()) return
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
          const targetIndex = index === 0 && !assignedSeries ? currentIndex : viewportStates[index]?.instanceIndex ?? 0
          if (!targetInstances.length || targetInstances.some((item) => item.storageStatus !== 'LocalAndS3')) {
            updateState(index, { status: 'unavailable', errorMessage: '' })
            continue
          }
          const selectedIndex = Math.min(targetIndex, targetInstances.length - 1)
          viewportStackInstanceIndicesRef.current[index] = []
          updateState(index, { seriesIndex: viewportAssignments[index] ?? selectedSeriesIndex, status: 'loading', errorMessage: '', instanceIndex: selectedIndex, currentFrameIndex: 0, numberOfFrames: 1, isMultiFrame: false, frameImageIds: [] })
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
          const viewport = renderingEngineRef.current?.getViewport(viewportId(index))
          if (!viewport) continue
          if (index === 0) console.log('[DicomViewer] J setStack starting')
          const stackSet = await setViewportStack(
            viewportId(index),
            viewport,
            displayIds,
            0,
            isCancelled,
          )
          if (index === 0) console.log('[DicomViewer] K setStack completed')
          if (!stackSet || isCancelled()) {
            if (isCancelled()) return
            continue
          }
          viewportStackInstanceIndicesRef.current[index] = [selectedIndex]
          viewport.resetCamera({ resetPan: true, resetZoom: true, resetToCenter: true })
          updateState(index, { status: 'ready', numberOfFrames: frameCount, isMultiFrame: frameCount > 1, frameImageIds, currentFrameIndex: 0 })
          if (index === 0) {
            onCurrentIndexChange?.(selectedIndex)
            thumbnailLoadsEnabledRef.current = true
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
        if (!reportDicomViewportLoadFailure(
          error,
          () => !isLoadingCancelled(),
          (message, failure) => console.warn(message, failure),
        )) return
        updateState(loadingIndex, { status: 'error', errorMessage: t('imaging.unableToLoadImage') })
        stopCine()
      }
    }
    void trackViewerTask(loadViewports())
    return () => {
      cancelled = true
      controller.abort()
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
  }, [instanceIdsKey, currentIndex, selectedSeriesIndex, viewportAssignments, series, study?.id, layout, viewportCount, t])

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
    annotationLoadManagerRef.current?.clear()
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

      const scopeKey = `${study?.id ?? ''}:${context.imagingInstanceId}:${context.frameNumber}:${context.imageId}`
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
    cinePlaying,
    study?.id,
  ])

  const activateTool = (toolName: string) => {
    const toolGroup = toolGroupRef.current
    if (!toolGroup) {
      return
    }

    const { MouseBindings } = cornerstoneToolsModule.Enums
    if (activeTool !== toolName) {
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

  const findAnnotationViewport = (annotation: any) => {
    const referencedImageId = annotation.metadata?.referencedImageId
    for (let index = 0; index < viewportCount; index += 1) {
      const context = getViewportContext(index)
      if (context && (!referencedImageId || context.imageId === referencedImageId)) return context
    }
    return getViewportContext(activeViewportIndexRef.current)
  }

  const invalidateAnnotationPayload = (instanceId: string, frameNumber: number) => {
    annotationLoadManagerRef.current?.invalidate(instanceId, frameNumber)
  }

  const persistCompletedAnnotation = async (annotation: any) => {
    const toolName = annotation?.metadata?.toolName
    const isMarker = isSideMarkerToolName(toolName)
    if ((readOnly && !(isMarker && createMarkerAnnotation)) || disposedRef.current) return
    const annotationUid = annotation?.annotationUID
    if (!annotationUid || !toolName || !persistedToolNames.has(toolName)) return
    if (persistedAnnotationUidsRef.current.has(annotationUid) || savingAnnotationUidsRef.current.has(annotationUid)) return

    savingAnnotationUidsRef.current.add(annotationUid)
    try {
      const context = findAnnotationViewport(annotation)
      if (!context) return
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
        : await imagingService.createImagingAnnotation(request)
      invalidateAnnotationPayload(request.imagingInstanceId, request.frameNumber)
      if (disposedRef.current) return
      annotationIdsByUidRef.current.set(annotationUid, createdAnnotation.id)
      persistedAnnotationUidsRef.current.add(annotationUid)
      lastObservedAnnotationSnapshotRef.current = createAnnotationHistorySnapshot()
      console.log('[DicomViewer][Annotations] SAVE SUCCESS', { annotationUid, toolName, imagingInstanceId: request.imagingInstanceId, frameNumber: request.frameNumber })
    } catch (error) {
      console.error('[DicomViewer][Annotations] SAVE FAILED', { annotationUid, toolName, error })
    } finally {
      savingAnnotationUidsRef.current.delete(annotationUid)
    }
  }

  const updateAnnotation = async (annotation: any) => {
    const toolName = annotation?.metadata?.toolName
    const isInterpreterMarker = readOnly && isSideMarkerToolName(toolName) && !!updateMarkerAnnotation
    if ((readOnly && !isInterpreterMarker) || disposedRef.current) return
    const annotationUid = annotation?.annotationUID
    const annotationId = annotationUid ? annotationIdsByUidRef.current.get(annotationUid) : undefined
    if (!annotationUid || !annotationId || deletingAnnotationUidsRef.current.has(annotationUid)) return
    const context = findAnnotationViewport(annotation)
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
      if (isInterpreterMarker && updateMarkerAnnotation) await updateMarkerAnnotation(annotationId, request)
      else await imagingService.updateImagingAnnotation(annotationId, request)
      if (context) invalidateAnnotationPayload(context.imagingInstanceId, context.frameNumber)
      if (!disposedRef.current) lastObservedAnnotationSnapshotRef.current = createAnnotationHistorySnapshot()
      console.log('[DicomViewer][Annotations] UPDATE SUCCESS', { annotationUid, annotationId })
    } catch (error) {
      console.error('[DicomViewer][Annotations] UPDATE FAILED', { annotationUid, annotationId, error })
      if (!disposedRef.current) toast.error('Unable to save the annotation changes.')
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
    if (disposedRef.current || (readOnly && !isInterpreterMarker) || !annotationUid || restoringAnnotationsRef.current || !annotationIdsByUidRef.current.has(annotationUid)) return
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
    if (readOnly && allowLocalAnnotations && annotationUid && !isInterpreterMarker) {
      localAnnotationUidsRef.current.add(annotationUid)
      setAnnotationPanelRevision((revision) => revision + 1)
      return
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
    if (!manager || !context.element || disposedRef.current) return
    const pendingScope = { scopeKey }
    annotationPendingScopesRef.current.set(index, pendingScope)
    const requestStudyId = study?.id
    const isCurrent = () => {
      if (
        disposedRef.current
        || currentStudyIdRef.current !== requestStudyId
        || (cinePlayingRef.current && cineViewportRef.current === index)
        || viewportElementsRef.current[viewportId(index)] !== context.element
        || !context.element.isConnected
        || renderingEngineRef.current?.getViewport(viewportId(index)) !== context.viewport
      ) {
        return false
      }

      const currentContext = getViewportContext(index)
      return currentContext !== null
        && currentContext.element === context.element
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
              persistedAnnotationUidsRef.current.add(stored.annotationUid)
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
              annotationState?.addAnnotation(restoredAnnotation, context.element)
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
        if (!disposedRef.current) lastObservedAnnotationSnapshotRef.current = createAnnotationHistorySnapshot()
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
    invalidateAnnotationPayload(request.imagingInstanceId, request.frameNumber)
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
            invalidateAnnotationPayload(beforeItem.imagingInstanceId, beforeItem.frameNumber)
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
            await imagingService.updateImagingAnnotation(annotationId, {
              geometry: serializeAnnotationGeometry(afterItem.annotation),
              label: typeof afterLabel === 'string' ? afterLabel : null,
            })
            invalidateAnnotationPayload(afterItem.imagingInstanceId, afterItem.frameNumber)
            completedOperations.push({ operation: 'PUT', before: beforeItem, after: afterItem, annotationId })
          }
        }
      } catch (error) {
        console.error('[DicomViewer][Annotations] HISTORY FAILED', { annotationUid, operation: beforeItem && !afterItem ? 'DELETE' : !beforeItem && afterItem ? 'POST' : 'PUT', error })
        if (!disposedRef.current) toast.error('Unable to persist the annotation history change.')
        for (const completed of completedOperations.reverse()) {
          try {
            if (completed.operation === 'DELETE' && completed.before) {
              await createAnnotationFromHistory(completed.before)
            } else if (completed.operation === 'POST' && completed.annotationId && completed.after?.annotation.annotationUID) {
              await imagingService.deleteImagingAnnotation(completed.annotationId)
              invalidateAnnotationPayload(completed.after.imagingInstanceId, completed.after.frameNumber)
              annotationIdsByUidRef.current.delete(completed.after.annotation.annotationUID)
              persistedAnnotationUidsRef.current.delete(completed.after.annotation.annotationUID)
            } else if (completed.operation === 'PUT' && completed.annotationId && completed.before) {
              await imagingService.updateImagingAnnotation(completed.annotationId, {
                geometry: serializeAnnotationGeometry(completed.before.annotation),
                label: typeof completed.before.annotation.data?.label === 'string' ? completed.before.annotation.data.label : null,
              })
              invalidateAnnotationPayload(completed.before.imagingInstanceId, completed.before.frameNumber)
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
        if (!disposedRef.current) toast.error('Unable to persist the annotation history change.')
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
        if (!disposedRef.current) toast.error('Unable to persist the annotation history change.')
        return false
      })
    historyPersistenceQueueRef.current = operation.then(() => undefined)
    return operation
  }

  const handleDeleteAnnotation = () => {
    const selection = cornerstoneToolsModule?.annotation?.selection
    const annotationState = getAnnotationState()
    const selectedUids = selection?.getAnnotationsSelected?.() ?? []
    const selected = selectedUids
      .map((annotationUid: string) => annotationState?.getAnnotation(annotationUid))
      .filter(Boolean)
    if (!annotationState || selected.length === 0) return

    if (readOnly) {
      const selectedMarkers = selected.filter((annotation: any) => isSideMarkerToolName(annotation.metadata?.toolName))
      if (!deleteMarkerAnnotation || selectedMarkers.length === 0) return
      void (async () => {
        try {
          for (const annotation of selectedMarkers) {
            const annotationUid = annotation.annotationUID
            const annotationId = annotationIdsByUidRef.current.get(annotationUid)
            if (!annotationId) continue
            const context = findAnnotationViewport(annotation)
            await deleteMarkerAnnotation(annotationId)
            if (context) invalidateAnnotationPayload(context.imagingInstanceId, context.frameNumber)
            annotationState.removeAnnotation(annotationUid)
            annotationIdsByUidRef.current.delete(annotationUid)
            persistedAnnotationUidsRef.current.delete(annotationUid)
          }
          renderingEngineRef.current?.render()
          setAnnotationPanelRevision((revision) => revision + 1)
        } catch (error) {
          console.error('[DicomViewer][Markers] DELETE FAILED', error)
          toast.error('Unable to delete the marker.')
        }
      })()
      return
    }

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
    if (!annotationState || !localAnnotationUidsRef.current.has(annotationUid)) return

    annotationState.removeAnnotation(annotationUid)
    localAnnotationUidsRef.current.delete(annotationUid)
    renderingEngineRef.current?.render()
    setAnnotationPanelRevision((revision) => revision + 1)
  }

  const handleClearLocalAnnotations = () => {
    if (!readOnly || !allowLocalAnnotations) return
    const annotationState = getAnnotationState()
    if (!annotationState) return

    localAnnotationUidsRef.current.forEach((annotationUid) => annotationState.removeAnnotation(annotationUid))
    localAnnotationUidsRef.current.clear()
    renderingEngineRef.current?.render()
    setAnnotationPanelRevision((revision) => revision + 1)
  }

  const handleUndo = () => {
    if (readOnly) return
    void enqueueHistoryAction('undo')
  }

  const handleRedo = () => {
    if (readOnly) return
    void enqueueHistoryAction('redo')
  }

  const toggleFullscreen = async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen()
      return
    }

    await fullscreenRef.current?.requestFullscreen()
  }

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

  const navigateToInstance = async (targetIndex: number) => {
    const index = activeViewportIndex
    const state = viewportStates[index]
    const parentScope = activeLoadScopeRef.current
    if (
      !state ||
      state.status !== 'ready' ||
      disposedRef.current ||
      !parentScope?.isCurrent()
    ) return

    const assignedSeries = series[viewportAssignments[index] ?? selectedSeriesIndex]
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

    updateState(index, {
      status: 'loading',
      errorMessage: '',
      instanceIndex: targetIndex,
      currentFrameIndex: 0,
    })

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
      const viewport = renderingEngineRef.current?.getViewport(viewportId(index))
      if (!viewport) return

      const currentStackIndices = viewportStackInstanceIndicesRef.current[index]
      const currentStackIndex = currentStackIndices.indexOf(targetIndex)
      if (frameCount > 1 || currentStackIndex < 0) {
        const stackImageIds = frameImageIds.length ? frameImageIds : imageIds
        const stackSet = await setViewportStack(
          viewportId(index),
          viewport,
          stackImageIds,
          frameImageIds.length ? 0 : targetIndex,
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
        currentFrameIndex: 0,
      })
      if (index === 0) onCurrentIndexChange?.(targetIndex)
    } catch (error) {
      if (isCancelled() || isDicomDownloadCancellation(error)) return
      console.warn('[DicomViewer] instance navigation failed', {
        instanceId: targetInstance.id,
        error,
      })
      updateState(index, {
        status: 'error',
        errorMessage: t('imaging.unableToLoadImage'),
      })
    } finally {
      context.controller.abort()
      context.cleanup()
      if (navigationControllersRef.current.get(index) === context.controller) {
        navigationControllersRef.current.delete(index)
      }
    }
  }

  const handlePrevious = () => {
    if (activeState.status !== 'ready' || activeState.instanceIndex <= 0) return
    void trackViewerTask(navigateToInstance(activeState.instanceIndex - 1))
  }

  const handleNext = () => {
    if (activeState.status !== 'ready' || activeState.instanceIndex >= activeInstances.length - 1) return
    void trackViewerTask(navigateToInstance(activeState.instanceIndex + 1))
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
  const toolbarButtonSize = isFullscreen ? 'h-[34px] w-[34px]' : 'h-8 w-8'
  const toolbarIconSize = isFullscreen ? 17 : 16
  const toolbarButtonClass = `inline-flex ${toolbarButtonSize} shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-not-allowed disabled:opacity-40`
  const bottomControlButtonClass = `inline-flex ${isFullscreen ? 'h-10 w-10' : 'h-9 w-9'} shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-not-allowed disabled:opacity-40`
  const bottomControlIconSize = isFullscreen ? 18 : 16
  const toolbarGroupClass = 'flex shrink-0 items-center gap-1 border-e border-slate-700/70 pe-2'
  const activeSeriesIndex = viewportAssignments[activeViewportIndex] ?? selectedSeriesIndex
  const gridClass = layout === '1x1' ? 'grid-cols-1' : layout === '1x2' ? 'grid-cols-2' : 'grid-cols-2'
  const mainViewerGridClass = isAnnotationsExpanded
    ? 'lg:grid-cols-[104px_minmax(0,1fr)_280px] xl:grid-cols-[128px_minmax(0,1fr)_320px]'
    : 'lg:grid-cols-[104px_minmax(0,1fr)_72px] xl:grid-cols-[128px_minmax(0,1fr)_72px]'
  const annotationState = getAnnotationState()
  const annotationPanelAnnotations = (annotationState?.getAllAnnotations?.() ?? []).filter((annotation: any) => {
    const toolName = annotation.metadata?.toolName ?? ''
    const label = annotation.data?.label ?? ''
    const matchesTab = annotationPanelTab === 'all'
      || (annotationPanelTab === 'measurements' && !['ArrowAnnotate', 'Text'].includes(toolName))
      || (annotationPanelTab === 'text' && ['ArrowAnnotate', 'Text'].includes(toolName))
    const matchesQuery = !annotationPanelQuery.trim()
      || `${toolName} ${label}`.toLowerCase().includes(annotationPanelQuery.trim().toLowerCase())
    return matchesTab && matchesQuery
  })
  const selectAnnotationFromPanel = (annotationUid: string) => {
    cornerstoneToolsModule?.annotation?.selection?.setAnnotationSelected?.(annotationUid)
    const selected = annotationState?.getAnnotation?.(annotationUid)
    const context = selected ? findAnnotationViewport(selected) : null
    context?.viewport?.render?.()
    renderingEngineRef.current?.render()
    setAnnotationPanelRevision((revision) => revision + 1)
  }
  const changeActiveViewport = (index: number) => {
    if (index !== activeViewportIndex) stopCine()
    setActiveViewportIndex(index)
  }

  if (!instance) {
    return null
  }

  return (
    <div ref={fullscreenRef} className="flex flex-col overflow-hidden bg-black text-white [&:fullscreen]:h-screen [&:fullscreen]:min-h-0" style={{ height: 'calc(100vh - 64px)' }}>
      <header className="shrink-0 border-b border-slate-700 bg-black px-2 py-0.5" style={{ backgroundColor: '#000000' }}>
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
                {(['1x1', '1x2', '2x2'] as const).map((option) => <button key={option} type="button" onClick={() => setLayout(option)} aria-pressed={layout === option} className={`h-7 min-w-8 rounded px-1.5 text-[11px] font-semibold ${layout === option ? 'bg-violet-600 text-white' : 'text-slate-300 hover:bg-slate-800'}`}>{option.replace('x', ':')}</button>)}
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
                {readOnly && deleteMarkerAnnotation && <button type="button" onClick={handleDeleteAnnotation} title={t('imaging.deleteAnnotation')} aria-label={t('imaging.deleteAnnotation')} className={`${toolbarButtonClass} border-red-900 bg-red-950/40 text-red-400 hover:border-red-700 hover:bg-red-950/70 hover:text-red-300`}><Trash2 size={toolbarIconSize} /></button>}
              </div>
            </div>}
          </div>
        </div>
      </header>

      <div className={`grid min-h-0 flex-1 grid-cols-1 ${mainViewerGridClass}`}>
        <aside className="order-2 flex max-h-40 min-h-0 flex-col border-b border-slate-800 bg-black lg:order-1 lg:max-h-none lg:border-b-0 lg:border-r" style={{ backgroundColor: '#000000' }}>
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
        </aside>

        <main ref={diagnosticAreaRef} className="order-1 flex min-h-0 min-w-0 flex-col lg:order-2" style={{ backgroundColor: '#000000' }}>
          <div className="relative min-h-0 min-w-0 flex-1" style={{ backgroundColor: '#000000' }}>
            <div className={`grid h-full ${gridClass}`} style={{ backgroundColor: '#000000', gap: '0px' }}>
              {Array.from({ length: viewportCount }, (_, index) => <div key={index} ref={viewportRefCallbacks[index]} onClick={() => changeActiveViewport(index)} className={`relative min-h-0 overflow-hidden ${activeViewportIndex === index ? 'ring-2 ring-inset ring-violet-500' : ''}`} style={{ backgroundColor: '#000000' }}>
                {showMetadata && <div className="pointer-events-none absolute left-3 top-3 z-10 max-w-[90%] rounded bg-black/65 px-2 py-1 text-[11px] leading-4 text-white"><div>{study?.accessionNumber || t('imaging.study')}</div><div>{series[viewportStates[index]?.seriesIndex ?? viewportAssignments[index] ?? 0]?.seriesDescription || t('imaging.seriesX', { number: (viewportStates[index]?.seriesIndex ?? viewportAssignments[index] ?? 0) + 1 })}</div><div>{t('imaging.instance')} {(viewportStates[index]?.instanceIndex ?? 0) + 1}</div></div>}
                {viewportStates[index]?.status === 'loading' && <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-100/80 text-sm text-slate-600">{t('imaging.loadingImage')}</div>}
                {viewportStates[index]?.status === 'error' && <div className="absolute inset-0 z-10 flex items-center justify-center bg-red-50/90 p-4 text-center text-sm text-red-700">{viewportStates[index]?.errorMessage || t('imaging.unableToLoadImage')}</div>}
                {index > 0 && series.length > 0 && <select value={viewportAssignments[index] ?? selectedSeriesIndex} onChange={(event) => {
                  stopCine()
                  abortActiveLoadScope()
                  viewportGenerationRef.current[index] += 1
                  viewportNavigationGenerationRef.current[index] += 1
                  thumbnailGenerationRef.current += 1
                  thumbnailLoadsEnabledRef.current = false
                  const seriesIndex = Number(event.target.value)
                  setViewportAssignments((current) => { const next = [...current]; next[index] = seriesIndex; return next })
                }} onClick={(event) => event.stopPropagation()} className="absolute bottom-2 left-2 z-10 max-w-[calc(100%-1rem)] rounded border border-white/40 bg-black/70 px-2 py-1 text-xs text-white" aria-label={t('imaging.assignSeries')}>{series.map((targetSeries, seriesIndex) => <option key={targetSeries.id} value={seriesIndex}>{targetSeries.seriesDescription || t('imaging.seriesX', { number: seriesIndex + 1 })}</option>)}</select>}
              </div>)}
            </div>
          </div>
          <div className="flex min-h-14 flex-wrap items-center gap-2 border-t border-slate-800 bg-black px-3 py-2 text-white" style={{ backgroundColor: '#000000' }}>
            <button type="button" onClick={handlePrevious} disabled={activeState.status !== 'ready' || activeState.instanceIndex <= 0} title={t('imaging.previous')} className={bottomControlButtonClass}><ChevronLeft size={bottomControlIconSize} /></button>
            <span className="min-w-20 text-center text-xs text-slate-400">{instanceIndex} / {totalInstances}</span>
            <button type="button" onClick={handleNext} disabled={activeState.status !== 'ready' || activeState.instanceIndex >= activeInstances.length - 1} title={t('imaging.next')} className={bottomControlButtonClass}><ChevronRight size={bottomControlIconSize} /></button>
            {isMultiFrame && numberOfFrames > 1 && <>
              <button type="button" onClick={handlePreviousFrame} disabled={currentFrameIndex === 0} title={t('imaging.previousFrame')} className={bottomControlButtonClass}><ChevronLeft size={bottomControlIconSize} /></button>
              <button type="button" onClick={cinePlaying ? handlePauseCine : handlePlayCine} title={cinePlaying ? t('imaging.pause') : t('imaging.play')} aria-label={cinePlaying ? t('imaging.pause') : t('imaging.play')} className={`${bottomControlButtonClass} border-violet-500 bg-violet-600 text-white hover:border-violet-400 hover:bg-violet-500`}>
                {cinePlaying ? <Pause size={isFullscreen ? 20 : 18} /> : <Play size={isFullscreen ? 20 : 18} />}
              </button>
              <button type="button" onClick={handleNextFrame} disabled={currentFrameIndex >= numberOfFrames - 1} title={t('imaging.nextFrame')} className={bottomControlButtonClass}><ChevronRight size={bottomControlIconSize} /></button>
              <span className="text-xs text-slate-400">{currentFrameIndex + 1} / {numberOfFrames}</span>
              <input type="range" min="0" max={numberOfFrames - 1} value={currentFrameIndex} onChange={(event) => { stopCine(); updateState(activeViewportIndex, { currentFrameIndex: Number(event.target.value) }) }} aria-label={t('imaging.frame')} className="min-w-[120px] flex-1 accent-violet-500" />
              <label className="flex items-center gap-1 text-[10px] text-slate-500">FPS<select value={cineFps} onChange={(event) => setCineFps(Number(event.target.value))} className="rounded border border-slate-700 bg-slate-900 px-1 py-1 text-xs text-white">{[5, 10, 15, 20, 25, 30].map((fps) => <option key={fps} value={fps}>{fps}</option>)}</select></label>
            </>}
          </div>
        </main>

        {(!readOnly || canViewAnnotations) && <aside className={`order-3 flex min-h-[320px] min-w-0 flex-col border-t border-slate-800 bg-black transition-all duration-200 lg:border-l lg:border-t-0 ${isAnnotationsExpanded ? 'lg:w-auto' : 'lg:w-[72px]'}`} style={{ backgroundColor: '#000000' }}>
          {isAnnotationsExpanded ? (
            <>
              <div className="flex items-center justify-between border-b border-slate-800 px-3 py-3"><div><h2 className="text-sm font-semibold text-slate-100">Measurements &amp; Annotations</h2><span className="text-[11px] text-slate-500">{annotationPanelAnnotations.length} visible</span></div><div className="flex items-center gap-2"><button type="button" onClick={() => setIsAnnotationsExpanded(false)} title="Collapse annotations" className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-white"><ChevronRight size={14} /></button>{!readOnly ? <button type="button" onClick={handleClearAnnotations} title={t('imaging.clearMeasurements')} className="inline-flex h-7 w-7 items-center justify-center rounded border border-red-900 bg-red-950/40 text-red-400 hover:bg-red-950/70 hover:text-red-300"><Trash2 size={14} /></button> : allowLocalAnnotations && <button type="button" onClick={handleClearLocalAnnotations} title="Clear local measurements" className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-white"><Eraser size={14} /></button>}</div></div>
              <div className="border-b border-slate-800 p-2"><input value={annotationPanelQuery} onChange={(event) => setAnnotationPanelQuery(event.target.value)} placeholder="Search annotations..." className="h-8 w-full rounded border border-slate-700 bg-slate-950 px-2 text-xs text-slate-200 placeholder:text-slate-600 outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500/30" /><div className="mt-2 flex gap-1">{([['all', 'All'], ['measurements', 'Measurements'], ['text', 'Text']] as const).map(([tab, label]) => <button key={tab} type="button" onClick={() => setAnnotationPanelTab(tab)} className={`flex-1 rounded px-1 py-1.5 text-[10px] font-semibold ${annotationPanelTab === tab ? 'bg-violet-600/20 text-violet-300' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`}>{label}</button>)}</div></div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {annotationPanelAnnotations.length === 0 && <div className="p-4 text-center text-xs text-slate-500">No annotations</div>}
                {annotationPanelAnnotations.map((annotation: any) => { const uid = annotation.annotationUID; const selected = cornerstoneToolsModule?.annotation?.selection?.isAnnotationSelected?.(uid); const isLocal = localAnnotationUidsRef.current.has(uid); const label = annotation.data?.label || annotation.metadata?.toolName || 'Annotation'; const stats = Object.values(annotation.data?.cachedStats ?? {})[0] as any; const measurement = stats?.length ?? stats?.area ?? stats?.mean; return <div key={uid} className={`border-b border-slate-800/50 border-l-2 p-3 ${selected ? 'border-l-violet-500 bg-violet-950/20' : 'border-l-transparent'}`}><button type="button" onClick={() => selectAnnotationFromPanel(uid)} className="w-full text-left"><div className="flex items-center justify-between gap-2"><span className="truncate text-xs font-semibold text-slate-200">{label}</span><span className="shrink-0 text-[10px] text-slate-500">{isLocal ? 'זמני' : annotation.metadata?.toolName}</span></div>{measurement !== undefined && <div className="mt-1 text-xs text-slate-300">{Array.isArray(measurement) ? measurement.join(' Ã— ') : String(measurement)}</div>}<div className="mt-1 text-[10px] text-slate-500">{study?.accessionNumber || t('imaging.study')} Â· {t('imaging.instance')} {instanceIndex}</div></button>{!readOnly ? <div className="mt-2 flex justify-end"><button type="button" onClick={() => { selectAnnotationFromPanel(uid); handleDeleteAnnotation() }} title={t('imaging.deleteAnnotation')} className="inline-flex h-6 w-6 items-center justify-center rounded text-red-400 hover:bg-red-950/40"><Trash2 size={13} /></button></div> : allowLocalAnnotations && isLocal ? <div className="mt-2 flex justify-end"><button type="button" onClick={() => handleDeleteLocalAnnotation(uid)} title="Delete local measurement" className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-white"><Trash2 size={13} /></button></div> : null}</div> })}
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-start gap-2 border-l border-slate-800 bg-[#0b0f14] p-2">
              <button type="button" onClick={() => setIsAnnotationsExpanded(true)} title="Expand annotations" className="inline-flex h-8 w-8 items-center justify-center rounded border border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-white"><ChevronLeft size={14} /></button>
              <div className="mt-1 text-[9px] font-semibold uppercase tracking-wide text-slate-500">Measure</div>
            </div>
          )}
        </aside>}
      </div>
      <div className="flex min-h-9 items-center justify-between gap-3 border-t border-slate-800 bg-black px-3 text-[11px] text-slate-500" style={{ backgroundColor: '#000000' }}><span>Study: {study?.accessionNumber || 'â€”'}</span><span className="truncate">{series[activeState.seriesIndex]?.seriesDescription || t('imaging.seriesX', { number: activeState.seriesIndex + 1 })}</span><span>Instance {instanceIndex} / {totalInstances}{isMultiFrame ? ` Â· Frame ${currentFrameIndex + 1} / ${numberOfFrames}` : ''}</span></div>
    </div>
  )
}

export default DicomViewer




