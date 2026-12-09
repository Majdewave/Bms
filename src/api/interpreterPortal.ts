import type {
  CreateImagingAnnotationRequest,
  ImagingAnnotation,
  UpdateImagingAnnotationRequest,
} from './imaging'
import * as apiClient from './apiClient'

export type InterpretationRequestStatus =
  | 'Pending'
  | 'InProgress'
  | 'Completed'

export interface InterpreterRequestListItem {
  id: string
  imagingOrderId: string
  imagingStudyId: string
  accessionNumber: string
  modality: string
  clientId: string
  clientDisplayName: string
  sourceCenterName: string
  patientIdNumber: string | null
  scheduledStartTime: string
  referringDoctorName: string | null
  seriesCount: number
  imageCount: number
  hasFinalPdf: boolean
  hasAttachedDocuments: boolean
  status: InterpretationRequestStatus
  requestedAt: string
  startedAt: string | null
  completedAt: string | null
  sentToClientAt: string | null
}

type ForbiddenApiResponse = {
  forbidden: true
  error?: string
  message?: string
}

function isForbiddenApiResponse(value: unknown): value is ForbiddenApiResponse {
  return typeof value === 'object' &&
    value !== null &&
    'forbidden' in value &&
    value.forbidden === true
}

function isInterpreterRequestListItem(value: unknown): value is InterpreterRequestListItem {
  if (typeof value !== 'object' || value === null) return false

  const item = value as Record<string, unknown>
  return typeof item.id === 'string' &&
    typeof item.imagingOrderId === 'string' &&
    typeof item.imagingStudyId === 'string' &&
    typeof item.accessionNumber === 'string' &&
    typeof item.modality === 'string' &&
    typeof item.clientId === 'string' &&
    typeof item.clientDisplayName === 'string' &&
    typeof item.sourceCenterName === 'string' &&
    (item.patientIdNumber === null || typeof item.patientIdNumber === 'string') &&
    typeof item.scheduledStartTime === 'string' &&
    (item.referringDoctorName === null || typeof item.referringDoctorName === 'string') &&
    typeof item.seriesCount === 'number' &&
    Number.isInteger(item.seriesCount) &&
    item.seriesCount >= 0 &&
    typeof item.imageCount === 'number' &&
    Number.isInteger(item.imageCount) &&
    item.imageCount >= 0 &&
    typeof item.hasFinalPdf === 'boolean' &&
    typeof item.hasAttachedDocuments === 'boolean' &&
    (item.status === 'Pending' || item.status === 'InProgress' || item.status === 'Completed') &&
    typeof item.requestedAt === 'string' &&
    (item.startedAt === null || typeof item.startedAt === 'string') &&
    (item.completedAt === null || typeof item.completedAt === 'string') &&
    (item.sentToClientAt === null || typeof item.sentToClientAt === 'string')
}

function isInterpreterRequestList(value: unknown): value is InterpreterRequestListItem[] {
  return Array.isArray(value) && value.every(isInterpreterRequestListItem)
}

export interface InterpreterReferralMetadata {
  id: string
  fileName: string
  contentType: string
  fileSize: number
}

export interface InterpreterInstance {
  id: string
  sopInstanceUID: string
  sopClassUID: string
  instanceNumber: number | null
  fileSizeBytes: number | null
}

export interface InterpreterSeries {
  id: string
  seriesInstanceUID: string
  modality: string
  seriesNumber: number | null
  seriesDescription: string | null
  instances: InterpreterInstance[]
}

export interface InterpreterReport {
  id: string
  content: string
  contentFormat?: InterpretationContentFormat
  createdAt: string
  updatedAt: string | null
}

export interface DeletedInterpretationMeasurement {
  id: string
  imagingInstanceId: string
  frameNumber: number
  annotationUid: string
}

export type InterpretationContentFormat = 'PlainText' | 'Html' | 'Structured'

export interface InterpreterCase {
  requestId: string
  status: InterpretationRequestStatus
  requestedAt: string
  startedAt: string | null
  completedAt: string | null

  clientId: string
  clientDisplayName: string

  imagingOrderId: string
  accessionNumber: string
  modality: string
  scheduledStartTime: string
  referringDoctorName: string | null
  technicianNotes: string | null

  imagingStudyId: string
  studyInstanceUID: string
  studyStatus: string
  receivedAt: string
  performedAt?: string | null

  referral: InterpreterReferralMetadata | null
  series: InterpreterSeries[]
  report: InterpreterReport | null
  hasFinalPdf: boolean
  viewerSessionToken?: string | null
  viewerSessionExpiresAt?: string | null
}

export interface InterpretationReportTemplate {
  id: string
  name: string
  modality: string | null
  content: string
  contentFormat?: InterpretationContentFormat
  createdAt: string
  updatedAt: string | null
}

export interface SaveInterpretationReportTemplateRequest {
  name: string
  modality: string | null
  content: string
  contentFormat?: InterpretationContentFormat
}

export async function getInterpretationRequests(): Promise<InterpreterRequestListItem[]> {
  const response = await apiClient.get<unknown>(
    '/api/interpreter/interpretation-requests'
  )

  if (isForbiddenApiResponse(response)) {
    throw new apiClient.ApiError(
      response.message || response.error || 'Interpreter access is unavailable.',
      403,
      response,
    )
  }

  if (!isInterpreterRequestList(response)) {
    throw new apiClient.ApiError(
      'The interpreter request list response was invalid.',
      502,
      response,
    )
  }

  return response
}

export function getInterpretationCase(requestId: string) {
  return apiClient.get<InterpreterCase>(
    `/api/interpreter/interpretation-requests/${requestId}/case`
  )
}

export function getReferral(requestId: string) {
  return apiClient.getBlob(
    `/api/interpreter/interpretation-requests/${requestId}/referral`
  )
}

export function getInterpretationPdf(requestId: string, download = false) {
  return apiClient.getBlob(
    `/api/interpreter/interpretation-requests/${requestId}/report/pdf${download ? '?download=true' : ''}`
  )
}

export function getInstanceFile(
  requestId: string,
  instanceId: string,
  signal?: AbortSignal,
  viewerSessionToken?: string | null,
) {
  return apiClient.getBlob(
    `/api/interpreter/interpretation-requests/${requestId}/instances/${instanceId}/file`,
    {
      signal,
      ...(viewerSessionToken
        ? { headers: { 'X-Clienta-Viewer-Session': viewerSessionToken } }
        : {}),
    },
  )
}

export function getInstanceAnnotations(
  requestId: string,
  instanceId: string,
  frameNumber?: number,
  signal?: AbortSignal,
) {
  const query = frameNumber === undefined ? '' : `?frameNumber=${frameNumber}`
  return apiClient.get<ImagingAnnotation[]>(
    `/api/interpreter/interpretation-requests/${requestId}/instances/${instanceId}/annotations${query}`,
    { signal },
  )
}

export function getInterpretationAnnotations(
  requestId: string,
  signal?: AbortSignal,
) {
  return apiClient.get<ImagingAnnotation[]>(
    `/api/interpreter/interpretation-requests/${requestId}/annotations`,
    { signal },
  )
}

export function createInstanceMarker(
  requestId: string,
  instanceId: string,
  request: CreateImagingAnnotationRequest,
) {
  return apiClient.post<ImagingAnnotation>(
    `/api/interpreter/interpretation-requests/${requestId}/instances/${instanceId}/annotations`,
    request,
  )
}

export function updateInstanceMarker(
  requestId: string,
  annotationId: string,
  request: UpdateImagingAnnotationRequest,
) {
  return apiClient.put<ImagingAnnotation>(
    `/api/interpreter/interpretation-requests/${requestId}/annotations/${annotationId}`,
    request,
  )
}

export function createInterpretationMeasurement(
  requestId: string,
  request: CreateImagingAnnotationRequest,
) {
  return apiClient.post<ImagingAnnotation>(
    `/api/interpreter/interpretation-requests/${requestId}/measurement-annotations`,
    request,
  )
}

export function updateInterpretationMeasurement(
  requestId: string,
  annotationId: string,
  request: UpdateImagingAnnotationRequest,
) {
  return apiClient.put<ImagingAnnotation>(
    `/api/interpreter/interpretation-requests/${requestId}/measurement-annotations/${annotationId}`,
    request,
  )
}

export function deleteInstanceMarker(requestId: string, annotationId: string) {
  return apiClient.delNoContent(
    `/api/interpreter/interpretation-requests/${requestId}/annotations/${annotationId}`,
  )
}

export function deleteInterpretationMeasurement(
  requestId: string,
  annotationId: string,
) {
  return apiClient.del<DeletedInterpretationMeasurement | undefined>(
    `/api/interpreter/interpretation-requests/${requestId}/measurement-annotations/${annotationId}`,
  )
}

export function deleteInterpretationMeasurements(requestId: string) {
  return apiClient.del<DeletedInterpretationMeasurement[] | undefined>(
    `/api/interpreter/interpretation-requests/${requestId}/measurement-annotations`,
  )
}

export function saveInterpretationReport(
  requestId: string,
  content: string,
  contentFormat?: InterpretationContentFormat,
  onRequestSent?: () => void,
) {
  return apiClient.put<InterpreterReport>(
    `/api/interpreter/interpretation-requests/${requestId}/report`,
    {
      content,
      ...(contentFormat ? { contentFormat } : {}),
    },
    false,
    onRequestSent,
  )
}

export function completeInterpretation(requestId: string, onRequestSent?: () => void) {
  return apiClient.post<{
    requestId: string
    status: InterpretationRequestStatus
    startedAt: string | null
    completedAt: string
  }>(
    `/api/interpreter/interpretation-requests/${requestId}/complete`,
    {},
    false,
    onRequestSent,
  )
}

export function getInterpretationReportTemplates(modality?: string) {
  const query = modality ? `?modality=${encodeURIComponent(modality)}` : ''
  return apiClient.get<InterpretationReportTemplate[]>(
    `/api/interpreter/report-templates${query}`
  )
}

export function getInterpretationReportTemplate(templateId: string) {
  return apiClient.get<InterpretationReportTemplate>(
    `/api/interpreter/report-templates/${templateId}`
  )
}

export function createInterpretationReportTemplate(
  request: SaveInterpretationReportTemplateRequest
) {
  return apiClient.post<InterpretationReportTemplate>(
    '/api/interpreter/report-templates',
    request
  )
}

export function updateInterpretationReportTemplate(
  templateId: string,
  request: SaveInterpretationReportTemplateRequest
) {
  return apiClient.put<InterpretationReportTemplate>(
    `/api/interpreter/report-templates/${templateId}`,
    request
  )
}

export function deactivateInterpretationReportTemplate(templateId: string) {
  return apiClient.delNoContent(`/api/interpreter/report-templates/${templateId}`)
}

