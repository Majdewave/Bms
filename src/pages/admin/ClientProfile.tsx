import { Suspense, lazy, useEffect, useRef, useState } from "react"
import { useParams, useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { AlertCircle, CheckCircle, ChevronDown, ClipboardList, Download, Edit, Eye, FileCheck, FileText, Image as ImageIcon, Loader2, MessageSquare, Pill, Printer, Trash2, User } from "lucide-react"
import { visitSummariesService, type VisitSummary } from '@/api/visitSummaries'
import { clientsService, imagingService, invoicesService } from '@/api'
import type { Invoice } from '@/api/invoices'
import { formatInvoiceCalendarDate } from '@/utils/invoiceCalendarDate'
import {deleteImagingOrder,deleteInterpretationRequest, exportStudyMedia, getClientImagingCases, getImagingOrderReferralDocument, updateImagingOrderTechnicianNotes, type ClientImagingCase, type ImagingStudyHierarchy, type ImagingStudySummary,} from '@/api/imaging'
import { useAuth } from "@/contexts/AuthContext"
import { useTenant } from '@/contexts/TenantContext'
import { HEALTH_FUND_CODES } from '@/api/clients'
import { useDepartmentFeatures } from "@/contexts/DepartmentFeatureContext"
import { useFeatures } from "@/contexts/FeatureContext"
import { getDepartmentFeatureEnabled } from "@/api/departmentFeatureCheck"
import { servicesService, type BusinessService } from "@/api/servicesService"
import * as apiClient from "@/api/apiClient"
import { ApiError } from "@/api/apiClient"
import DrugAutocomplete from '@/components/DrugAutocomplete'
import ClientBeforeAfterPhotos from '@/components/ClientBeforeAfterPhotos'
import DicomViewerErrorBoundary from '@/components/imaging/DicomViewerErrorBoundary'
import { consentsApi, type SignedConsent } from '@/api/consents'
import { getImagingModalityLabel } from '@/utils/imaging'
import {
  createInterpretationRequest,
  getInterpretationRequest,
  getClinicInterpretationPdf,
  getImagingInterpreters,
  type InterpretationRequest,
  type ImagingInterpreterOption,
} from '@/api/imagingInterpretations'
import InterpretationDeliveryStatus from '@/components/imaging/InterpretationDeliveryStatus'
import RichInterpretationEditor from '@/components/interpreter/RichInterpretationEditor'

const DicomViewer = lazy(() => import('@/components/imaging/DicomViewer'))

interface Client {
  id: string
  fullName: string
  email: string
  phone: string
  idNumber?: string
  birthDate?: string
  healthFund?: string | null
  healthFundOther?: string | null
  address?: string
  internalNote?: string
  lastVisit?: string | null
  createdAt?: string
  isActive: boolean
}

interface Note {
  id: string
  content: string
  createdAt: string
}

interface Prescription {
  id: string
  date: string
  doctorName: string
  drugs?: Array<string | { drugId?: string; name?: string; dosage?: string; frequency?: string; duration?: string; display: string }>
  instructions?: string
  notes?: string
  nationalId?: string
  signature?: string
}

type PrescriptionDrugInput = {
  drugId: string
  name: string
  dosage: string
  display: string
  frequency?: string
  duration?: string
}

const emptyPrescriptionDrug = (): PrescriptionDrugInput => ({
  drugId: '',
  name: '',
  dosage: '',
  display: '',
})

const pickString = (...values: unknown[]): string => {
  for (const value of values) {
    if (typeof value === 'string') {
      return value
    }
  }
  return ''
}

const normalizePrescriptionDrug = (raw: any): string | PrescriptionDrugInput | null => {
  if (typeof raw === 'string') {
    return raw.trim()
  }

  if (!raw || typeof raw !== 'object') {
    return null
  }

  const name = pickString(raw.name, raw.Name, raw.drugName, raw.DrugName)
  const dosage = pickString(raw.dosage, raw.Dosage)
  const frequency = pickString(raw.frequency, raw.Frequency)
  const duration = pickString(raw.duration, raw.Duration)
  const explicitDisplay = pickString(raw.display, raw.Display, raw.text, raw.Text)
  const compositeDisplay = [name, dosage, frequency, duration].filter(Boolean).join(' ').trim()
  const display = explicitDisplay || compositeDisplay || name

  if (!display) {
    return null
  }

  return {
    drugId: pickString(raw.drugId, raw.DrugId, raw.id, raw.Id) || 'custom',
    name: name || display,
    dosage,
    frequency,
    duration,
    display,
  }
}

const normalizePrescription = (raw: any): Prescription => {
  const item = raw?.data ?? raw
  const rawDrugs = item?.drugs ?? item?.Drugs ?? item?.medications ?? item?.Medications
  const drugs = Array.isArray(rawDrugs)
    ? rawDrugs
        .map(normalizePrescriptionDrug)
        .filter((drug): drug is string | PrescriptionDrugInput => Boolean(drug))
    : []

  return {
    id: pickString(item?.id, item?.Id),
    date: pickString(item?.date, item?.Date, item?.prescriptionDate, item?.PrescriptionDate),
    doctorName: pickString(item?.doctorName, item?.DoctorName, item?.staffName, item?.StaffName),
    drugs,
    instructions: pickString(item?.instructions, item?.Instructions, item?.usageInstructions, item?.UsageInstructions),
    notes: pickString(item?.notes, item?.Notes),
    nationalId: pickString(item?.nationalId, item?.NationalId, item?.idNumber, item?.IdNumber),
    signature: pickString(item?.signature, item?.Signature),
  }
}

const parsePrescriptionNotes = (rawNotes?: string | null) => {
  const parts = (rawNotes || '')
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean)

  let nationalId = ''
  let signature = ''
  const freeNotes: string[] = []

  for (const part of parts) {
    if (part.startsWith('ת.ז:')) {
      nationalId = part.replace('ת.ז:', '').trim()
      continue
    }

    if (part.toLowerCase().startsWith('id:')) {
      nationalId = part.slice(3).trim()
      continue
    }

    if (part.startsWith('חתימה:')) {
      signature = part.replace('חתימה:', '').trim()
      continue
    }

    if (part.toLowerCase().startsWith('signature:')) {
      signature = part.slice(10).trim()
      continue
    }

    freeNotes.push(part)
  }

  return {
    nationalId,
    signature,
    notes: freeNotes.join(' | '),
  }
}

interface CurrentStaff {
  id: string
   fullName?: string
  stampUrl?: string
  useStamp?: boolean
}

type ConsentViewRecord = SignedConsent & {
  clientSignatureUrl?: string | null
  doctorSignatureUrl?: string | null
}

export default function ClientProfile() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()
  const { user } = useAuth()
  const { productType } = useTenant()
  const isBusiness = productType === 'business'

  const isAdmin = user?.role === "admin"
  const isRTL = i18n.language === "he" || i18n.language === "ar"
  const { departmentFeatures } = useDepartmentFeatures()
  const { features } = useFeatures()
  const canUseMedicalImaging = features?.medicalImagingEnabled === true
  const [currentStaff, setCurrentStaff] = useState<CurrentStaff | null>(null)
  const stampSrc = currentStaff?.stampUrl
    ? (currentStaff.stampUrl.startsWith('http')
      ? currentStaff.stampUrl
      : `${(import.meta as any).env.VITE_API_URL || ''}${currentStaff.stampUrl}`)
    : null

  const [client, setClient] = useState<Client | null>(null)
  const [notes, setNotes] = useState<Note[]>([])
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([])
  const [photosCount, setPhotosCount] = useState(0)
  const [signedConsents, setSignedConsents] = useState<SignedConsent[]>([])
  const [selectedConsent, setSelectedConsent] = useState<ConsentViewRecord | null>(null)
  const [isConsentModalOpen, setIsConsentModalOpen] = useState(false)
  const [drugs, setDrugs] = useState<PrescriptionDrugInput[]>([emptyPrescriptionDrug()])
  const [loading, setLoading] = useState(true)
  const [editingClient, setEditingClient] = useState(false)
  const [savingClient, setSavingClient] = useState(false)
  const [checkingClientIdNumber, setCheckingClientIdNumber] = useState(false)
  const [duplicateClientName, setDuplicateClientName] = useState<string | null>(null)
  const [showDuplicateClientModal, setShowDuplicateClientModal] = useState(false)
  const [clientIdNumberError, setClientIdNumberError] = useState<string | null>(null)
  const lastCheckedClientIdNumber = useRef('')
  const [newNote, setNewNote] = useState("")
  const [showPrescriptionModal, setShowPrescriptionModal] = useState(false)
  const [prescriptionMode, setPrescriptionMode] = useState<'create' | 'edit'>('create')
  const [editingPrescriptionId, setEditingPrescriptionId] = useState<string | null>(null)
  const [loadingPrescriptionData, setLoadingPrescriptionData] = useState(false)
  const [savingPrescription, setSavingPrescription] = useState(false)
  const [instructions, setInstructions] = useState("")
  const [prescriptionNotes, setPrescriptionNotes] = useState("")
  // drugs input validation state
  const [errors, setErrors] = useState({
    drugs: false
  })
  const [openSections, setOpenSections] = useState<string[]>([])
  const [visitSummaries, setVisitSummaries] = useState<VisitSummary[]>([])
  const [clientInvoices, setClientInvoices] = useState<Invoice[]>([])
  const [imagingStudies, setImagingStudies] = useState<ImagingStudySummary[]>([])
  const [imagingCases, setImagingCases] = useState<ClientImagingCase[]>([])
  const [selectedImagingCase, setSelectedImagingCase] = useState<ClientImagingCase | null>(null)
  const [imagingFilter, setImagingFilter] = useState<'all' | 'ultrasound' | 'xray'>('all')
  const [selectedStudy, setSelectedStudy] = useState<ImagingStudyHierarchy | null>(null)
  const [selectedSeriesIndex, setSelectedSeriesIndex] = useState(0)
  const [selectedInstanceIndex, setSelectedInstanceIndex] = useState(0)
  const [isViewerOpen, setIsViewerOpen] = useState(false)
  const [imagingLoading, setImagingLoading] = useState(false)
  const [isDownloadingStudy, setIsDownloadingStudy] = useState(false)
  const [studyDownloadError, setStudyDownloadError] = useState<string | null>(null)
  const [isExportingMedia, setIsExportingMedia] = useState(false)
  const [studyMediaExportError, setStudyMediaExportError] = useState<string | null>(null)
  const mediaExportInProgress = useRef(false)
  const [viewingReferral, setViewingReferral] = useState(false)
  const [technicianNotes, setTechnicianNotes] = useState('')
  const [savingTechnicianNotes, setSavingTechnicianNotes] = useState(false)
  const [technicianNotesStatus, setTechnicianNotesStatus] = useState<'success' | 'error' | null>(null)
  const [interpreters, setInterpreters] = useState<ImagingInterpreterOption[]>([])
  const [selectedInterpreterId, setSelectedInterpreterId] = useState('')
  const [interpretationRequest, setInterpretationRequest] = useState<InterpretationRequest | null>(null)
  const [interpretationLoading, setInterpretationLoading] = useState(false)
  const [sendingInterpretation, setSendingInterpretation] = useState(false)
  const [interpretationError, setInterpretationError] = useState<string | null>(null)
  const [showInterpretationReport, setShowInterpretationReport] = useState(false)
  const [interpretationPdfLoading, setInterpretationPdfLoading] = useState(false)
  const [interpretationPdfError, setInterpretationPdfError] = useState<string | null>(null)
  const [invoicesLoading, setInvoicesLoading] = useState(false)
  const [services, setServices] = useState<BusinessService[]>([])
  const [sendForInterpretationEnabled, setSendForInterpretationEnabled] = useState(false)
  const [prescriptionForm, setPrescriptionForm] = useState({
    date: new Date().toISOString().split('T')[0],
    nationalId: '',
    doctorName: '',
    signature: '',
  })

  useEffect(() => {
    setTechnicianNotes(selectedImagingCase?.technicianNotes ?? '')
    setTechnicianNotesStatus(null)
  }, [selectedImagingCase?.id, selectedImagingCase?.technicianNotes])

  const toggleSection = (sectionId: string) => {
    setOpenSections((prev) =>
      prev.includes(sectionId)
        ? prev.filter((id) => id !== sectionId)
        : [...prev, sectionId]
    )
  }
  const isImagingOpen = openSections.includes('imaging')

  const getImagingCategory = (modality: string) =>
    modality.toUpperCase() === 'US' ? 'ultrasound' : 'xray'

  const filteredImagingCases = imagingCases.filter((imagingCase) =>
    imagingFilter === 'all' || getImagingCategory(imagingCase.modality) === imagingFilter
  )

  const imagingCategoryLabel = (modality: string) =>
    getImagingCategory(modality) === 'ultrasound'
      ? t('imaging.filters.ultrasound')
      : t('imaging.filters.xray')

  useEffect(() => {
    if (filteredImagingCases.length === 0) {
      setSelectedImagingCase(null)
      setSelectedStudy(null)
      setSelectedSeriesIndex(0)
      setSelectedInstanceIndex(0)
      return
    }

    if (selectedImagingCase && filteredImagingCases.some((imagingCase) => imagingCase.id === selectedImagingCase.id)) {
      return
    }

    setSelectedImagingCase(filteredImagingCases[0])
    setSelectedStudy(null)
    setSelectedSeriesIndex(0)
    setSelectedInstanceIndex(0)
  }, [imagingCases, imagingFilter])

  const reloadConsents = async (clientId = id) => {
    if (!clientId || clientId === 'new') return

    try {
      const consentsData = await consentsApi.getSignedByClient(clientId)
      setSignedConsents(Array.isArray(consentsData) ? consentsData : [])
    } catch (error) {
      console.error('Failed loading consents:', error)
      setSignedConsents([])
    }
  }

  useEffect(() => {
    if (!showPrescriptionModal || !client || prescriptionMode === 'edit') return

    setPrescriptionForm((prev) => ({
      ...prev,
      nationalId: client.idNumber ?? '',
    }))
  }, [showPrescriptionModal, client, prescriptionMode])

  /* ================================
     LOAD DATA
  ================================ */

  useEffect(() => {
    const loadData = async () => {

      if (!id) {
        setLoading(false)
        return
      }

      /* חשוב: אם זה /clients/new לא לקרוא ל-API */
      if (id === "new") {
        setLoading(false)
        return
      }

      try {
        const clientData = await apiClient.get<Client>(
          `/api/clients/${id}`
        )

        setClient(
          clientData
            ? {
                ...clientData,
                idNumber: clientData.idNumber ?? "",
              }
            : null
        )

        const notesData = await apiClient.get<Note[]>(
          `/api/notes?clientId=${id}`
        )

        const prescriptionsData = departmentFeatures?.prescriptionsEnabled
          ? await apiClient.get<Prescription[]>(`/api/prescriptions/client/${id}`)
          : []
        setNotes(Array.isArray(notesData) ? notesData : [])
        
        // Remove duplicates from fetched prescriptions
        const unique = Array.isArray(prescriptionsData)
          ? prescriptionsData.filter(
              (v, i, arr) => arr.findIndex(x => x.id === v.id) === i
            )
          : []

        setPrescriptions(unique.map(normalizePrescription))
        if (departmentFeatures?.consentFormsEnabled) {
          await reloadConsents(id)
        } else {
          setSignedConsents([])
        }

      } catch (err) {
        console.error("Load client failed:", err)
      } finally {
        setLoading(false)
      }
    }

    loadData()
  }, [id, departmentFeatures?.prescriptionsEnabled, departmentFeatures?.consentFormsEnabled])

  useEffect(() => {
  if (prescriptionMode !== 'edit' && currentStaff?.fullName && !prescriptionForm.doctorName) {
    setPrescriptionForm(prev => ({
      ...prev,
      doctorName: currentStaff.fullName!,
    }))
  }
}, [currentStaff, prescriptionForm.doctorName, prescriptionMode])


  useEffect(() => {
    const loadCurrentStaff = async () => {
      if (!user?.id) {
        setCurrentStaff(null)
        return
      }

      try {
        const me = await apiClient.get<{
          id: string
          name?: string
          stampUrl?: string
          useStamp?: boolean
        }>('/api/auth/me')

        setCurrentStaff(me ? {
          id: me.id,
          fullName: me.name,
          stampUrl: me.stampUrl,
          useStamp: me.useStamp,
        } : null)
      } catch (error) {
        console.error('Load current staff failed:', error)
        setCurrentStaff(null)
      }
    }

    loadCurrentStaff()
  }, [user?.id])

  const addDrug = () => {
    setDrugs(prev => [...prev, emptyPrescriptionDrug()]);
  }

  const removeDrug = (index: number) => {
    setDrugs(prev => {
      const updated =
        prev.length === 1
          ? [emptyPrescriptionDrug()]
          : prev.filter((_, i) => i !== index);

      const hasDrug = updated.some(d => d.display.trim() !== '');

      if (hasDrug) {
        setErrors({ drugs: false });
      }

      return updated;
    });
  }

  const updateDrug = (index: number, drugObj: PrescriptionDrugInput) => {
    setDrugs(prev => prev.map((d, i) => (i === index ? drugObj : d)));
  }

  const formatDate = (date?: string | null) =>
    date ? new Date(date).toLocaleString(i18n.language) : "-"

  const getCounterClass = (count: number) =>
    `text-xs px-2 py-0.5 rounded-full ${
      count > 0 ? 'bg-blue-100 text-blue-600' : 'bg-gray-200 text-gray-500'
    }`

  // Visit Summaries count
  const visitSummariesCount = visitSummaries.length
  // Load visit summaries when section is expanded
useEffect(() => {
  if (!departmentFeatures?.visitSummariesEnabled) {
    setVisitSummaries([]);
    return;
  }

  if (!client?.id) return;

  visitSummariesService.getByClientId(client.id)
    .then((data) => {
      setVisitSummaries(Array.isArray(data) ? data : []);
    })
    .catch((err) => {
      console.error('Visit summaries failed:', err);
      setVisitSummaries([]);
    });
}, [client?.id, departmentFeatures?.visitSummariesEnabled]);


useEffect(() => {
  if (!departmentFeatures?.visitSummariesEnabled) {
    return;
  }

  if (!client?.id) return;
  if (!openSections.includes('visitSummaries')) return;

  visitSummariesService.getByClientId(client.id)
    .then((data) => setVisitSummaries(Array.isArray(data) ? data : []))
    .catch(() => setVisitSummaries([]));
}, [openSections, client?.id, departmentFeatures?.visitSummariesEnabled]);

  useEffect(() => {
    const loadClientInvoices = async () => {
      if (!client?.id || !openSections.includes('invoices')) {
        return
      }

      setInvoicesLoading(true)
      try {
        const invoices = await invoicesService.getInvoices()
        const filtered = invoices
          .filter((invoice) => invoice.clientId === client.id)
          .sort((a, b) => new Date(b.invoiceDate).getTime() - new Date(a.invoiceDate).getTime())

        setClientInvoices(filtered)
      } catch (error) {
        console.error('Failed to load client invoices:', error)
        setClientInvoices([])
      } finally {
        setInvoicesLoading(false)
      }
    }

    void loadClientInvoices()
  }, [client?.id, openSections])

  useEffect(() => {
    const loadImagingStudies = async () => {
    if (
      !client?.id ||
      !isImagingOpen ||
      !canUseMedicalImaging
    ) {
      if (!canUseMedicalImaging) {
        setImagingStudies([])
        setImagingCases([])
        setSelectedImagingCase(null)
        setSelectedStudy(null)
        setImagingLoading(false)
      }
      return
    }

      setImagingLoading(true)
      try {
        const [orders, studies] = await Promise.all([
          getClientImagingCases(client.id),
          imagingService.getClientImagingStudies(client.id),
        ])
        const sortedStudies = Array.isArray(studies) ? studies : []
        const orderCases = Array.isArray(orders) ? orders : []
        const legacyCases: ClientImagingCase[] = sortedStudies
          .filter((study) => !study.imagingOrderId)
          .map((study) => ({
            id: `legacy-${study.id}`,
            clientId: client.id,
            appointmentId: '',
            accessionNumber: study.accessionNumber,
            modality: study.modality,
            status: study.status,
            scheduledStartTime: study.receivedAt,
            createdAt: study.createdAt,
            study,
          }))
        const cases = [...orderCases, ...legacyCases]
        setImagingStudies(sortedStudies)
        setImagingCases(cases)

        if (cases.length === 0) {
          setSelectedStudy(null)
          setSelectedImagingCase(null)
          setSelectedSeriesIndex(0)
          setSelectedInstanceIndex(0)
          return
        }

        const firstCase = cases[0]
        setSelectedImagingCase(firstCase)
        if (firstCase.study) {
          const hierarchy = await imagingService.getStudyHierarchy(firstCase.study.id)
          setSelectedStudy(hierarchy)
        } else {
          setSelectedStudy(null)
        }
        setSelectedSeriesIndex(0)
        setSelectedInstanceIndex(0)
      } catch (error) {
        console.error('Failed to load imaging studies:', error)
        setImagingStudies([])
        setImagingCases([])
        setSelectedImagingCase(null)
        setSelectedStudy(null)
      } finally {
        setImagingLoading(false)
      }
    }

    void loadImagingStudies()
  }, [client?.id, isImagingOpen, canUseMedicalImaging])

  // Load services once to resolve the department for the currently selected imaging case (no departmentId exists on ClientImagingCase itself).
  useEffect(() => {
    let cancelled = false
    void servicesService.getServices().then((data) => {
      if (!cancelled) setServices(Array.isArray(data) ? data : [])
    }).catch((error) => {
      console.error('Failed to load services for imaging department resolution:', error)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Gate only the "start new" action (Send for interpretation) on the department-specific medicalImagingEnabled value. Fail closed until resolved.
  useEffect(() => {
    setSendForInterpretationEnabled(false)

    if (
      !selectedImagingCase ||
      !['US', 'DX', 'CR'].includes(selectedImagingCase.modality) ||
      selectedImagingCase.id.startsWith('legacy-')
    ) {
      return
    }

    const service = services.find((s) => s.id === selectedImagingCase.serviceId)
    if (!service?.departmentId) {
      return
    }

    let cancelled = false
    void getDepartmentFeatureEnabled('medicalImagingEnabled', service.departmentId).then((enabled) => {
      if (!cancelled) setSendForInterpretationEnabled(enabled)
    })

    return () => {
      cancelled = true
    }
  }, [selectedImagingCase, services])

  useEffect(() => {
    let cancelled = false

    const loadInterpretationData = async () => {
      setInterpretationRequest(null)
      setSelectedInterpreterId('')
      setInterpretationError(null)
      setShowInterpretationReport(false)

      if (
        !selectedImagingCase ||
        !['US', 'DX', 'CR'].includes(selectedImagingCase.modality) ||
        selectedImagingCase.id.startsWith('legacy-') ||
        !selectedStudy
      ) {
        setInterpreters([])
        setInterpretationLoading(false)
        return
      }

      setInterpretationLoading(true)

      try {
        try {
          const existingRequest = await getInterpretationRequest(
            selectedImagingCase.id
          )

          if (!cancelled) {
            setInterpretationRequest(existingRequest)
            setInterpreters([])
          }

          return
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 404) {
            throw error
          }
        }

        const staff = await getImagingInterpreters()

        if (cancelled) {
          return
        }

        setInterpreters(staff)
      } catch (error) {
        console.error('Failed to load interpretation data:', error)

        if (!cancelled) {
          setInterpretationRequest(null)
          setInterpreters([])
          setInterpretationError('לא ניתן היה לטעון את נתוני הפענוח.')
        }
      } finally {
        if (!cancelled) {
          setInterpretationLoading(false)
        }
      }
    }

    void loadInterpretationData()

    return () => {
      cancelled = true
    }
  }, [selectedImagingCase, selectedStudy])
  const getInvoiceStatusLabel = (status: Invoice['status']) => {
    if (status === 'paid') return t('admin.invoices.status.paid')
    if (status === 'pending') return t('admin.invoices.status.pending')
    if (status === 'partially_paid') return i18n.language === 'he' ? 'שולם חלקית' : i18n.language === 'ar' ? 'مدفوع جزئياً' : 'Partially Paid'
    if (status === 'cancelled') return i18n.language === 'he' ? 'בוטל' : i18n.language === 'ar' ? 'ملغي' : 'Cancelled'
    return t('common.status')
  }

  const handleInvoiceDocumentAction = async (invoice: Invoice, action: 'view' | 'download' | 'print') => {
    try {
      const blob = await invoicesService.downloadInvoice(invoice.id)
      const url = window.URL.createObjectURL(blob)

      if (action === 'download') {
        const link = document.createElement('a')
        link.href = url
        link.download = `${invoice.number}.pdf`
        document.body.appendChild(link)
        link.click()
        link.remove()
        window.URL.revokeObjectURL(url)
        return
      }

      const targetWindow = window.open(url, '_blank')
      if (targetWindow && action === 'print') {
        targetWindow.onload = () => targetWindow.print()
      }

      window.setTimeout(() => {
        window.URL.revokeObjectURL(url)
      }, 10000)
    } catch (error) {
      console.error(`Failed to ${action} invoice:`, error)
    }
  }

  const performPdfAction = (blob: Blob, fileName: string, action: 'view' | 'download' | 'print') => {
    const url = window.URL.createObjectURL(blob)

    if (action === 'download') {
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.URL.revokeObjectURL(url)
      return
    }

    const targetWindow = window.open(url, '_blank')
    if (targetWindow && action === 'print') {
      targetWindow.onload = () => targetWindow.print()
    }

    window.setTimeout(() => {
      window.URL.revokeObjectURL(url)
    }, 10000)
  }

  const fetchProtectedPdfBlob = async (url: string) => {
    const token = localStorage.getItem('token')
    if (!token) {
      throw new Error('Missing auth token')
    }

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })

    if (!response.ok) {
      const text = await response.text()
      throw new Error(text || 'Failed to load document')
    }

    return response.blob()
  }

  const handlePrescriptionDocumentAction = async (prescriptionId: string, action: 'view' | 'download' | 'print') => {
    try {
      const baseUrl = (import.meta as any).env.VITE_API_URL || ''
      const blob = await fetchProtectedPdfBlob(`${baseUrl}/api/prescriptions/${prescriptionId}/pdf`)
      performPdfAction(blob, `prescription-${prescriptionId}.pdf`, action)
    } catch (error) {
      console.error(`Failed to ${action} prescription PDF:`, error)
    }
  }

  const handleVisitSummaryDocumentAction = async (summaryId: string, action: 'view' | 'download' | 'print') => {
    try {
      const baseUrl = (import.meta as any).env.VITE_API_URL || ''
      const blob = await fetchProtectedPdfBlob(`${baseUrl}/api/VisitSummary/${summaryId}/pdf`)
      performPdfAction(blob, `visit-summary-${summaryId}.pdf`, action)
    } catch (error) {
      console.error(`Failed to ${action} visit summary PDF:`, error)
    }
  }
  /* ================================
     EDIT CLIENT
  ================================ */

  const handleClientChange = (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    if (!client) return
    const { name, value } = e.target
    setClient({ ...client, [name]: value })
  }

  const isDuplicateConflictError = (err: any) => {
    return err?.status === 409 && err?.response?.code === 'DUPLICATE_CLIENT_ID_NUMBER'
  }

  const clearClientIdDuplicateState = () => {
    setDuplicateClientName(null)
    setClientIdNumberError(null)
  }

  const applyClientIdDuplicateState = (clientName?: string | null) => {
    setDuplicateClientName(clientName || null)
    setClientIdNumberError(t('admin.clients.form.duplicateIdNumberInline'))
    setShowDuplicateClientModal(true)
  }

  const checkDuplicateClientIdNumber = async (rawIdNumber?: string | null) => {
    if (!client?.id) return false

    const normalizedIdNumber = (rawIdNumber || '').trim()

    if (!normalizedIdNumber) {
      clearClientIdDuplicateState()
      lastCheckedClientIdNumber.current = ''
      return false
    }

    if (checkingClientIdNumber || lastCheckedClientIdNumber.current === normalizedIdNumber) {
      return Boolean(clientIdNumberError)
    }

    setCheckingClientIdNumber(true)
    try {
      const result = await clientsService.checkDuplicateClientIdNumber(normalizedIdNumber, client.id)
      lastCheckedClientIdNumber.current = normalizedIdNumber
      if (result?.exists) {
        applyClientIdDuplicateState(result.clientName)
        return true
      }

      clearClientIdDuplicateState()
      return false
    } catch (err: any) {
      if (isDuplicateConflictError(err)) {
        applyClientIdDuplicateState(err?.response?.clientName)
        return true
      }
      return false
    } finally {
      setCheckingClientIdNumber(false)
    }
  }

const saveClient = async () => {
  if (!client) return

  if (!isBusiness) {
    const hasDuplicateIdNumber = await checkDuplicateClientIdNumber(client.idNumber)
    if (hasDuplicateIdNumber) {
      return
    }
  }

  setSavingClient(true)

  try {
    const payload = {
      ...client,
      idNumber: client.idNumber?.trim() || null,
      birthDate: client.birthDate || null,
      email: client.email?.trim() || null,
      address: client.address?.trim() || null,
      internalNote: client.internalNote?.trim() || null,
      healthFund: client.healthFund ?? '',
      healthFundOther: client.healthFund === 'Other' ? client.healthFundOther?.trim() || '' : '',
    }

    await apiClient.put(`/api/clients/${client.id}`, payload)

    setEditingClient(false)
  } catch (err: any) {
    if (isDuplicateConflictError(err)) {
      applyClientIdDuplicateState(err?.response?.clientName)
      return
    }
    console.error("Save failed", err)
  } finally {
    setSavingClient(false)
  }
}
  /* ================================
     STATUS TOGGLE
  ================================ */

  const handleToggleStatus = async () => {
    if (!client) return

    try {
      const updated = {
        ...client,
        isActive: !client.isActive,
      }

      await apiClient.put(`/api/clients/${client.id}`, updated)
      setClient(updated)
    } catch (err) {
      console.error("Status update failed", err)
    }
  }

  /* ================================
     NOTES
  ================================ */

  const addNote = async () => {
    if (!newNote.trim() || !id || id === "new") return

    try {
      const created = await apiClient.post<Note>(`/api/notes`, {
        clientId: id,
        content: newNote.trim(),
      })

      if (created) {
        setNotes(prev => [created, ...prev])
      }

      setNewNote("")
    } catch (err) {
      console.error("Add note failed:", err)
    }
  }

  const closePrescriptionModal = () => {
    setLoadingPrescriptionData(false)
    setPrescriptionMode('create')
    setEditingPrescriptionId(null)
    setShowPrescriptionModal(false);
  }

  const openCreatePrescriptionModal = () => {
    if (!client) return

    setPrescriptionMode('create')
    setEditingPrescriptionId(null)
    setLoadingPrescriptionData(false)
    setPrescriptionForm({
      date: new Date().toISOString().split('T')[0],
      nationalId: client.idNumber ?? '',
      doctorName: currentStaff?.fullName ?? '',
      signature: '',
    })
    setDrugs([emptyPrescriptionDrug()])
    setInstructions('')
    setPrescriptionNotes('')
    setErrors({ drugs: false })
    setShowPrescriptionModal(true)
  }

  const mapDrugsForForm = (sourceDrugs?: Prescription['drugs']) => {
    const normalized = Array.isArray(sourceDrugs)
      ? sourceDrugs
          .map(normalizePrescriptionDrug)
          .filter((drug): drug is string | PrescriptionDrugInput => Boolean(drug))
      : []

    if (normalized.length === 0) {
      return [emptyPrescriptionDrug()]
    }

    return normalized.map((drug) => {
      if (typeof drug === 'string') {
        return {
          drugId: 'custom',
          name: drug,
          dosage: '',
          display: drug,
        }
      }

      return {
        drugId: drug.drugId || 'custom',
        name: drug.name || drug.display,
        dosage: drug.dosage || '',
        frequency: drug.frequency || '',
        duration: drug.duration || '',
        display: drug.display,
      }
    })
  }

  const applyPrescriptionToForm = (prescription: Prescription) => {
    const parsedNotes = parsePrescriptionNotes(prescription.notes)
    const dateOnly = (prescription.date || '').includes('T')
      ? prescription.date.split('T')[0]
      : prescription.date || new Date().toISOString().split('T')[0]

    setPrescriptionForm({
      date: dateOnly,
      nationalId: prescription.nationalId || parsedNotes.nationalId || client?.idNumber || '',
      doctorName: prescription.doctorName || currentStaff?.fullName || '',
      signature: prescription.signature || parsedNotes.signature || '',
    })
    setInstructions(prescription.instructions || '')
    setPrescriptionNotes(parsedNotes.notes)
    setDrugs(mapDrugsForForm(prescription.drugs))
    setErrors({ drugs: false })
  }

  const openEditPrescriptionModal = async (prescription: Prescription) => {
    if (!prescription?.id) return

    setPrescriptionMode('edit')
    setEditingPrescriptionId(prescription.id)
    setLoadingPrescriptionData(true)
    setShowPrescriptionModal(true)

    try {
      const response = await apiClient.get<any>(`/api/prescriptions/${prescription.id}`)
      const normalized = normalizePrescription(response)
      applyPrescriptionToForm(normalized.id ? normalized : normalizePrescription(prescription))
    } catch (error) {
      console.error('Load prescription for edit failed:', error)
      applyPrescriptionToForm(normalizePrescription(prescription))
    } finally {
      setLoadingPrescriptionData(false)
    }
  }

  const savePrescription = async () => {
    if (!client) return

    // Validation: drugs must be filled
      const hasDrugs = drugs.some(d => (d.display || '').trim().length > 0);
      if (!hasDrugs) {
        setErrors({
          drugs: true,
        });
        return;
      }
      setErrors({
        drugs: false,
      });

    setSavingPrescription(true)
    try {
      const filteredDrugs = drugs.filter(d => (d.display || '').trim() !== '')

      const extraNotes = [
        prescriptionForm.nationalId ? `ת.ז: ${prescriptionForm.nationalId}` : null,
        prescriptionForm.signature ? `חתימה: ${prescriptionForm.signature}` : null,
        prescriptionNotes.trim() ? prescriptionNotes.trim() : null,
      ].filter(Boolean).join(' | ')

      const payload = {
        clientId: client.id,
        staffId: user?.id,
        date: prescriptionForm.date,
        drugs: filteredDrugs.map(d => d.display),
        instructions: instructions,
        doctorName: prescriptionForm.doctorName,
        notes: extraNotes,
      }

      if (prescriptionMode === 'edit' && editingPrescriptionId) {
        await apiClient.put(`/api/prescriptions/${editingPrescriptionId}`, payload)
      } else {
        await apiClient.post('/api/prescriptions', payload)
      }

      if (id) {
        const prescriptionsData = await apiClient.get<Prescription[]>(
          `/api/prescriptions/client/${id}`
        )
        
        // Remove duplicates from fetched data
        const unique = Array.isArray(prescriptionsData)
          ? prescriptionsData.filter(
              (v, i, arr) => arr.findIndex(x => x.id === v.id) === i
            )
          : []

        setPrescriptions(unique.map(normalizePrescription))
      }

      closePrescriptionModal()
    } catch (err) {
      console.error('Save prescription failed:', err)
    } finally {
      setSavingPrescription(false)
    }
  }


  const updateNote = async (id: string, content: string) => {
    await apiClient.put(`/api/notes/${id}`, { content })
    setNotes(prev =>
      prev.map(n => (n.id === id ? { ...n, content } : n))
    )
  }

  const deleteNote = async (id: string) => {
    await apiClient.del(`/api/notes/${id}`)
    setNotes(prev => prev.filter(n => n.id !== id))
  }

  const deletePrescription = async (id: string) => {
    const token = localStorage.getItem('token')

    const confirmed = confirm("למחוק מרשם?")
    if (!confirmed) return

    await fetch(
      `${(import.meta as any).env.VITE_API_URL}/api/prescriptions/${id}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    )

    setPrescriptions(prev => prev.filter(p => p.id !== id))
    alert("המרשם נמחק")
  }

  const resolveAssetUrl = (url?: string | null) => {
    if (!url) return null
    if (url.startsWith('http')) return url
    const baseUrl = (import.meta as any).env.VITE_API_URL || ''
    return `${baseUrl}${url}`
  }

  const handleImagingStudyClick = async (studyId: string) => {
    try {
      setImagingLoading(true)
      const hierarchy = await imagingService.getStudyHierarchy(studyId)
      setSelectedStudy(hierarchy)
      setSelectedSeriesIndex(0)
      setSelectedInstanceIndex(0)
    } catch (error) {
      console.error('Failed to load imaging study hierarchy:', error)
    } finally {
      setImagingLoading(false)
    }
  }

  const handleImagingCaseClick = async (imagingCase: ClientImagingCase) => {
    setSelectedImagingCase(imagingCase)
    setSelectedSeriesIndex(0)
    setSelectedInstanceIndex(0)
    setIsViewerOpen(false)

    if (imagingCase.study) {
      await handleImagingStudyClick(imagingCase.study.id)
    } else {
      setSelectedStudy(null)
    }
  }

  const currentSeries = selectedStudy?.series?.[selectedSeriesIndex] ?? null
  const viewableInstances = currentSeries?.instances?.filter((instance) => instance.storageStatus === 'LocalAndS3') ?? []

  const handleSeriesSelect = (index: number) => {
    setSelectedSeriesIndex(index)
    setSelectedInstanceIndex(0)
    setIsViewerOpen(false)
  }

  const handleOpenViewer = () => {
    console.log('[Imaging] user requested viewer')
    setSelectedInstanceIndex(0)
    setIsViewerOpen(true)
  }

  const handleDownloadStudy = async () => {
    if (!selectedStudy || isDownloadingStudy) return

    setIsDownloadingStudy(true)
    setStudyDownloadError(null)
    try {
      const { createStudyImageDownload } = await import('@/components/imaging/studyImageDownload')
      const { blob, fileName } = await createStudyImageDownload(selectedStudy)
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000)
    } catch (error) {
      console.error('Failed to download imaging study:', error)
      setStudyDownloadError(
        error instanceof ApiError && error.status === 409
          ? t('imaging.studyDownloadUnavailable')
          : t('imaging.studyDownloadFailed')
      )
    } finally {
      setIsDownloadingStudy(false)
    }
  }

  const handleExportStudyMedia = async () => {
    if (!selectedStudy || mediaExportInProgress.current) return

    mediaExportInProgress.current = true
    setIsExportingMedia(true)
    setStudyMediaExportError(null)
    try {
      const blob = await exportStudyMedia(selectedStudy.id)
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      const accession = selectedStudy.accessionNumber.replace(/[^a-zA-Z0-9_-]/g, '')
      link.href = url
      link.download = `CLIENTA-${accession || selectedStudy.id}-CD-USB.zip`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000)
    } catch (error) {
      console.error('Failed to export imaging study media:', error)
      setStudyMediaExportError(
        error instanceof ApiError && error.status === 409
          ? t('imaging.mediaExportUnavailable')
          : t('imaging.mediaExportFailed')
      )
    } finally {
      mediaExportInProgress.current = false
      setIsExportingMedia(false)
    }
  }

  const handleViewerSeriesChange = (index: number) => {
    setSelectedSeriesIndex(index)
    setSelectedInstanceIndex(0)
  }

  const handleCloseViewer = () => {
    setIsViewerOpen(false)
  }

  const handleSendForInterpretation = async () => {
    if (
      !selectedImagingCase ||
      !['US', 'DX', 'CR'].includes(selectedImagingCase.modality) ||
      selectedImagingCase.id.startsWith('legacy-') ||
      !selectedStudy ||
      !selectedInterpreterId ||
      sendingInterpretation
    ) {
      return
    }

    setSendingInterpretation(true)
    setInterpretationError(null)
    setTechnicianNotesStatus(null)

    try {
      if (technicianNotes !== (selectedImagingCase.technicianNotes ?? '')) {
        const savedNotes = technicianNotes.trim() ? technicianNotes : null
        setSavingTechnicianNotes(true)
        try {
          await updateImagingOrderTechnicianNotes(selectedImagingCase.id, savedNotes)
        } catch (error) {
          console.error('Failed to save technician notes before interpretation request:', error)
          setTechnicianNotesStatus('error')
          return
        } finally {
          setSavingTechnicianNotes(false)
        }
        setTechnicianNotesStatus('success')
        setSelectedImagingCase(current =>
          current?.id === selectedImagingCase.id
            ? { ...current, technicianNotes: savedNotes }
            : current,
        )
        setImagingCases(current => current.map(imagingCase =>
          imagingCase.id === selectedImagingCase.id
            ? { ...imagingCase, technicianNotes: savedNotes }
            : imagingCase,
        ))
      }

      const createdRequest = await createInterpretationRequest(
        selectedImagingCase.id,
        {
          assignedInterpreterId: selectedInterpreterId,
          imagingStudyId: selectedStudy.id,
        }
      )

      setInterpretationRequest(createdRequest)
      setInterpreters([])
      setSelectedInterpreterId('')
    } catch (error) {
      console.error('Failed to send study for interpretation:', error)

      if (error instanceof ApiError && error.status === 409) {
        try {
          const existingRequest = await getInterpretationRequest(
            selectedImagingCase.id
          )

          setInterpretationRequest(existingRequest)
          setInterpreters([])
          setSelectedInterpreterId('')
          return
        } catch (reloadError) {
          console.error(
            'Failed to reload existing interpretation request:',
            reloadError
          )
        }
      }

      setInterpretationError('לא ניתן היה לשלוח את הבדיקה לפענוח.')
    } finally {
      setSendingInterpretation(false)
    }
  }

  const handleSaveTechnicianNotes = async () => {
    if (!selectedImagingCase || selectedImagingCase.id.startsWith('legacy-')) return

    setSavingTechnicianNotes(true)
    setTechnicianNotesStatus(null)
    try {
      const savedNotes = technicianNotes.trim() ? technicianNotes : null
      await updateImagingOrderTechnicianNotes(selectedImagingCase.id, savedNotes)
      setSelectedImagingCase(current =>
        current?.id === selectedImagingCase.id
          ? { ...current, technicianNotes: savedNotes }
          : current,
      )
      setImagingCases(current => current.map(imagingCase =>
        imagingCase.id === selectedImagingCase.id
          ? { ...imagingCase, technicianNotes: savedNotes }
          : imagingCase,
      ))
      setTechnicianNotesStatus('success')
    } catch (error) {
      console.error('Failed to save imaging technician notes:', error)
      setTechnicianNotesStatus('error')
    } finally {
      setSavingTechnicianNotes(false)
    }
  }

      const handleDeleteInterpretation = async () => {
      if (!selectedImagingCase || !interpretationRequest) return

      const confirmed = window.confirm(
        'למחוק את הפענוח הקיים?\n\n' +
          'בקשת הפענוח, הדוח וקובץ ה-PDF יימחקו.\n' +
          'בדיקת הדימות והתמונות יישארו וניתן יהיה לשלוח אותן למפענח אחר.'
      )

      if (!confirmed) return

      try {
        setImagingLoading(true)
        setInterpretationError(null)

        await deleteInterpretationRequest(selectedImagingCase.id)

        // ה-US נשאר. מאפסים רק את מצב הפענוח.
        setInterpretationRequest(null)
        setSelectedInterpreterId('')

        // טוענים מחדש את רשימת המפענחים כדי שאפשר יהיה
        // לשלוח מיד את אותה בדיקה למפענח אחר.
        const availableInterpreters = await getImagingInterpreters()
        setInterpreters(availableInterpreters)
      } catch (error) {
        console.error('Failed to delete interpretation request:', error)

        if (error instanceof ApiError && error.status === 403) {
          alert('רק מנהל מערכת יכול למחוק פענוח.')
        } else if (error instanceof ApiError && error.status === 404) {
          alert('בקשת הפענוח לא נמצאה.')
        } else {
          alert('מחיקת הפענוח נכשלה.')
        }
      } finally {
        setImagingLoading(false)
      }
    }

  const handleDeleteImagingCase = async (imagingCase: ClientImagingCase) => {
  if (imagingCase.id.startsWith('legacy-')) {
    return
  }

  const examType = imagingCategoryLabel(imagingCase.modality)
  const confirmed = window.confirm(
    `${t('imaging.delete.confirmTitle', { examType })}\n\n` +
    `${t('imaging.delete.confirmMessage', {
      examType,
      date: new Date(imagingCase.scheduledStartTime).toLocaleDateString(i18n.language),
      accessionNumber: imagingCase.accessionNumber,
    })}\n` +
    t('imaging.delete.confirmWarning')
  )

  if (!confirmed) return

  try {
    setImagingLoading(true)

    const deletedOrderId = imagingCase.id

    await deleteImagingOrder(deletedOrderId)

    const remainingCases = imagingCases.filter(
      imagingCase => imagingCase.id !== deletedOrderId
    )

    setImagingCases(remainingCases)

    const remainingStudies = imagingStudies.filter(
      study => study.imagingOrderId !== deletedOrderId
    )

    setImagingStudies(remainingStudies)

    if (selectedImagingCase?.id === deletedOrderId) {
      setSelectedImagingCase(null)
      setSelectedStudy(null)
      setInterpretationRequest(null)
      setInterpreters([])
      setSelectedInterpreterId('')
      setInterpretationError(null)
      setSelectedSeriesIndex(0)
      setSelectedInstanceIndex(0)
      setIsViewerOpen(false)
    }
  } catch (error) {
    console.error('Failed to delete imaging case:', error)

    if (error instanceof ApiError && error.status === 403) {
          alert(t('imaging.delete.forbidden'))
    } else if (error instanceof ApiError && error.status === 404) {
          alert(t('imaging.delete.notFound'))
    } else {
      alert(t('imaging.delete.failed'))
    }
  } finally {
    setImagingLoading(false)
  }
}



  const handleViewReferral = async (imagingOrderId: string) => {
    try {
      setViewingReferral(true)
      const blob = await getImagingOrderReferralDocument(imagingOrderId)
      const url = window.URL.createObjectURL(blob)
      window.open(url, '_blank')
      window.setTimeout(() => window.URL.revokeObjectURL(url), 10000)
    } catch (error) {
      console.error('Failed to view imaging referral:', error)
      alert('לא ניתן היה להציג את ההפניה.')
    } finally {
      setViewingReferral(false)
    }
  }

 const handleViewInterpretationPdf = async () => {
  if (!interpretationRequest?.hasFinalPdf || interpretationPdfLoading) return

  // Open immediately from the click event so the browser does not block it as a popup.
  const pdfWindow = window.open('', '_blank')

  if (!pdfWindow) {
    setInterpretationPdfError('הדפדפן חסם את פתיחת חלון ה-PDF. יש לאפשר חלונות קופצים לאתר.')
    return
  }

  try {
    setInterpretationPdfLoading(true)
    setInterpretationPdfError(null)

    pdfWindow.document.title = 'טוען פענוח...'
    pdfWindow.document.body.innerHTML =
      '<div style="font-family:Arial,sans-serif;padding:24px;text-align:center">טוען PDF...</div>'

const blob = await getClinicInterpretationPdf(interpretationRequest.id)
    if (!blob || blob.size === 0) {
      throw new Error('Empty PDF response')
    }

    const pdfBlob =
      blob.type === 'application/pdf'
        ? blob
        : new Blob([blob], { type: 'application/pdf' })

    const url = window.URL.createObjectURL(pdfBlob)

    pdfWindow.location.href = url

    // Do not revoke immediately. The new browser tab still needs the Blob URL.
    window.setTimeout(() => {
      window.URL.revokeObjectURL(url)
    }, 60_000)
  } catch (error) {
    console.error('Failed to view interpretation PDF:', error)

    if (!pdfWindow.closed) {
      pdfWindow.close()
    }

    setInterpretationPdfError('לא ניתן היה להציג את קובץ ה-PDF.')
  } finally {
    setInterpretationPdfLoading(false)
  }
}

  const handleDownloadInterpretationPdf = async () => {
    if (!interpretationRequest?.hasFinalPdf || interpretationPdfLoading) return

    try {
      setInterpretationPdfLoading(true)
      setInterpretationPdfError(null)
      const blob = await getClinicInterpretationPdf(interpretationRequest.id, true)
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `interpretation-${selectedImagingCase?.accessionNumber ?? 'report'}.pdf`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.URL.revokeObjectURL(url)
    } catch (error) {
      console.error('Failed to download interpretation PDF:', error)
      setInterpretationPdfError('לא ניתן היה להוריד את קובץ ה-PDF.')
    } finally {
      setInterpretationPdfLoading(false)
    }
  }


  const openConsent = async (consentId: string) => {
    try {
      const consent = await consentsApi.getById(consentId)
      setSelectedConsent(consent)
      setIsConsentModalOpen(true)
    } catch (err) {
      console.error('Failed loading consent:', err)
    }
  }

  const handleDeleteConsent = async (consentId: string) => {
    if (!confirm(t('are_you_sure'))) return

    try {
      await consentsApi.deleteConsent(consentId)

      if (selectedConsent?.id === consentId) {
        setSelectedConsent(null)
        setIsConsentModalOpen(false)
      }

      await reloadConsents()
    } catch (error) {
      console.error('Failed deleting consent:', error)
    }
  }

  const downloadConsentPdf = async (consentId: string) => {
    try {
      const blob = await consentsApi.downloadPdf(consentId)
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      const fileName = client?.idNumber
            ? `Consent_${client.idNumber}.pdf`
            : `Consent_${consentId}.pdf`

      link.download = fileName
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.URL.revokeObjectURL(url)
    } catch (error) {
      console.error('Failed downloading consent PDF:', error)
      alert('Failed to download consent PDF')
    }
  }

   // --- Visit Summary Actions ---
  const handleDelete = async (id: string) => {
    if (!confirm('למחוק את הסיכום?')) return;
    try {
      await visitSummariesService.delete(id);
      setVisitSummaries(prev => prev.filter(s => s.id !== id));
    } catch (e) {
      console.error(e);
      alert('שגיאה במחיקה');
    }
  };

  const handleEditSummary = (summary: VisitSummary) => {
    if (!client?.id) return
    const params = new URLSearchParams()
    if (summary.appointmentId) {
      params.set('appointmentId', summary.appointmentId)
    }
    params.set('summaryId', summary.id)
    params.set('mode', 'edit')
    navigate(`/staff/visit-summary/${client.id}?${params.toString()}`)
  }
      

  /* ================================
     RENDER
  ================================ */

  if (loading)
    return (
      <div className="p-10 text-center text-gray-500">
        {t("common.loading")}
      </div>
    )

  if (!client)
    return (
      <div className="p-10 text-center text-red-500">
        {t("admin.clientProfile.notFound")}
      </div>
    )

    if (!departmentFeatures)
      return null;
    

  return (
    <div
      className="max-w-4xl mx-auto p-2 md:p-8 space-y-6 md:space-y-8"
      dir={isRTL ? "rtl" : "ltr"}
    >

      {/* HEADER */}

      <div className="flex flex-col md:flex-row md:justify-between md:items-center gap-3">

        <h1 className="text-2xl font-bold text-slate-800">
          {t("admin.clientProfile.title")}
        </h1>

        <div className="flex flex-wrap gap-2 md:gap-3">

          {departmentFeatures.prescriptionsEnabled === true && (
          <button
            onClick={openCreatePrescriptionModal}
            className="flex items-center gap-2 px-4 py-2 md:px-5 md:py-2.5 bg-gradient-to-r from-emerald-500 to-emerald-600 text-white rounded-xl shadow-md hover:from-emerald-600 hover:to-emerald-700 hover:shadow-lg text-sm"
          >
            <FileText className="w-4 h-4" />
            <span>כתוב מרשם</span>
          </button>
          )}

          <button
            onClick={() => navigate(-1)}
            className="px-4 py-2 bg-slate-200 rounded-lg text-sm"
          >
            {t("common.back")}
          </button>

          {!editingClient && (
            <button
              onClick={() => setEditingClient(true)}
              className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm"
            >
              {t("common.edit")}
            </button>
          )}

        </div>
      </div>


      {/* CLIENT CARD */}

      <div className="bg-white rounded-2xl shadow-md p-3 md:p-8 space-y-6">

        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-indigo-400" />
            <h3 className="text-lg font-semibold text-slate-800">
              {t("admin.clientProfile.title")}
            </h3>
          </div>
        </div>

        <Field
          label={t("admin.clientProfile.fullName")}
          name="fullName"
          value={client.fullName}
          editing={editingClient}
          onChange={handleClientChange}
          isRTL={isRTL}
        />

        <Field
          label={t("admin.clientProfile.email")}
          name="email"
          value={client.email}
          editing={editingClient}
          onChange={handleClientChange}
          isRTL={isRTL}
        />

        <Field
          label={t("admin.clientProfile.phone")}
          name="phone"
          value={client.phone}
          editing={editingClient}
          onChange={handleClientChange}
          isRTL={isRTL}
        />

        <div>
          <label className={`block text-sm text-slate-500 mb-2 ${isRTL ? "text-right" : "text-left"}`}>
            {isBusiness ? t('admin.clients.form.businessRegistrationNumber') : 'תעודת זהות'}
          </label>
          <input
            type="text"
            value={client.idNumber || ''}
            onChange={(e) => {
              const nextValue = e.target.value
              setClient({ ...client, idNumber: nextValue })
              clearClientIdDuplicateState()
              lastCheckedClientIdNumber.current = ''
            }}
            onBlur={() => {
              if (editingClient) {
                void checkDuplicateClientIdNumber(client.idNumber)
              }
            }}
            disabled={!editingClient}
            className={`w-full border rounded-lg p-3 ${
              isRTL ? "text-right" : "text-left"
            } ${!editingClient ? "bg-slate-50 text-slate-500" : ""} ${clientIdNumberError ? 'border-red-500' : ''}`}
          />
          {checkingClientIdNumber && editingClient && (
            <p className="text-xs text-slate-500 mt-1">
              {t('admin.clients.form.checkingIdNumber')}
            </p>
          )}
          {clientIdNumberError && editingClient && (
            <p className="text-sm text-red-500 mt-1">
              {clientIdNumberError}
            </p>
          )}
        </div>

        <div>
          <label className="block text-sm text-slate-500 mb-2">
            תאריך לידה
          </label>

          <input
            type="date"
            value={
              client.birthDate
                ? client.birthDate.split('T')[0]
                : ''
            }
            onChange={(e) =>
              setClient({
                ...client,
                birthDate: e.target.value
              })
            }
            disabled={!editingClient}
            className={`w-full border rounded-lg p-3 ${
              !editingClient ? 'bg-slate-50 text-slate-500' : ''
            }`}
          />
     </div>

        <div>
          <label className={`block text-sm text-slate-500 mb-2 ${isRTL ? "text-right" : "text-left"}`}>
            {t('admin.clients.form.healthFund')}
          </label>
          <select
            value={client.healthFund ?? ''}
            onChange={(event) =>
              setClient({
                ...client,
                healthFund: event.target.value || null,
                healthFundOther: event.target.value === 'Other' ? client.healthFundOther ?? '' : null,
              })
            }
            disabled={!editingClient}
            className={`w-full border rounded-lg p-3 ${
              !editingClient ? 'bg-slate-50 text-slate-500' : ''
            }`}
          >
            <option value="">{t('admin.clients.healthFunds.noHealthFund')}</option>
            {HEALTH_FUND_CODES.map((code) => (
              <option key={code} value={code}>{t(`admin.clients.healthFunds.${code}`)}</option>
            ))}
          </select>
          {client.healthFund === 'Other' && (
            <input
              type="text"
              value={client.healthFundOther ?? ''}
              onChange={(event) => setClient({ ...client, healthFundOther: event.target.value })}
              disabled={!editingClient}
              placeholder={t('admin.clients.form.healthFundOtherPlaceholder')}
              className={`mt-2 w-full border rounded-lg p-3 ${
                !editingClient ? 'bg-slate-50 text-slate-500' : ''
              }`}
            />
          )}
        </div>


    <div>
      <label className="block text-sm text-slate-500 mb-2">
        Notes
      </label>

      {editingClient ? (
        <textarea
          value={client.internalNote || ''}
          onChange={(e) =>
            setClient(prev => ({
              ...prev!,
              internalNote: e.target.value
            }))
          }
          className="w-full border rounded-lg p-3"
        />
      ) : (
        <div className="text-slate-800">
          {client.internalNote || "-"}
        </div>
      )}
    </div>

        <Field
          label={t("admin.clientProfile.address")}
          name="address"
          value={client.address}
          editing={editingClient}
          onChange={handleClientChange}
          isRTL={isRTL}
        />

        <Display
          label={t("admin.clientProfile.createdAt")}
          value={formatDate(client.createdAt)}
          isRTL={isRTL}
        />

        <Display
          label={t("admin.clientProfile.lastVisit")}
          value={client.lastVisit 
          ? new Date(client.lastVisit).toLocaleDateString() : "-"}
          isRTL={isRTL}
        />

        <Display
          label={t("common.status")}
          value={
            client.isActive
              ? t("admin.clients.statusActive")
              : t("admin.clients.statusInactive")
          }
          isRTL={isRTL}
        />

        {/* Admin-only actions */}
        {isAdmin && !editingClient && (
          <div className="flex gap-3 pt-4">
            <button
              onClick={handleToggleStatus}
              className={`px-4 py-2 rounded-lg ${client.isActive ? "bg-yellow-500 text-white" : "bg-green-600 text-white"}`}
            >
              {client.isActive ? t("admin.clients.deactivateButton") : t("admin.clients.activateButton")}
            </button>
          </div>
        )}

        {editingClient && (
          <div className="flex justify-end gap-3 pt-4">
            <button
              onClick={() => setEditingClient(false)}
              className="px-4 py-2 bg-gray-300 rounded-lg"
            >
              {t("common.cancel")}
            </button>
            <button
              onClick={saveClient}
              disabled={savingClient || checkingClientIdNumber}
              className="px-6 py-2 bg-green-600 text-white rounded-lg"
            >
              {savingClient ? t("common.saving") : t("common.save")}
            </button>
          </div>
        )}

        {showDuplicateClientModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" dir="rtl">
            <div className="w-full max-w-sm rounded-xl border border-amber-200 bg-white p-4 shadow-lg">
              <h3 className="text-base font-semibold text-slate-900">{t('admin.clients.form.duplicateIdNumberTitle')}</h3>
              <p className="mt-2 text-sm text-slate-700">{t('admin.clients.form.duplicateIdNumberMessage')}</p>
              {duplicateClientName ? (
                <p className="mt-1 text-sm text-slate-600">{t('admin.clients.form.duplicateIdNumberClientName', { clientName: duplicateClientName })}</p>
              ) : null}
              <div className="mt-4 flex justify-end">
                <button
                  type="button"
                  className="px-3 py-1.5 rounded-lg bg-amber-100 text-amber-800 text-sm font-medium"
                  onClick={() => setShowDuplicateClientModal(false)}
                >
                  {t('common.close')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* NOTES */}

      {canUseMedicalImaging && (
      <div className="bg-white rounded-2xl shadow-md overflow-hidden">
        <button
          type="button"
          onClick={() => toggleSection('imaging')}
          className="w-full p-3 md:p-6 flex items-center justify-between hover:bg-slate-50 transition-colors duration-300"
        >
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-violet-400" />
            <h3 className={`text-lg font-semibold text-slate-800 ${isRTL ? 'text-right' : 'text-left'}`}>
              {t('imaging.title')}
            </h3>
            <span className={getCounterClass(imagingCases.length)}>
              {imagingCases.length}
            </span>
          </div>
          <ChevronDown
            className={`w-5 h-5 text-slate-500 transition-transform duration-300 ${
              openSections.includes('imaging') ? 'rotate-180' : 'rotate-0'
            }`}
          />
        </button>

        {openSections.includes('imaging') && (
          <div className="px-3 md:px-6 pb-4 md:pb-6 space-y-4">
            {imagingLoading ? (
              <div className="py-6 text-slate-500">{t('imaging.loading')}</div>
            ) : imagingCases.length === 0 ? (
              <div className="py-6 text-slate-500">{t('imaging.noStudies')}</div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-2" role="tablist" aria-label={t('imaging.filters.label')}>
                  {([
                    ['all', t('imaging.filters.all'), imagingCases.length],
                    ['ultrasound', t('imaging.filters.ultrasound'), imagingCases.filter((imagingCase) => getImagingCategory(imagingCase.modality) === 'ultrasound').length],
                    ['xray', t('imaging.filters.xray'), imagingCases.filter((imagingCase) => getImagingCategory(imagingCase.modality) === 'xray').length],
                  ] as const).map(([filter, label, count]) => (
                    <button
                      key={filter}
                      type="button"
                      role="tab"
                      aria-selected={imagingFilter === filter}
                      onClick={() => setImagingFilter(filter)}
                      className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition ${
                        imagingFilter === filter
                          ? 'border-violet-500 bg-violet-50 text-violet-900'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      {label} ({count})
                    </button>
                  ))}
                </div>

                {filteredImagingCases.length === 0 ? (
                  <div className="py-6 text-slate-500">{t('imaging.noStudies')}</div>
                ) : (
                <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
                  {filteredImagingCases.map((imagingCase) => (
                    <div
                      key={imagingCase.id}
                      className={`flex items-start gap-2 rounded-xl border px-3 py-2 transition ${
                        selectedImagingCase?.id === imagingCase.id
                          ? 'border-violet-500 bg-violet-50 text-violet-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void handleImagingCaseClick(imagingCase)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="text-sm font-semibold">{imagingCase.accessionNumber}</div>
                        <div className="text-xs text-slate-500">{getImagingModalityLabel(imagingCase.modality, t)}</div>
                        <div className="text-xs text-slate-500">{new Date(imagingCase.scheduledStartTime).toLocaleDateString(i18n.language)}</div>
                      </button>
                      {isAdmin && !imagingCase.id.startsWith('legacy-') && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteImagingCase(imagingCase)}
                          disabled={imagingLoading}
                          className="shrink-0 rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {t('imaging.delete.button')}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                )}

                {selectedImagingCase && (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-4">
                    <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                      <div>
                        <div className="text-sm text-slate-500">{t('imaging.accession')}</div>
                        <div className="font-semibold text-slate-800">{selectedImagingCase.accessionNumber}</div>
                      </div>
                      <div>
                        <div className="text-sm text-slate-500">{t('imaging.modality')}</div>
                        <div className="font-semibold text-slate-800">{getImagingModalityLabel(selectedImagingCase.modality, t)}</div>
                      </div>
                      <div>
                        <div className="text-sm text-slate-500">בדיקת הדמיה</div>
                        <div className="font-semibold text-slate-800">{selectedImagingCase.study ? selectedImagingCase.study.status : 'ממתין לביצוע'}</div>
                      </div>
                      {isAdmin && !selectedImagingCase.id.startsWith('legacy-') && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteImagingCase(selectedImagingCase)}
                          disabled={imagingLoading}
                          className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Trash2 className="h-4 w-4" />
                          מחק בדיקת דימות
                        </button>
                      )}
                    </div>

                    {['US', 'DX', 'CR'].includes(selectedImagingCase.modality) && (selectedImagingCase.referringDoctorName || selectedImagingCase.referral) && (
                      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3" dir="rtl">
                        {selectedImagingCase.referringDoctorName && (
                          <div>
                            <div className="text-sm text-slate-500">רופא מפנה</div>
                            <div className="font-semibold text-slate-800">{selectedImagingCase.referringDoctorName}</div>
                          </div>
                        )}
                        {selectedImagingCase.referral && (
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="text-sm text-slate-500">הפניה</div>
                            <button
                              type="button"
                              onClick={() => void handleViewReferral(selectedImagingCase.id)}
                              disabled={viewingReferral}
                              className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {viewingReferral ? t('common.loading') : 'צפייה בהפניה'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {['US', 'DX', 'CR'].includes(selectedImagingCase.modality) &&
                      !selectedImagingCase.id.startsWith('legacy-') && (
                      <section className="space-y-4 rounded-xl border border-violet-200 bg-violet-50/50 p-4 shadow-sm" dir={i18n.dir()}>
                        <div className="flex items-start gap-3">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-100 text-violet-700">
                            <ClipboardList aria-hidden="true" className="h-5 w-5" />
                          </span>
                          <div className="min-w-0">
                            <label htmlFor="imaging-technician-notes" className="block text-sm font-semibold text-slate-900">
                              {t('imaging.technicianNotes')}
                            </label>
                            <p className="mt-1 text-xs leading-5 text-slate-600">{t('imaging.technicianNotesHelp')}</p>
                          </div>
                        </div>
                        <textarea
                          id="imaging-technician-notes"
                          value={technicianNotes}
                          onChange={event => {
                            setTechnicianNotes(event.target.value)
                            setTechnicianNotesStatus(null)
                          }}
                          rows={4}
                          maxLength={4000}
                          disabled={savingTechnicianNotes || sendingInterpretation}
                          placeholder={t('imaging.technicianNotesPlaceholder')}
                          className="w-full rounded-lg border border-violet-200 bg-white px-3 py-2.5 text-sm leading-6 text-slate-800 shadow-sm placeholder:text-slate-400 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-200 disabled:bg-slate-50"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-violet-100 pt-3">
                          <div aria-live="polite">
                            {technicianNotesStatus === 'success' && (
                              <p role="status" className="flex items-center gap-1.5 text-sm font-medium text-emerald-700">
                                <CheckCircle aria-hidden="true" className="h-4 w-4" />
                                {t('imaging.technicianNotesSaved')}
                              </p>
                            )}
                            {technicianNotesStatus === 'error' && (
                              <p role="alert" className="flex items-center gap-1.5 text-sm font-medium text-red-700">
                                <AlertCircle aria-hidden="true" className="h-4 w-4" />
                                {t('imaging.technicianNotesSaveError')}
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleSaveTechnicianNotes()}
                            disabled={
                              savingTechnicianNotes ||
                              sendingInterpretation ||
                              technicianNotes === (selectedImagingCase.technicianNotes ?? '')
                            }
                            className="inline-flex items-center gap-2 rounded-lg border border-violet-200 bg-white px-3.5 py-2 text-sm font-semibold text-violet-800 shadow-sm transition hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {savingTechnicianNotes && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
                            {savingTechnicianNotes
                              ? t('imaging.savingTechnicianNotes')
                              : t('imaging.saveTechnicianNotes')}
                          </button>
                        </div>
                      </section>
                    )}

                    {['US', 'DX', 'CR'].includes(selectedImagingCase.modality) &&
                      !selectedImagingCase.id.startsWith('legacy-') &&
                      selectedStudy && (
                      <div className="border-t border-slate-200 pt-4" dir="rtl">
                        {interpretationLoading ? (
                          <div className="text-sm text-slate-500">
                            טוען נתוני פענוח...
                          </div>
                        ) : interpretationRequest ? (
                          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                            <div className="grid gap-3 md:grid-cols-2">
                              <div>
                                <div className="text-xs text-slate-500">
                                  מפענח
                                </div>
                                <div className="font-medium text-slate-800">
                                  {interpretationRequest.assignedInterpreterName}
                                </div>
                              </div>

                              <div>
                                <div className="text-xs text-slate-500">
                                  סטטוס
                                </div>
                                <div className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-sm font-semibold ${
                                  interpretationRequest.status === 'Pending'
                                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                                    : interpretationRequest.status === 'InProgress'
                                      ? 'border-blue-200 bg-blue-50 text-blue-800'
                                      : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                }`}>
                                  {interpretationRequest.status === 'Completed' && <CheckCircle className="h-4 w-4" />}
                                  {interpretationRequest.status === 'Pending'
                                    ? 'ממתין לפענוח'
                                    : interpretationRequest.status === 'InProgress'
                                      ? 'בתהליך פענוח'
                                      : 'הפענוח הושלם'}
                                </div>
                              </div>
                            </div>

                            <div className="mt-3 text-xs text-slate-500">
                              נשלח בתאריך{' '}
                              {new Date(
                                interpretationRequest.requestedAt
                              ).toLocaleString('he-IL')}
                            </div>

                            {interpretationRequest.completedAt && (
                              <div className="mt-1 text-xs text-slate-500">
                                הושלם בתאריך{' '}
                                {new Date(interpretationRequest.completedAt).toLocaleString('he-IL')}
                              </div>
                            )}

                            {isAdmin && (
                            <div className="mt-4 border-t border-slate-200 pt-3">
                              <button
                                type="button"
                                onClick={() => void handleDeleteInterpretation()}
                                disabled={imagingLoading}
                                className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 transition hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <Trash2 className="h-4 w-4" />
                                {imagingLoading ? 'מוחק...' : 'מחק פענוח'}
                              </button>

                              <div className="mt-1 text-xs text-slate-500">
                                בדיקת הדימות והתמונות יישארו וניתן יהיה לשלוח אותן למפענח אחר.
                              </div>
                            </div>
                          )}



                            {interpretationRequest.report && (
                              <div className="mt-4 border-t border-slate-200 pt-3">
                                <div className="mb-2 text-sm font-semibold text-slate-700">
                                  תוכן הפענוח
                                </div>
                                {interpretationRequest.report.contentFormat === 'Html' ? (
                                  <div className={showInterpretationReport ? '' : 'max-h-24 overflow-hidden'}>
                                    <RichInterpretationEditor
                                      value={interpretationRequest.report.content}
                                      readOnly
                                    />
                                  </div>
                                ) : (
                                  <div className={`${showInterpretationReport ? '' : 'line-clamp-4'} whitespace-pre-wrap rounded-lg border border-slate-200 bg-white p-3 text-sm leading-6 text-slate-800`}>
                                    {interpretationRequest.report.content}
                                  </div>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setShowInterpretationReport((visible) => !visible)}
                                  className="mt-2 text-sm font-medium text-violet-700 hover:text-violet-900"
                                >
                                  {showInterpretationReport ? 'הסתרת הפענוח' : 'צפייה בפענוח'}
                                </button>
                              </div>
                            )}

                            {interpretationRequest.status === 'Completed' && interpretationRequest.hasFinalPdf && (
                              <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-200 pt-3">
                                <button
                                  type="button"
                                  onClick={() => void handleViewInterpretationPdf()}
                                  disabled={interpretationPdfLoading}
                                  className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  <Eye className="h-4 w-4" />
                                  צפייה ב-PDF
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDownloadInterpretationPdf()}
                                  disabled={interpretationPdfLoading}
                                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  <Download className="h-4 w-4" />
                                  הורדת PDF
                                </button>
                              </div>
                            )}
                            {interpretationRequest.status === 'Completed' && (
                              <InterpretationDeliveryStatus
                                request={interpretationRequest}
                                onUpdated={setInterpretationRequest}
                              />
                            )}

                            {interpretationPdfError && (
                              <div className="mt-3 text-sm text-red-600">
                                {interpretationPdfError}
                              </div>
                            )}
                          </div>
                        ) : sendForInterpretationEnabled ? (
                          interpreters.length === 0 ? (
                            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                              אין מפענח פעיל במערכת. יש להוסיף מפענח בניהול הצוות.
                            </div>
                          ) : (
                            <div className="space-y-3">
                              <div>
                                <label
                                  htmlFor="imaging-interpreter"
                                  className="mb-1 block text-sm font-medium text-slate-700"
                                >
                                  בחר מפענח
                                </label>

                                <select
                                  id="imaging-interpreter"
                                  value={selectedInterpreterId}
                                  onChange={(event) =>
                                    setSelectedInterpreterId(event.target.value)
                                  }
                                  disabled={sendingInterpretation}
                                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-200 disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  <option value="">בחר מפענח...</option>

                                  {interpreters.map((interpreter) => (
                                    <option
                                      key={interpreter.userId}
                                      value={interpreter.userId}
                                    >
                                      {interpreter.fullName}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <button
                                type="button"
                                onClick={() =>
                                  void handleSendForInterpretation()
                                }
                                disabled={
                                  !selectedInterpreterId ||
                                  sendingInterpretation
                                }
                                className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                              >
                                {sendingInterpretation
                                  ? 'שולח לפענוח...'
                                  : 'שלח לפענוח'}
                              </button>
                            </div>
                          )
                        ) : null}

                        {interpretationError && (
                          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                            {interpretationError}
                          </div>
                        )}
                      </div>
                    )}
                    {selectedStudy && (
                      <>
                    {selectedStudy.series.length > 1 && (
                      <div className="space-y-3">
                        <div className="text-sm font-semibold text-slate-700">{t('imaging.selectSeries')}</div>
                        <div className="grid gap-3 md:grid-cols-2">
                          {selectedStudy.series.map((series, index) => {
                            const isSelected = index === selectedSeriesIndex

                            return (
                              <button
                                key={series.id}
                                type="button"
                                aria-pressed={isSelected}
                                onClick={() => handleSeriesSelect(index)}
                                className={`rounded-xl border p-4 text-left transition ${
                                  isSelected
                                    ? 'border-violet-500 bg-violet-50 ring-2 ring-violet-200'
                                    : 'border-slate-200 bg-white hover:border-violet-300 hover:bg-violet-50/40'
                                }`}
                              >
                                <div className="text-sm font-semibold text-slate-800">
                                  {t('imaging.seriesX', { number: series.seriesNumber ?? index + 1 })}
                                </div>
                                <div className="mt-1 text-sm text-slate-700">
                                  {series.seriesDescription || `${t('imaging.series')} ${index + 1}`}
                                </div>
                                <div className="mt-2 text-xs text-slate-500">
                                  {getImagingModalityLabel(series.modality, t)}
                                </div>
                                <div className="mt-1 text-xs text-slate-500">
                                  {series.instances.length} {t('imaging.images')}
                                </div>
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )}

                    {currentSeries && (
                      <div className="space-y-4">
                        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
                          <div className="flex items-center justify-between gap-3">
                            <div>
                              <div className="text-xs uppercase tracking-wide text-slate-500">{t('imaging.series')}</div>
                              <div className="font-semibold text-slate-800">
                                {currentSeries.seriesDescription || `${t('imaging.series')} ${selectedSeriesIndex + 1}`}
                              </div>
                            </div>
                            <div className="text-right text-sm text-slate-500">
                              {selectedSeriesIndex + 1} / {selectedStudy.series.length}
                            </div>
                          </div>

                          <div className="rounded-xl bg-slate-100 p-4 text-sm text-slate-700">
                            <div><strong>{t('imaging.series')}:</strong> {currentSeries.seriesNumber ?? selectedSeriesIndex + 1}</div>
                            <div><strong>{t('imaging.modality')}:</strong> {getImagingModalityLabel(currentSeries.modality, t)}</div>
                            <div><strong>{t('imaging.instances')}:</strong> {currentSeries.instances.length}</div>
                            <div><strong>{t('imaging.viewable')}:</strong> {viewableInstances.length}</div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={handleOpenViewer}
                                disabled={viewableInstances.length === 0}
                                className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                              >
                                {viewableInstances.length === 0
                                  ? t('imaging.notAvailableForViewing')
                                  : viewableInstances.length === 1
                                    ? t('imaging.viewImage')
                                    : t('imaging.viewImages')}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDownloadStudy()}
                                disabled={isDownloadingStudy || !selectedStudy}
                                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {isDownloadingStudy && <Loader2 className="h-4 w-4 animate-spin" />}
                                {isDownloadingStudy ? t('imaging.studyDownloadPreparing') : t('imaging.downloadStudyAsImage')}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleExportStudyMedia()}
                                disabled={isExportingMedia || !selectedStudy}
                                className="inline-flex items-center gap-2 rounded-lg border border-violet-300 bg-white px-4 py-2 text-sm font-medium text-violet-700 hover:bg-violet-50 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {isExportingMedia && <Loader2 className="h-4 w-4 animate-spin" />}
                                {isExportingMedia ? t('imaging.mediaExportPreparing') : t('imaging.mediaExport')}
                              </button>
                            </div>

                            {isViewerOpen && (
                              <button
                                type="button"
                                onClick={handleCloseViewer}
                                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                              >
                                {t('common.close')}
                              </button>
                            )}
                          </div>

                          {studyDownloadError && (
                            <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                              {studyDownloadError}
                            </div>
                          )}

                          <p className="text-xs text-slate-500">{t('imaging.mediaExportNotice')}</p>

                          {studyMediaExportError && (
                            <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                              {studyMediaExportError}
                            </div>
                          )}

                          {isViewerOpen && viewableInstances.length === 0 && (
                            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                              {t('imaging.notAvailableForViewing')}
                            </div>
                          )}
                        </div>

                        {isViewerOpen && viewableInstances.length > 0 && (
                          <Suspense fallback={<div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">{t('imaging.loadingImage')}</div>}>
                            <DicomViewerErrorBoundary>
                              <DicomViewer
                                instances={viewableInstances}
                                currentIndex={selectedInstanceIndex}
                                onCurrentIndexChange={setSelectedInstanceIndex}
                                study={selectedStudy}
                                series={selectedStudy.series}
                                selectedSeriesIndex={selectedSeriesIndex}
                                onSeriesChange={handleViewerSeriesChange}
                              />
                            </DicomViewerErrorBoundary>
                          </Suspense>
                        )}
                      </div>
                    )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      )}

      {departmentFeatures.visitSummariesEnabled === true && (
        <div className="bg-white rounded-2xl shadow-md overflow-hidden">
          <button
            type="button"
            onClick={() => toggleSection("visitSummaries")}
            className="w-full p-3 md:p-6 flex items-center justify-between hover:bg-slate-50 transition-colors duration-300"
          >
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-blue-400" />
              <h3 className={`text-lg font-semibold text-slate-800 ${isRTL ? "text-right" : "text-left"}`}>
                סיכומי ביקור
              </h3>
              <span className={getCounterClass(visitSummariesCount)}>
                {visitSummariesCount}
              </span>
            </div>
            <ChevronDown
              className={`w-5 h-5 text-slate-500 transition-transform duration-300 ${
                openSections.includes("visitSummaries") ? "rotate-180" : "rotate-0"
              }`}
            />
          </button>

          {openSections.includes("visitSummaries") && (
            <div className="px-6 pb-6 space-y-4">
              <div>
                <button
                  className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg shadow-sm transition"
                  onClick={() => client && navigate(`/staff/visit-summary/${client.id}`)}
                >
                  סיכום ביקור חדש
                </button>
              </div>
              {visitSummaries.length === 0 ? (
                <div className="text-gray-400 text-center py-4">
                  אין סיכומי ביקור
                </div>
              ) : (
                <div className="space-y-3">
                  {visitSummaries.map((summary,index) => (
                                  <div
                className={`
                  flex items-center justify-between rounded-lg px-4 py-3 border
                  ${index % 2 === 0 ? 'bg-gray-50' : 'bg-white'}
                `}
                key={summary.id}
              >
                
                {/* צד שמאל — פעולות */}
                <div className="flex items-center gap-3 text-sm">
                  <ActionIconButton
                    title={t('view')}
                    onClick={() => void handleVisitSummaryDocumentAction(summary.id, 'view')}
                    tone="default"
                    icon={<Eye className="w-4 h-4" />}
                  />
                  <ActionIconButton
                    title={t('download_pdf')}
                    onClick={() => void handleVisitSummaryDocumentAction(summary.id, 'download')}
                    tone="info"
                    icon={<Download className="w-4 h-4" />}
                  />
                  <ActionIconButton
                    title={t('common.print')}
                    onClick={() => void handleVisitSummaryDocumentAction(summary.id, 'print')}
                    tone="default"
                    icon={<Printer className="w-4 h-4" />}
                  />
                  <ActionIconButton
                    title={t('common.edit')}
                    onClick={() => handleEditSummary(summary)}
                    tone="info"
                    icon={<Edit className="w-4 h-4" />}
                  />
                  <ActionIconButton
                    title={t('delete')}
                    onClick={() => void handleDelete(summary.id)}
                    tone="danger"
                    icon={<Trash2 className="w-4 h-4" />}
                  />
                </div>

                {/* צד ימין — תאריך בלבד */}
                <div className="text-right font-medium">
                  {summary.createdAt ? new Date(summary.createdAt).toLocaleDateString() : '-'}
                </div>

              </div>
                  ))}
               </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-md overflow-hidden">
        <button
          type="button"
          onClick={() => toggleSection('invoices')}
          className="w-full p-3 md:p-6 flex items-center justify-between hover:bg-slate-50 transition-colors duration-300"
        >
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-indigo-400" />
            <h3 className={`text-lg font-semibold text-slate-800 ${isRTL ? 'text-right' : 'text-left'}`}>
              חשבוניות
            </h3>
            <span className={getCounterClass(clientInvoices.length)}>
              {clientInvoices.length}
            </span>
          </div>
          <ChevronDown
            className={`w-5 h-5 text-slate-500 transition-transform duration-300 ${
              openSections.includes('invoices') ? 'rotate-180' : 'rotate-0'
            }`}
          />
        </button>

        {openSections.includes('invoices') && (
          <div className="px-3 md:px-6 pb-4 md:pb-6 space-y-4">
            {invoicesLoading ? (
              <div className="py-6 text-slate-500">{t('common.loading')}</div>
            ) : clientInvoices.length === 0 ? (
              <div className="py-6 text-slate-500">לא נמצאו חשבוניות</div>
            ) : (
              <>
                <div className="flex flex-col gap-3 md:hidden">
                  {clientInvoices.map((invoice) => (
                    <div key={invoice.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                      <div className="text-sm text-slate-500">{t('admin.clientProfile.invoiceNumber')} <span className="font-semibold text-slate-800">{invoice.number}</span></div>
                      <div className="text-sm text-slate-500">{t('admin.clientProfile.date')} <span className="font-semibold text-slate-800">{formatInvoiceCalendarDate(invoice.invoiceDate, i18n.language)}</span></div>
                      <div className="text-sm text-slate-500">{t('admin.clientProfile.amount')} <span className="font-semibold text-slate-800">{invoice.totalAmount.toFixed(2)}</span></div>
                      <div className="text-sm text-slate-500">{t('common.status')} <span className="font-semibold text-slate-800">{getInvoiceStatusLabel(invoice.status)}</span></div>
                      <div className="flex items-center gap-2 pt-1">
                        <ActionButton label={t('view')} variant="secondary" onClick={() => void handleInvoiceDocumentAction(invoice, 'view')} />
                        <ActionButton label={t('admin.clientProfile.download')} variant="primary" onClick={() => void handleInvoiceDocumentAction(invoice, 'download')} />
                        <ActionButton label={t('common.print')} variant="secondary" onClick={() => void handleInvoiceDocumentAction(invoice, 'print')} />
                      </div>
                    </div>
                  ))}
                </div>

                <table className="hidden md:table w-full border mt-2">
                  <thead>
                    <tr>
                      <th className="text-right p-2">{t('admin.clientProfile.invoiceNumber')}</th>
                      <th className="text-right p-2">{t('admin.clientProfile.date')}</th>
                      <th className="text-right p-2">{t('admin.clientProfile.amount')}</th>
                      <th className="text-right p-2">{t('common.status')}</th>
                      <th className="text-right p-2">{t('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clientInvoices.map((invoice) => (
                      <tr key={invoice.id} className="border-t">
                        <td className="p-2 text-right font-medium">{invoice.number}</td>
                        <td className="p-2 text-right">{formatInvoiceCalendarDate(invoice.invoiceDate, i18n.language)}</td>
                        <td className="p-2 text-right">{invoice.totalAmount.toFixed(2)}</td>
                        <td className="p-2 text-right">{getInvoiceStatusLabel(invoice.status)}</td>
                        <td className="p-2 text-right">
                          <div className="flex items-center justify-end gap-3">
                            <ActionIconButton
                              title={t('view')}
                              onClick={() => void handleInvoiceDocumentAction(invoice, 'view')}
                              tone="default"
                              icon={<Eye className="w-4 h-4" />}
                            />
                            <ActionIconButton
                              title={t('admin.clientProfile.download')}
                              onClick={() => void handleInvoiceDocumentAction(invoice, 'download')}
                              tone="info"
                              icon={<Download className="w-4 h-4" />}
                            />
                            <ActionIconButton
                              title={t('common.print')}
                              onClick={() => void handleInvoiceDocumentAction(invoice, 'print')}
                              tone="default"
                              icon={<Printer className="w-4 h-4" />}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        )}
      </div>

      <div className="bg-white rounded-2xl shadow-md overflow-hidden">
        <button
          type="button"
          onClick={() => toggleSection("notes")}
          className="w-full p-3 md:p-6 flex items-center justify-between hover:bg-slate-50 transition-colors duration-300"
        >
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-blue-400" />
            <h3 className={`text-lg font-semibold text-slate-800 ${isRTL ? "text-right" : "text-left"}`}>
              {t("admin.clientProfile.notesTitle")}
            </h3>
            <span className={getCounterClass(notes.length)}>
              {notes.length}
            </span>
          </div>
          <ChevronDown
            className={`w-5 h-5 text-slate-500 transition-transform duration-300 ${
              openSections.includes("notes") ? "rotate-180" : "rotate-0"
            }`}
          />
        </button>

        {openSections.includes("notes") && (
          <div className="px-6 pb-6 space-y-6">
            <div className="space-y-3">
              <textarea
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                className={`w-full border rounded-lg p-3 ${
                  isRTL ? "text-right" : "text-left"
                }`}
                placeholder={t("admin.clients.notes.placeholder")}
              />

              <div className="flex justify-end">
                <button
                  onClick={addNote}
                  className="px-5 py-2 bg-blue-600 text-white rounded-lg"
                >
                  {t("admin.clients.notes.add")}
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {notes.length === 0 && (
                <div className="text-slate-400">
                  {t("admin.clientProfile.noNotes")}
                </div>
              )}

              {notes.map((note) => (
                <NoteCard
                  key={note.id}
                  note={note}
                  onUpdate={updateNote}
                  onDelete={deleteNote}
                  t={t}
                  language={i18n.language}
                  isRTL={isRTL}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {departmentFeatures.prescriptionsEnabled === true && (
      <div className="bg-white rounded-2xl shadow-md overflow-hidden">
        <button
          type="button"
          onClick={() => toggleSection("prescriptions")}
          className="w-full p-3 md:p-6 flex items-center justify-between hover:bg-slate-50 transition-colors duration-300"
        >
          <div className="flex items-center gap-2">
            <Pill className="w-4 h-4 text-green-400" />
            <h3 className={`text-lg font-semibold text-slate-800 ${isRTL ? "text-right" : "text-left"}`}>
              מרשמים
            </h3>
            <span className={getCounterClass(prescriptions.length)}>
              {prescriptions.length}
            </span>
          </div>
          <ChevronDown
            className={`w-5 h-5 text-slate-500 transition-transform duration-300 ${
              openSections.includes("prescriptions") ? "rotate-180" : "rotate-0"
            }`}
          />
        </button>

        {openSections.includes("prescriptions") && (
          <div className="px-3 md:px-6 pb-4 md:pb-6 space-y-4">

            {/* Mobile: cards */}
            <div className="flex flex-col gap-3 md:hidden">
              {prescriptions.length === 0 ? (
                <div className="text-gray-500">אין מרשמים</div>
              ) : (
                prescriptions.map((p, index) => (
                  <div key={`${p.id}-${index}`} className="border border-slate-200 rounded-xl p-3 space-y-2 bg-slate-50">
                    <div className="text-sm text-slate-500">תאריך: <span className="font-semibold text-slate-800">{new Date(p.date).toLocaleDateString()}</span></div>
                    <div className="text-sm text-slate-500">תרופות:
                      {p.drugs && p.drugs.length > 0 ? (
                        <ul className="list-disc list-inside mt-1 space-y-0.5">
                          {p.drugs.map((drug, drugIndex) => (
                            <li key={`${p.id}-drug-${drugIndex}`} className="text-slate-800">{typeof drug === 'string' ? drug : drug.display}</li>
                          ))}
                        </ul>
                      ) : <span className="text-slate-800"> -</span>}
                    </div>
                    <div className="text-sm text-slate-500">איש צוות מטפל: <span className="font-semibold text-slate-800">{p.doctorName}</span></div>
                    <div className="flex items-center gap-3 pt-1">
                      <ActionIconButton
                        title={t('view')}
                        onClick={() => void handlePrescriptionDocumentAction(p.id, 'view')}
                        tone="default"
                        icon={<Eye className="w-4 h-4" />}
                      />
                      <ActionIconButton
                        title={t('download_pdf')}
                        onClick={() => void handlePrescriptionDocumentAction(p.id, 'download')}
                        tone="info"
                        icon={<Download className="w-4 h-4" />}
                      />
                      <ActionIconButton
                        title={t('common.print')}
                        onClick={() => void handlePrescriptionDocumentAction(p.id, 'print')}
                        tone="default"
                        icon={<Printer className="w-4 h-4" />}
                      />
                      <ActionIconButton
                        title={t('common.edit')}
                        onClick={() => void openEditPrescriptionModal(p)}
                        tone="info"
                        icon={<Edit className="w-4 h-4" />}
                      />
                      <ActionIconButton
                        title={t('delete')}
                        onClick={() => void deletePrescription(p.id)}
                        tone="danger"
                        icon={<Trash2 className="w-4 h-4" />}
                      />
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Desktop: table */}
            <table className="hidden md:table w-full border mt-4">
              <thead>
                <tr>
                  <th className="text-right p-2">תאריך</th>
                  <th className="text-right p-2">תרופות</th>
                  <th className="text-right p-2">איש צוות מטפל</th>
                  <th className="text-right p-2">פעולות</th>
                </tr>
              </thead>
              <tbody>
                {prescriptions.map((p, index) => (
                  <tr key={`${p.id}-${index}`} className="border-t">
                    <td className="p-2 text-right">{new Date(p.date).toLocaleDateString()}</td>
                    <td className="p-2 text-right">
                      {p.drugs && p.drugs.length > 0 ? (
                        <ul className="list-disc list-inside space-y-1">
                          {p.drugs.map((drug, drugIndex) => (
                            <li key={`${p.id}-drug-${drugIndex}`}>{typeof drug === 'string' ? drug : drug.display}</li>
                          ))}
                        </ul>
                      ) : "-"}
                    </td>
                    <td className="p-2 text-right">{p.doctorName}</td>
                    <td className="p-2 text-right">
                      <div className="flex items-center justify-end gap-3">
                        <ActionIconButton
                          title={t('view')}
                          onClick={() => void handlePrescriptionDocumentAction(p.id, 'view')}
                          tone="default"
                          icon={<Eye className="w-4 h-4" />}
                        />
                        <ActionIconButton
                          title={t('download_pdf')}
                          onClick={() => void handlePrescriptionDocumentAction(p.id, 'download')}
                          tone="info"
                          icon={<Download className="w-4 h-4" />}
                        />
                        <ActionIconButton
                          title={t('common.print')}
                          onClick={() => void handlePrescriptionDocumentAction(p.id, 'print')}
                          tone="default"
                          icon={<Printer className="w-4 h-4" />}
                        />
                        <ActionIconButton
                          title={t('common.edit')}
                          onClick={() => void openEditPrescriptionModal(p)}
                          tone="info"
                          icon={<Edit className="w-4 h-4" />}
                        />
                        <ActionIconButton
                          title={t('delete')}
                          onClick={() => void deletePrescription(p.id)}
                          tone="danger"
                          icon={<Trash2 className="w-4 h-4" />}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {prescriptions.length === 0 && <div className="hidden md:block mt-4 text-gray-500">אין מרשמים</div>}
          </div>
        )}
      </div>
      )}

      {departmentFeatures.consentFormsEnabled === true && (
      <div className="bg-white rounded-2xl shadow-md overflow-hidden">
        <button
          type="button"
          onClick={() => toggleSection("consents")}
          className="w-full p-3 md:p-6 flex items-center justify-between hover:bg-slate-50 transition-colors duration-300"
        >
          <div className="flex items-center gap-2">
            <FileCheck className="w-4 h-4 text-purple-400" />
            <h3 className={`text-lg font-semibold text-slate-800 ${isRTL ? "text-right" : "text-left"}`}>
              {t('consents')}
            </h3>
            <span className={getCounterClass(signedConsents.length)}>
              {signedConsents.length}
            </span>
          </div>
          <ChevronDown
            className={`w-5 h-5 text-slate-500 transition-transform duration-300 ${
              openSections.includes("consents") ? "rotate-180" : "rotate-0"
            }`}
          />
        </button>

        {openSections.includes("consents") && (
          <div className="px-6 pb-6 space-y-4">
            {signedConsents.length === 0 ? (
              <div className="text-gray-500">{t('common.noResults')}</div>
            ) : (
              <div className="space-y-3">
                {signedConsents.map((consent) => {
                  return (
                    <div
                      key={consent.id}
                      className="border border-slate-200 rounded-xl p-3 md:p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-2"
                    >
                      <div>
                        <div className="font-semibold text-slate-800">
                          {consent.templateName || (consent.serviceName ? `${t('consent_document')} - ${consent.serviceName}` : t('consent_document'))}
                        </div>
                        <div className="text-xs text-slate-500">
                          {t('signed_on')} {formatDate(consent.signedAt)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <ActionButton
                          label={t('view')}
                          variant="secondary"
                          onClick={() => openConsent(consent.id)}
                        />
                        <ActionButton
                          label={t('download_pdf')}
                          variant="primary"
                          onClick={() => downloadConsentPdf(consent.id)}
                        />
                        <ActionButton
                          label={t('delete')}
                          variant="danger"
                          onClick={() => handleDeleteConsent(consent.id)}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
      )}

      {departmentFeatures.beforeAfterPhotosEnabled === true && (
        <div className="bg-white rounded-2xl shadow-md overflow-hidden">
          <button
            type="button"
            onClick={() => toggleSection('beforeAfterPhotos')}
            className="w-full p-3 md:p-6 flex items-center justify-between hover:bg-slate-50 transition-colors duration-300"
          >
            <div className="flex items-center gap-2">
              <ImageIcon className="w-4 h-4 text-pink-400" />
              <h3 className={`text-lg font-semibold text-slate-800 ${isRTL ? 'text-right' : 'text-left'}`}>
                {t('clientPhotos.title')}
              </h3>
              <span className={getCounterClass(photosCount)}>
                {photosCount}
              </span>
            </div>
            <ChevronDown
              className={`w-5 h-5 text-slate-500 transition-transform duration-300 ${
                openSections.includes('beforeAfterPhotos') ? 'rotate-180' : 'rotate-0'
              }`}
            />
          </button>

            <div
              className={
                openSections.includes('beforeAfterPhotos')
                  ? 'px-6 pb-6'
                  : 'hidden'
              }
            >
              <ClientBeforeAfterPhotos
                clientId={client.id}
                onCountChange={setPhotosCount}
              />
            </div>
        </div>
      )}

      {showPrescriptionModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto" dir="rtl">
            <h3 className="text-xl font-bold sticky top-0 bg-white z-10 pb-2">
              {prescriptionMode === 'edit' ? 'עריכת מרשם' : 'כתיבת מרשם'}
            </h3>

            {loadingPrescriptionData ? (
              <div className="py-10 text-center text-gray-500">טוען פרטי מרשם...</div>
            ) : (
              <>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm mb-1">תאריך</label>
                <input
                  type="date"
                  value={prescriptionForm.date}
                  onChange={(e) => setPrescriptionForm(prev => ({ ...prev, date: e.target.value }))}
                  className="w-full border rounded-lg p-2"
                />
              </div>

              <div>
                <label className="block text-sm mb-1">שם המטופל</label>
                <input
                  type="text"
                  value={client.fullName}
                  readOnly
                  className="w-full border rounded-lg p-2 bg-slate-50"
                />
              </div>

              <div>
                <label className="block text-sm mb-1">ת.ז</label>
                <input
                  type="text"
                  value={prescriptionForm.nationalId}
                  onChange={(e) => setPrescriptionForm(prev => ({ ...prev, nationalId: e.target.value }))}
                  className="w-full border rounded-lg p-2"
                />
              </div>

              <div>
                <label className="block text-sm mb-1">טלפון</label>
                <input
                  type="text"
                  value={client.phone || ''}
                  readOnly
                  className="w-full border rounded-lg p-2 bg-slate-50"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm mb-1">תרופות</label>
              <div className="space-y-2">
                {drugs.map((drug, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <DrugAutocomplete
                      onSelect={(drugData) => {
                        const display = `${drugData.name} ${drugData.dosage || ''}`.trim();
                        updateDrug(index, {
                          drugId: drugData.id,
                          name: drugData.name,
                          dosage: drugData.dosage || '',
                          display
                        });
                         setErrors(prev => ({
                          ...prev,
                          drugs: false,
                         }));
                      }}
                      placeholder={t('drugs.searchPlaceholder')}
                      className="w-full"
                    />
                    <input
                      type="text"
                      value={drug.display}
                      readOnly
                      className={`w-full border p-2 rounded bg-gray-100 ${errors.drugs ? 'border-red-500 border-2' : ''}`}
                      placeholder={t('drugs.searchPlaceholder')}
                    />
                    <button
                      type="button"
                      onClick={() => removeDrug(index)}
                      className="px-3 py-2 rounded bg-red-100 text-red-700"
                    >
                      X
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={addDrug}
                  className="px-3 py-2 rounded bg-slate-100 text-slate-700"
                >
                  +
                </button>
                  {errors.drugs && (
                    <p className="text-red-500 text-sm mt-2">
                      שדה חובה: יש לבחור תרופה מתוך הרשימה או להוסיף כטקסט חופשי.
                    </p>
                 )}
              </div>

              <label className="mt-4 block text-sm mb-1">הוראות שימוש</label>
              <textarea
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                className="w-full border p-2 rounded h-24"
              />

              {prescriptionMode === 'edit' && (
                <>
                  <label className="mt-4 block text-sm mb-1">הערות</label>
                  <textarea
                    value={prescriptionNotes}
                    onChange={(e) => setPrescriptionNotes(e.target.value)}
                    className="w-full border p-2 rounded h-20"
                  />
                </>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm mb-1">איש הצוות המטפל </label>
                <input
                  type="text"
                  value={prescriptionForm.doctorName}
                  onChange={(e) =>
                    setPrescriptionForm(prev => ({
                      ...prev,
                      doctorName: e.target.value
                    }))
                  }
                  className="w-full border rounded-lg p-2"
                />
              </div>
              <div>
                {currentStaff?.useStamp && stampSrc && (
                  <div className="mb-2 flex justify-end">
                    <img
                      src={stampSrc}
                      alt="חותמת"
                      className="h-16 object-contain border-b pb-1"
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 sticky bottom-0 bg-white z-10">
              <button
                onClick={closePrescriptionModal}
                className="px-4 py-2 rounded-lg bg-slate-200"
                disabled={savingPrescription}
              >
                ביטול
              </button>
              <button
                onClick={savePrescription}
                className="px-4 py-2 rounded-lg bg-blue-600 text-white"
                disabled={savingPrescription || !prescriptionForm.doctorName.trim()}
              >
                {savingPrescription ? 'שומר...' : prescriptionMode === 'edit' ? 'עדכן מרשם' : 'שמירה'}
              </button>
            </div>
              </>
            )}
          </div>
        </div>
      )}

      <ConsentViewModal
        isOpen={isConsentModalOpen}
        consent={selectedConsent}
        onClose={() => setIsConsentModalOpen(false)}
        onDownload={() => selectedConsent && downloadConsentPdf(selectedConsent.id)}
        resolveAssetUrl={resolveAssetUrl}
        t={t}
      />
    </div>
  )
}

/* ================= COMPONENTS ================= */

function ActionButton({ label, onClick, variant, disabled }: any) {
  const base = 'px-3 py-1.5 rounded-lg text-sm flex items-center gap-1'

  const styles = {
    primary: 'bg-blue-600 text-white',
    secondary: 'border border-slate-300 text-slate-700',
    danger: 'text-red-500',
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`${base} ${styles[variant as keyof typeof styles] || styles.secondary} ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
    >
      {label}
    </button>
  )
}

function ActionIconButton({ title, onClick, icon, tone = 'default', disabled = false }: any) {
  const toneClasses =
    tone === 'info'
      ? 'text-blue-600 hover:text-blue-800'
      : tone === 'danger'
      ? 'text-red-600 hover:text-red-700'
      : 'text-slate-600 hover:text-slate-900'

  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      disabled={disabled}
      className={`${toneClasses} transition-colors disabled:opacity-50 disabled:cursor-not-allowed`}
    >
      {icon}
    </button>
  )
}

function ConsentViewModal({ isOpen, consent, onClose, onDownload, resolveAssetUrl, t }: any) {
  if (!isOpen || !consent) return null

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-4xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="text-xl font-bold text-slate-900">
            {consent.templateName || (consent.serviceName ? `${t('consent_document')} - ${consent.serviceName}` : t('consent_document'))}
          </h3>
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700"
          >
            {t('common.close')}
          </button>
        </div>

        <div
          className="border border-slate-200 rounded-xl p-5 prose prose-sm max-w-none"
          dangerouslySetInnerHTML={{ __html: consent.consentContent }}
        />

        <div className="grid grid-cols-2 gap-6 mt-6">
          <div className="text-center">
            <div className="text-sm text-slate-500 mb-2">חתימת איש צוות מטפל</div>
            {consent.doctorSignatureUrl ? (
              <img
                src={resolveAssetUrl(consent.doctorSignatureUrl) || consent.doctorSignatureUrl}
                alt="Staff Member signature"
                className="h-16 object-contain mx-auto"
              />
            ) : (
              <span className="text-slate-400">אין</span>
            )}
          </div>

          <div className="text-center">
            <div className="text-sm text-slate-500 mb-2">חתימת לקוח</div>
            {consent.clientSignatureUrl ? (
              <img
                src={resolveAssetUrl(consent.clientSignatureUrl) || consent.clientSignatureUrl}
                alt="Client signature"
                className="h-16 object-contain mx-auto"
              />
            ) : (
              <span className="text-slate-400">אין</span>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <ActionButton
            label={t('download_pdf')}
            variant="primary"
            onClick={onDownload}
          />
        </div>
      </div>
    </div>
  )
}

function Field({ label, name, value, editing, onChange, isRTL }: any) {

  if (!editing)
    return <Display label={label} value={value || "-"} isRTL={isRTL} />

  return (
    <div>
      <label className={`block text-sm text-slate-500 mb-2 ${isRTL ? "text-right" : "text-left"}`}>
        {label}
      </label>

      <input
        name={name}
        value={value || ""}
        onChange={onChange}
        className={`w-full border rounded-lg p-3 ${
          isRTL ? "text-right" : "text-left"
        }`}
      />
    </div>
  )
}

function Display({ label, value, isRTL }: any) {
  return (
    <div className={isRTL ? "text-right" : "text-left"}>
      <p className="text-sm text-slate-500">{label}</p>
      <p className="text-base font-medium text-slate-800">{value}</p>
    </div>
  )
}

function NoteCard({ note, onUpdate, onDelete, t, language, isRTL }: any) {

  const [editing, setEditing] = useState(false)
  const [content, setContent] = useState(note.content)

  return (
    <div className="border rounded-xl p-4 bg-slate-50 space-y-3">

      {editing ? (
        <>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className={`w-full border rounded p-2 ${
              isRTL ? "text-right" : "text-left"
            }`}
          />

          <div className="flex justify-end gap-2">

            <button
              onClick={() => setEditing(false)}
              className="px-3 py-1 bg-gray-300 rounded"
            >
              {t("common.cancel")}
            </button>

            <button
              onClick={() => {
                onUpdate(note.id, content)
                setEditing(false)
              }}
              className="px-3 py-1 bg-green-600 text-white rounded"
            >
              {t("common.save")}
            </button>

          </div>
        </>
      ) : (
        <>
          <p className={isRTL ? "text-right" : "text-left"}>
            {note.content}
          </p>

          <div className="flex justify-between text-xs text-slate-400">

            <span>
              {new Date(note.createdAt).toLocaleString(language)}
            </span>

            <div className="flex gap-3">

              <button
                onClick={() => setEditing(true)}
                className="text-blue-600"
              >
                {t("common.edit")}
              </button>

              <button
                onClick={() => onDelete(note.id)}
                className="text-red-600"
              >
                {t("common.delete")}
              </button>

            </div>

          </div>
        </>
      )}
    </div>
  )
}




