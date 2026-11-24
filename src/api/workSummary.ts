import { delNoContent, get, post, put } from './apiClient'

export interface StaffWorkSession {
  id: string
  userId: string
  clockInAt: string
  clockOutAt: string | null
  createdAt: string
  updatedAt: string
  lastCorrectedByUserId: string | null
  lastCorrectedAt: string | null
  correctionReason: string | null
}

export interface AttendanceRosterMember {
  userId: string
  fullName: string
  role: 'Staff' | 'Technician'
  roleLabel?: string | null
  isWorking: boolean
  workingSince: string | null
  openSessionId: string | null
  todayCompletedMinutes: number
}

export type TechnicianPaymentMethod = 'PerExam' | 'Hourly'

export interface TechnicianPayrollSettings {
  technicianUserId: string
  paymentMethod: TechnicianPaymentMethod
  hourlyRate: number | null
  currency: string
  effectiveAt: string | null
}

export interface StaffHoursSummary {
  staffUserId: string
  fromUtc: string
  toUtc: string
  sessions: Array<{
    sessionId: string
    sessionDate: string
    clockInAt: string
    clockOutAt: string
    workedMinutesInRange: number
  }>
  completedSessions: number
  workingDays: number
  totalWorkedMinutes: number
  hourlyRate: number | null
  hourlyRateCurrency: string | null
  payableByCurrency: Array<{ currency: string; amount: number }>
}

export interface StaffPayrollSettings {
  staffUserId: string
  hourlyRate: number | null
  currency: string
  effectiveAt: string | null
}

export interface InterpreterRate {
  id: string
  interpreterUserId: string
  interpreterName: string
  modality: string
  amount: number
  currency: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface InterpreterWorkSummary {
  interpreterUserId: string
  fromUtc: string
  toUtc: string
  items: Array<{
    id: string
    interpretationRequestId: string
    imagingOrderId: string
    imagingStudyId: string
    completedAt: string
    accessionNumber: string
    originalModality: string
    payrollModality: string | null
    rateAmount: number | null
    currency: string | null
  }>
  totalInterpretations: number
  interpretationsWithRate: number
  interpretationsWithoutRate: number
  countsByPayrollModality: Array<{ payrollModality: string | null; count: number }>
  payableByCurrency: Array<{ currency: string; amount: number }>
}

export interface TechnicianRate {
  id: string
  technicianUserId: string
  technicianName: string
  modality: string
  amount: number
  currency: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface TechnicianWorkSummary {
  technicianUserId: string
  fromUtc: string
  toUtc: string
  paymentMethod: TechnicianPaymentMethod
  hourlyRate: number | null
  hourlyRateCurrency: string | null
  completedWorkMinutes: number
  items: Array<{
    id: string
    imagingOrderId: string
    imagingStudyId: string
    performedAt: string
    accessionNumber: string
    originalModality: string
    payrollModality: string | null
    rateAmount: number | null
    currency: string | null
  }>
  totalExaminations: number
  examinationsWithRate: number
  examinationsWithoutRate: number
  countsByPayrollModality: Array<{ payrollModality: string | null; count: number }>
  payableByCurrency: Array<{ currency: string; amount: number }>
}

export interface WorkSummaryOverviewMember {
  userId: string
  fullName: string
  role: 'Staff' | 'Interpreter' | 'Technician'
  roleLabel?: string | null
  workingDays: number | null
  completedSessions: number | null
  totalWorkedMinutes: number | null
  isClockedIn: boolean | null
  clockInAt: string | null
  totalInterpretations: number | null
  interpretationsWithRate: number | null
  interpretationsWithoutRate: number | null
  xRayCount: number | null
  usCount: number | null
  payableByCurrency: Array<{ currency: string; amount: number }>
  totalExaminations: number | null
  examinationsWithRate: number | null
  examinationsWithoutRate: number | null
  paymentMethod: TechnicianPaymentMethod | null
  hourlyRate: number | null
  hourlyRateCurrency: string | null
}

export interface WorkSummaryOverview {
  fromUtc: string
  toUtc: string
  memberCount: number
  workingDays: number
  completedSessions: number
  totalWorkedMinutes: number
  totalInterpretations: number
  interpretationsWithRate: number
  interpretationsWithoutRate: number
  payableByCurrency: Array<{ currency: string; amount: number }>
  members: WorkSummaryOverviewMember[]
}

const rangeQuery = (fromUtc: string, toUtc: string) =>
  new URLSearchParams({ fromUtc, toUtc }).toString()

export const getWorkSummaryOverview = (fromUtc: string, toUtc: string) =>
  get<WorkSummaryOverview>(`/api/work-summary/overview?${rangeQuery(fromUtc, toUtc)}`)

export const getStaffHours = (userId: string, fromUtc: string, toUtc: string) =>
  get<StaffHoursSummary>(
    `/api/work-summary/staff/${encodeURIComponent(userId)}/hours?${rangeQuery(fromUtc, toUtc)}`,
  )

export const getStaffPayrollSettings = (userId: string) =>
  get<StaffPayrollSettings>(
    `/api/work-summary/staff/${encodeURIComponent(userId)}/payroll-settings`,
  )

export const updateStaffPayrollSettings = (userId: string, hourlyRate: number | null) =>
  put<StaffPayrollSettings>(
    `/api/work-summary/staff/${encodeURIComponent(userId)}/payroll-settings`,
    { hourlyRate },
  )

export const correctUserSession = (
  userId: string,
  sessionId: string,
  clockInAt: string,
  clockOutAt: string,
  reason: string,
) =>
  put<StaffWorkSession>(
    `/api/work-summary/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}`,
    { clockInAt, clockOutAt, reason },
  )

export const getStaffAttendanceRoster = (fromUtc: string, toUtc: string) =>
  get<AttendanceRosterMember[]>(
    `/api/work-summary/attendance/staff?${rangeQuery(fromUtc, toUtc)}`,
  )

export const getTechnicianAttendanceRoster = (fromUtc: string, toUtc: string) =>
  get<AttendanceRosterMember[]>(
    `/api/work-summary/attendance/technicians?${rangeQuery(fromUtc, toUtc)}`,
  )

export const startStaffAttendance = (userId: string) =>
  post<StaffWorkSession>(`/api/work-summary/attendance/staff/${encodeURIComponent(userId)}/start`)

export const endStaffAttendance = (userId: string) =>
  post<StaffWorkSession>(`/api/work-summary/attendance/staff/${encodeURIComponent(userId)}/end`)

export const startTechnicianAttendance = (userId: string) =>
  post<StaffWorkSession>(`/api/work-summary/technicians/${encodeURIComponent(userId)}/attendance/start`)

export const endTechnicianAttendance = (userId: string) =>
  post<StaffWorkSession>(`/api/work-summary/technicians/${encodeURIComponent(userId)}/attendance/end`)

export const getInterpreterRates = () =>
  get<InterpreterRate[]>('/api/work-summary/interpreter-rates')

export const setInterpreterRate = (userId: string, modality: 'XRay' | 'US', amount: number) =>
  put<InterpreterRate>(
    `/api/work-summary/interpreters/${encodeURIComponent(userId)}/rates/${modality}`,
    { amount },
  )

export const deactivateInterpreterRate = (rateId: string) =>
  delNoContent(`/api/work-summary/interpreter-rates/${encodeURIComponent(rateId)}`)

export const getInterpreterWork = (userId: string, fromUtc: string, toUtc: string) =>
  get<InterpreterWorkSummary>(
    `/api/work-summary/interpreters/${encodeURIComponent(userId)}/work?${rangeQuery(fromUtc, toUtc)}`,
  )

export const getTechnicianRates = () =>
  get<TechnicianRate[]>('/api/work-summary/technician-rates')

export const setTechnicianRate = (userId: string, modality: 'XRay' | 'US', amount: number) =>
  put<TechnicianRate>(
    `/api/work-summary/technicians/${encodeURIComponent(userId)}/rates/${modality}`,
    { amount },
  )

export const deactivateTechnicianRate = (rateId: string) =>
  delNoContent(`/api/work-summary/technician-rates/${encodeURIComponent(rateId)}`)

export const getTechnicianWork = (userId: string, fromUtc: string, toUtc: string) =>
  get<TechnicianWorkSummary>(
    `/api/work-summary/technicians/${encodeURIComponent(userId)}/work?${rangeQuery(fromUtc, toUtc)}`,
  )

export const getTechnicianPayrollSettings = (userId: string) =>
  get<TechnicianPayrollSettings>(
    `/api/work-summary/technicians/${encodeURIComponent(userId)}/payroll-settings`,
  )

export const updateTechnicianPayrollSettings = (
  userId: string,
  paymentMethod: TechnicianPaymentMethod,
  hourlyRate: number | null,
) =>
  put<TechnicianPayrollSettings>(
    `/api/work-summary/technicians/${encodeURIComponent(userId)}/payroll-settings`,
    { paymentMethod, hourlyRate },
  )
