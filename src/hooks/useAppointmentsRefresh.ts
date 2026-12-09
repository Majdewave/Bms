import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { appointmentsService, type Appointment } from '@/api/appointmentsService'

export function useAppointmentsRefresh(
  setAppointments: Dispatch<SetStateAction<Appointment[]>>,
) {
  const [initialLoading, setInitialLoading] = useState(true)
  const [backgroundRefreshing, setBackgroundRefreshing] = useState(false)
  const refreshInFlight = useRef<Promise<void> | null>(null)
  const refreshRequested = useRef(false)

  const loadData = useCallback(async (isInitialLoad = false) => {
    if (refreshInFlight.current) {
      refreshRequested.current = true
      return refreshInFlight.current
    }

    if (isInitialLoad) {
      setInitialLoading(true)
    } else {
      setBackgroundRefreshing(true)
    }

    const refresh = async () => {
      do {
        refreshRequested.current = false
        try {
          const result = await appointmentsService.getAppointments()
          setAppointments(result?.data ?? [])
        } catch (error) {
          console.error(error)
        }
      } while (refreshRequested.current)
    }

    const refreshPromise = refresh()
    refreshInFlight.current = refreshPromise

    try {
      await refreshPromise
    } finally {
      if (refreshInFlight.current === refreshPromise) {
        refreshInFlight.current = null
        if (isInitialLoad) {
          setInitialLoading(false)
        } else {
          setBackgroundRefreshing(false)
        }
      }
    }
  }, [setAppointments])

  return { initialLoading, backgroundRefreshing, loadData }
}
