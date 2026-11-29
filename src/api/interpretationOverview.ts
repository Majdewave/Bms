import * as apiClient from './apiClient'
import type { ImagingInterpreterOption } from './imagingInterpretations'

export type InterpretationOverviewStatus = 'NotSent' | 'Pending' | 'Completed'
export type InterpretationOverviewPeriod =
  | 'today'
  | 'yesterday'
  | 'last7days'
  | 'last30days'
  | 'all'
  | 'custom'

export interface InterpretationOverviewQuery {
  period: InterpretationOverviewPeriod
  fromDate?: string
  toDate?: string
  clientName?: string
  clientIdNumber?: string
  accessionNumber?: string
  status?: InterpretationOverviewStatus
  modality?: string
  interpreterId?: string
  page: number
  pageSize: number
}

export interface InterpretationOverviewSummary {
  totalExams: number
  notSentCount: number
  pendingCount: number
  completedCount: number
}

export interface InterpretationOverviewItem {
  imagingOrderId: string
  imagingStudyId: string
  accessionNumber: string
  clientId: string
  clientFullName: string
  clientIdNumber: string | null
  modality: string
  receivedAt: string
  overviewStatus: InterpretationOverviewStatus
  interpretationRequestId: string | null
  actualInterpretationStatus: string | null
  requestedAt: string | null
  interpreterId: string | null
  interpreterName: string | null
  completedAt: string | null
  sentToClientAt: string | null
  hasReportPdf: boolean
}

export interface InterpretationOverviewResponse {
  summary: InterpretationOverviewSummary
  items: InterpretationOverviewItem[]
  pagination: {
    page: number
    pageSize: number
    totalCount: number
  }
}

export async function getInterpretationOverview(
  query: InterpretationOverviewQuery
): Promise<InterpretationOverviewResponse> {
  const params = new URLSearchParams({ period: query.period })
  if (query.fromDate) params.set('fromDate', query.fromDate)
  if (query.toDate) params.set('toDate', query.toDate)
  if (query.clientName) params.set('clientName', query.clientName)
  if (query.clientIdNumber) params.set('clientIdNumber', query.clientIdNumber)
  if (query.accessionNumber) params.set('accessionNumber', query.accessionNumber)
  if (query.status) params.set('status', query.status)
  if (query.modality) params.set('modality', query.modality)
  if (query.interpreterId) params.set('interpreterId', query.interpreterId)
  params.set('page', String(query.page))
  params.set('pageSize', String(query.pageSize))

  const response = await apiClient.get<InterpretationOverviewResponse>(
    `/api/imaging/interpretation-overview?${params.toString()}`
  )

  if (!response?.summary || !Array.isArray(response.items) || !response.pagination) {
    throw new Error('Invalid interpretation overview response')
  }

  return response
}

export async function getInterpretationOverviewInterpreters(): Promise<ImagingInterpreterOption[]> {
  const response = await apiClient.get<ImagingInterpreterOption[]>('/api/imaging/interpreters')
  if (!Array.isArray(response)) {
    throw new Error('Invalid interpreter list response')
  }
  return response
}
