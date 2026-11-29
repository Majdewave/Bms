import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import * as apiClient from '@/api/apiClient'
import { useAuth } from '@/contexts/AuthContext'

export interface Features {
  reportsEnabled: boolean
  invoicesEnabled: boolean
  quotesEnabled: boolean
  prescriptionsEnabled: boolean
  drugsEnabled: boolean
  beforeAfterPhotosEnabled: boolean
  visitSummariesEnabled: boolean
  teamChatEnabled: boolean
  queueDisplayEnabled: boolean
  whatsAppEnabled: boolean
  notDocumentedEnabled: boolean
  medicalImagingEnabled: boolean
  attendanceEnabled: boolean
}

interface FeatureContextType {
  features: Features | null
  loading: boolean
  reload: () => void
}

const FeatureContext = createContext<FeatureContextType>({
  features: null,
  loading: true,
  reload: () => {},
})

export const useFeatures = () => useContext(FeatureContext)

const areFeaturesEqual = (a: Features | null, b: Features) => {
  if (!a) return false
  return (
    a.reportsEnabled === b.reportsEnabled &&
    a.invoicesEnabled === b.invoicesEnabled &&
    a.quotesEnabled === b.quotesEnabled &&
    a.prescriptionsEnabled === b.prescriptionsEnabled &&
    a.drugsEnabled === b.drugsEnabled &&
    a.beforeAfterPhotosEnabled === b.beforeAfterPhotosEnabled &&
    a.visitSummariesEnabled === b.visitSummariesEnabled &&
    a.teamChatEnabled === b.teamChatEnabled &&
    a.queueDisplayEnabled === b.queueDisplayEnabled &&
    a.whatsAppEnabled === b.whatsAppEnabled &&
    a.notDocumentedEnabled === b.notDocumentedEnabled &&
    a.medicalImagingEnabled === b.medicalImagingEnabled &&
    a.attendanceEnabled === b.attendanceEnabled
  )
}

export function FeatureProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth()
  const tenantIdentity = user
    ? `${user.id}:${user.businessId ?? localStorage.getItem('tenantId') ?? ''}`
    : null
  const [featureState, setFeatureState] = useState<{ tenantIdentity: string; features: Features } | null>(null)
  const [failedTenantIdentity, setFailedTenantIdentity] = useState<string | null>(null)
  const [isFetching, setIsFetching] = useState(false)
  const loadedTenantIdentityRef = useRef<string | null>(null)
  const currentTenantIdentityRef = useRef(tenantIdentity)
  const requestIdRef = useRef(0)
  currentTenantIdentityRef.current = tenantIdentity

  const load = useCallback(
    async (force = false) => {
      if (authLoading || !user || !tenantIdentity) return

      if (!force && loadedTenantIdentityRef.current === tenantIdentity) {
        return
      }

      const requestId = ++requestIdRef.current
      setIsFetching(true)
      setFailedTenantIdentity(null)

      try {
        const response = await apiClient.get<Omit<Features, 'attendanceEnabled'> & { attendanceEnabled?: boolean }>('/api/features/commercial-capabilities')
        const data: Features = { ...response, attendanceEnabled: response.attendanceEnabled ?? false }

        if (requestId !== requestIdRef.current || currentTenantIdentityRef.current !== tenantIdentity) return
        setFeatureState((prev) => (
          prev?.tenantIdentity === tenantIdentity && areFeaturesEqual(prev.features, data)
            ? prev
            : { tenantIdentity, features: data }
        ))
        loadedTenantIdentityRef.current = tenantIdentity
      } catch (error) {
        if (requestId !== requestIdRef.current || currentTenantIdentityRef.current !== tenantIdentity) return
        console.error('FEATURES LOAD ERROR:', error)
        setFeatureState(null)
        setFailedTenantIdentity(tenantIdentity)
      } finally {
        if (requestId === requestIdRef.current && currentTenantIdentityRef.current === tenantIdentity) {
          setIsFetching(false)
        }
      }
    },
    [authLoading, user, tenantIdentity]
  )

  useEffect(() => {
    if (authLoading) return

    if (!user) {
      requestIdRef.current += 1
      loadedTenantIdentityRef.current = null
      setFeatureState(null)
      setFailedTenantIdentity(null)
      setIsFetching(false)
      return
    }

    void load()
  }, [authLoading, user, tenantIdentity, load])

  const reload = useCallback(() => {
    void load(true)
  }, [load])

  const features = featureState?.tenantIdentity === tenantIdentity ? featureState.features : null
  const isLoading = authLoading ||
    isFetching ||
    (!!tenantIdentity && !features && failedTenantIdentity !== tenantIdentity)

  const value = useMemo(
    () => ({ features, loading: isLoading, reload }),
    [features, isLoading, reload]
  )

  return (
    <FeatureContext.Provider value={value}>
      {children}
    </FeatureContext.Provider>
  )
}