import * as apiClient from './apiClient'

export const isAttendanceEntitled = async (): Promise<boolean> => {
  const result = await apiClient.get<{ entitled: boolean }>('/api/features/attendance-entitlement')
  return result.entitled === true
}
