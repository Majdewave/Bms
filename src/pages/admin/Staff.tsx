import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge } from '@/components'
import { useAuth } from '@/contexts/AuthContext'
import { useTenant } from '@/contexts/TenantContext'
import { useFeatures } from '@/contexts/FeatureContext'
import { staffService } from '@/api/staff'
import { departmentService, type Department } from '@/api/departmentService'
import type { StaffMember, StaffPermission, VisibleMenuItem } from '@/api'
import { useTranslation } from 'react-i18next'
import {
  Plus,
  BarChart3,
  Search,
  Pencil,
  Ban,
  Trash2,
  Mail,
  User,
  FileText,
  Calendar,
  Folder,
  ChevronDown,
  ChevronUp,
  Check,
  X,
} from 'lucide-react'

export default function AdminStaff() {
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()
  const isRTL = i18n.dir() === 'rtl'
  const { hasPermission, user } = useAuth()
  const { productType } = useTenant()
  const { features } = useFeatures()
  const isBusiness = productType === 'business'
  const canManageStaff = hasPermission('manage_staff') && (!isBusiness || user?.role === 'admin')
  const canAccessWorkSummary = canManageStaff &&
    (features?.attendanceEnabled === true || features?.medicalImagingEnabled === true)
  const canViewBusinessTeam = isBusiness && user?.role === 'staff'

  const [staff, setStaff] = useState<StaffMember[]>([])
  const [loading, setLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [editingStaff, setEditingStaff] = useState<StaffMember | null>(null)
  const [savingStaff, setSavingStaff] = useState(false)
  const [sendingLink, setSendingLink] = useState<string | null>(null)
  const [role, setRole] = useState('Staff')
  const isInterpreter = role === 'Interpreter'
  const isTechnician = role === 'Technician'
  const isSpecializedRole = isInterpreter || isTechnician
  const [departments, setDepartments] = useState<Department[]>([])
  const [loadingDepartments, setLoadingDepartments] = useState(false)
  const [departmentError, setDepartmentError] = useState('')
  const [openMobileCards, setOpenMobileCards] = useState<Record<string, boolean>>({})
  

  // Form state
  const [formData, setFormData] = useState({
    FullName: '',
    Email: '',
    Password: '',
    RoleLabel: '',
    Permissions: [] as StaffPermission[],
    DepartmentIds: [] as string[],
    VisibleMenuItems: [] as VisibleMenuItem[],
    IsActive: true,
    UseStamp: false,
    StampUrl: '',
  })
  
  const [stampFile, setStampFile] = useState<File | null>(null)
  const [stampPreview, setStampPreview] = useState<string>('')
  const [uploadingStamp, setUploadingStamp] = useState(false)

  const allPermissionOptions: Array<{ permission: StaffPermission; icon: typeof User }> = [
    { permission: 'manage_clients', icon: User },
    { permission: 'manage_appointments', icon: Calendar },
    { permission: 'manage_invoices', icon: FileText },
    { permission: 'manage_quotes', icon: FileText },
    { permission: 'manage_projects', icon: Folder },
    { permission: 'manage_notes', icon: Pencil },
    { permission: 'manage_files', icon: Folder },
  ]
  const permissionOptions = allPermissionOptions.filter(({ permission }) => !isBusiness || permission !== 'manage_appointments')

  
  useEffect(() => {
    if (!canManageStaff && !canViewBusinessTeam) {
      navigate('/unauthorized')
      return
    }
    loadStaff()
  }, [canManageStaff, canViewBusinessTeam, navigate])

  useEffect(() => {
    if (role === 'Admin') {
      setFormData((prev) => ({ ...prev, Permissions: [] }))
    }

    if (isSpecializedRole) {
      setDepartmentError('')
      setFormData((prev) => ({
        ...prev,
        Permissions: [],
        DepartmentIds: [],
        VisibleMenuItems: [],
        UseStamp: false,
        StampUrl: '',
      }))
      setStampFile(null)
      setStampPreview('')
    }
  }, [isSpecializedRole])

  useEffect(() => {
    const loadDepartments = async () => {
      setLoadingDepartments(true)
      try {
        const data = await departmentService.getDepartments()
        setDepartments(Array.isArray(data) ? data : [])
      } catch (error) {
        console.error('Failed to load departments:', error)
        setDepartments([])
      } finally {
        setLoadingDepartments(false)
      }
    }

    loadDepartments()
  }, [])

  const loadStaff = async () => {
    setLoading(true)
    try {
      const response = await staffService.getStaffMembers()
      const list = Array.isArray(response)
        ? response
        : response?.items ?? response?.data ?? [];
      setStaff(list)
    } catch (error) {
      console.error('Failed to load staff:', error)
      setStaff([])
    } finally {
      setLoading(false)
    }
  }

  const handleCreateOrUpdate = async () => {
    setDepartmentError('')

    if (
      !formData.FullName.trim() ||
      !formData.Email.trim() ||
      !formData.RoleLabel.trim() ||
      (!editingStaff && !isInterpreter && !formData.Password.trim())
    ) {
      console.warn('Validation failed: Missing required fields');
      console.log('Form Data:', formData);
      console.log('Editing Staff:', editingStaff);
      alert(t('admin.staff.validation.requiredFields'))
      return
    }

    const selectedDepartmentIds = formData.DepartmentIds || []
    if (role === 'Staff' && selectedDepartmentIds.length === 0 && !isBusiness) {
      setDepartmentError(t('admin.staff.validation.departmentRequired'))
      return
    }

    setSavingStaff(true)
    try {
      const normalizedRole = role
      const isInterpreterRole = normalizedRole === 'Interpreter'
      const isTechnicianRole = normalizedRole === 'Technician'
      const isSpecialized = isInterpreterRole || isTechnicianRole
      const permissions = isSpecialized || normalizedRole === 'Admin' ? [] : formData.Permissions
      const departmentIds = isSpecialized ? [] : selectedDepartmentIds
      const visibleMenuItems = isSpecialized ? [] : formData.VisibleMenuItems

      if (editingStaff) {
        // UPDATE FLOW
        let updatePayload = {
          ...formData,
          role: normalizedRole,
          Permissions: permissions,
          DepartmentIds: departmentIds,
          VisibleMenuItems: visibleMenuItems,
          UseStamp: isSpecialized ? false : formData.UseStamp,
          StampUrl: isSpecialized ? '' : formData.StampUrl,
        }
        // If uploading a new stamp, never send UseStamp: true with empty StampUrl
        if (stampFile && !isSpecialized) {
          updatePayload = {
            ...updatePayload,
            UseStamp: false,
            StampUrl: null,
          }
        }
        await staffService.updateStaffMember(editingStaff.id, updatePayload)

        if (stampFile) {
          setUploadingStamp(true)
          try {
            await staffService.uploadStamp(editingStaff.id, stampFile)
          } catch (error) {
            console.error('Failed to upload stamp:', error)
            alert(t('admin.staff.errors.stampUploadFailed') || 'Failed to upload stamp')
          } finally {
            setUploadingStamp(false)
          }
        }
        await loadStaff()
        closeModal()
        return
      }

      // CREATE FLOW
      // Always create staff first, with UseStamp: false and no StampUrl
    const createPayload = {
      ...formData,
      Password: isInterpreterRole ? undefined : formData.Password,
      UseStamp: false,
      StampUrl: '',
      role: normalizedRole,
      Permissions: permissions,
      DepartmentIds: departmentIds,
      VisibleMenuItems: visibleMenuItems,
    }
      const created = await staffService.createStaffMember(createPayload)
      let staffId = created?.id
      let stampUrl = ''

      if (stampFile && staffId && !isSpecialized) {
        setUploadingStamp(true)
        try {
          const uploadResult = await staffService.uploadStamp(staffId, stampFile)
          stampUrl = uploadResult.stampUrl
        } catch (error) {
          console.error('Failed to upload stamp:', error)
          alert(t('admin.staff.errors.stampUploadFailed') || 'Failed to upload stamp')
        } finally {
          setUploadingStamp(false)
        }
      }

      // If stamp was uploaded, update UseStamp and StampUrl
      if (staffId && stampUrl) {
        try {
          await staffService.updateStaffMember(staffId, {
            ...formData,
            UseStamp: true,
            StampUrl: stampUrl,
            role: normalizedRole,
            Permissions: permissions,
            DepartmentIds: departmentIds,
            VisibleMenuItems: visibleMenuItems,
          })
        } catch (error) {
          console.error('Failed to update staff with stamp:', error)
        }
      }

      await loadStaff()
      closeModal()
    } catch (error) {
      console.error('Failed to save staff:', error)
      alert(t('admin.staff.errors.saveFailed'))
    } finally {
      setSavingStaff(false)
    }
  }

  const handleToggleStatus = async (staffMember: StaffMember) => {
    if (staffMember.isOwner) return

    try {
      await staffService.toggleStaffStatus(staffMember)
      await loadStaff()
    } catch (error) {
      console.error('Failed to toggle status:', error)
      alert(t('admin.staff.errors.toggleFailed'))
    }
  }

  const handleDelete = async (staffMember: StaffMember) => {
    if (staffMember.isOwner) return
    if (!confirm(t('admin.staff.confirmDelete'))) return

    try {
      await staffService.deleteStaffMember(staffMember.userId)
      setStaff(staff.filter(s => s.id !== staffMember.id))
    } catch (error) {
      console.error('Failed to delete staff:', error)
      alert(t('admin.staff.errors.deleteFailed'))
    }
  }

  const handleSendLoginLink = async (id: string, email: string) => {
    setSendingLink(id)
    try {
      await staffService.sendLoginLink(id)
      alert(t('admin.staff.loginLinkSent', { email }))
    } catch (error) {
      console.error('Failed to send login link:', error)
      alert(t('admin.staff.errors.sendLinkFailed'))
    } finally {
      setSendingLink(null)
    }
  }

  const openEditModal = (staffMember: StaffMember) => {
    setEditingStaff(staffMember)
    setRole(staffMember.isOwner ? 'Admin' : staffMember.role || 'Staff')
    setDepartmentError('')
    setFormData({
      FullName: staffMember.fullName || staffMember.name || '',
      Email: staffMember.email || '',
      Password: '',
      RoleLabel: staffMember.roleLabel || staffMember.role || '',
      Permissions: staffMember.permissions || [],
      DepartmentIds: staffMember.departmentIds || [],
      VisibleMenuItems: staffMember.visibleMenuItems || [],
      IsActive: staffMember.isActive ?? true,
      UseStamp: staffMember.useStamp ?? false,
      StampUrl: staffMember.stampUrl || '',
    })
    setStampFile(null)
    setStampPreview(staffMember.stampUrl || '')
    setShowModal(true)
  }

  const closeModal = () => {
    setShowModal(false)
    setEditingStaff(null)
    setRole('Staff')
    setDepartmentError('')
    setFormData({
      FullName: '',
      Email: '',
      Password: '',
      RoleLabel: '',
      Permissions: [],
      DepartmentIds: [],
      VisibleMenuItems: [],
      IsActive: true,
      UseStamp: false,
      StampUrl: '',
    })
    setStampFile(null)
    setStampPreview('')
  }

  const togglePermission = (permission: StaffPermission) => {
    setFormData(prev => ({
      ...prev,
      permissions: prev.permissions.includes(permission)
        ? prev.permissions.filter(p => p !== permission)
        : [...prev.permissions, permission],
    }))
  }

  const toggleMenuItem = (item: VisibleMenuItem) => {
    setFormData(prev => ({
      ...prev,
      visibleMenuItems: prev.visibleMenuItems.includes(item)
        ? prev.visibleMenuItems.filter(i => i !== item)
        : [...prev.visibleMenuItems, item],
    }))
  }

  const toggleDepartment = (departmentId: string) => {
    setDepartmentError('')
    setFormData((prev) => ({
      ...prev,
      DepartmentIds: prev.DepartmentIds.includes(departmentId)
        ? prev.DepartmentIds.filter((id) => id !== departmentId)
        : [...prev.DepartmentIds, departmentId],
    }))
  }

  const handleStampFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      if (!file.type.startsWith('image/png')) {
        alert('Please select a PNG image file')
        return
      }
      setStampFile(file)
      const reader = new FileReader()
      reader.onload = (event) => {
        setStampPreview(event.target?.result as string)
      }
      reader.readAsDataURL(file)
    }
  }

  const filteredStaff = (staff ?? []).filter(Boolean).filter(s =>
    (s.fullName ?? '').toLowerCase().includes((searchQuery ?? '').toLowerCase()) ||
    (s.email ?? '').toLowerCase().includes((searchQuery ?? '').toLowerCase()) ||
    (s.roleLabel ?? '').toLowerCase().includes((searchQuery ?? '').toLowerCase())
  )

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary-600"></div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="mb-8">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex-1">
            <h1 className="text-3xl font-bold text-slate-900">{t('admin.staff.title')}</h1>
            <p className="text-base text-slate-600 mt-2">{canViewBusinessTeam ? t('businessShell.team.readOnly') : t('admin.staff.subtitle')}</p>
          </div>

          {(canManageStaff || canViewBusinessTeam) && <div className="flex w-full flex-col gap-2 sm:flex-row md:w-auto">
            {canAccessWorkSummary && (
              <button
                type="button"
                dir={isRTL ? 'rtl' : 'ltr'}
                onClick={() => navigate(isBusiness ? '/business/work-summary' : '/admin/work-summary')}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-800 transition-colors hover:bg-indigo-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700 md:w-auto"
              >
                <BarChart3 aria-hidden="true" data-testid="work-summary-icon" className="h-4 w-4" />
                {t('workSummary.open')}
              </button>
            )}
            {canManageStaff && (
            <button
              type="button"
              onClick={() => setShowModal(true)}
              className="btn-primary btn-md gap-2 w-full justify-center md:w-auto"
            >
              <Plus className="w-4 h-4" />
              {t('admin.staff.addNew')}
            </button>
            )}
          </div>}
        </div>
      </div>

      {/* Search */}
      <div className="card">
        <div className="relative">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
          <input
            type="text"
            placeholder={t('admin.staff.searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="input ps-10 w-full"
          />
        </div>
      </div>

      {/* Staff Table */}
      <div className="card">
        {filteredStaff.length === 0 ? (
          <div className="text-center py-12">
            <p className="text-slate-600">{t('admin.staff.noResults')}</p>
          </div>
        ) : (
          <>
            <div className="hidden max-[540px]:flex flex-col gap-2 p-3">
              {filteredStaff.map((staffMember, idx) => {
                const isOpen = Boolean(openMobileCards[staffMember.id])
                return (
                <div
                  key={staffMember.id}
                  className="rounded-xl border border-slate-200 shadow-md overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setOpenMobileCards((current) => ({ ...current, [staffMember.id]: !current[staffMember.id] }))}
                    className="w-full px-4 py-3 bg-indigo-500 hover:bg-indigo-600 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 text-start">
                        <div className="flex items-center gap-2 text-white font-bold">
                          <User className="w-4 h-4 shrink-0" />
                          <p className="truncate">{staffMember.fullName}</p>
                        </div>
                        <p className="mt-1 text-xs text-white/90 truncate">{staffMember.roleLabel}</p>
                      </div>
                      <span className={`text-white transition-transform duration-300 ${isOpen ? 'rotate-180' : ''}`}>
                        {isOpen ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
                      </span>
                    </div>
                  </button>

                  <div className={`overflow-hidden transition-all duration-300 ${isOpen ? 'max-h-[640px] opacity-100' : 'max-h-0 opacity-0'}`}>
                    <div className={`px-4 py-3 flex flex-col gap-2 ${
                      idx % 2 === 0 ? 'bg-sky-100 border-t border-sky-200' : 'bg-white border-t border-slate-100'
                    }`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="mt-1 flex items-center gap-2 flex-wrap">
                            <span className="text-sm text-slate-500">{t('admin.staff.table.role')}:</span>
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-sm font-medium bg-blue-100 text-blue-700">
                              {staffMember.roleLabel}
                            </span>
                            {!canViewBusinessTeam && <>
                              <span className="text-sm text-slate-500">{t('admin.staff.table.status')}:</span>
                              <Badge variant={staffMember.isActive ? 'success' : 'slate'}>
                                {staffMember.isActive ? t('admin.staff.status.active') : t('admin.staff.status.inactive')}
                              </Badge>
                            </>}
                          </div>
                        </div>
                        {staffMember.isOwner ? (
                          <span className="px-2 py-1 text-sm font-semibold bg-amber-100 text-amber-800 rounded-full shrink-0">
                            {t('admin.staff.owner')}
                          </span>
                        ) : staffMember.role?.toLowerCase() === 'admin' ? (
                          <span className="px-2 py-1 text-sm font-semibold bg-purple-100 text-purple-700 rounded-full shrink-0">
                            אדמין
                          </span>
                        ) : !canViewBusinessTeam ? (
                          <span className="text-sm text-slate-500 shrink-0">
                            {(staffMember.permissions?.length ?? 0)} {t('admin.staff.permissionsLabel')}
                          </span>
                        ) : null}
                      </div>

                      {!canViewBusinessTeam && <div className="flex items-center gap-2 text-sm text-slate-700 break-all">
                        <Mail className="w-4 h-4 text-slate-400 shrink-0" />
                        <span className="text-sm"><span className="text-slate-500">{t('admin.staff.table.email')}:</span> {staffMember.email}</span>
                      </div>}

                      {!canViewBusinessTeam && <div className="text-sm text-slate-700">
                        <span className="text-slate-500">{t('admin.staff.table.phone', 'Phone')}:</span> {(staffMember as any).phone || '—'}
                      </div>}

                      {!canViewBusinessTeam && <div className="text-sm text-slate-700">
                        <span className="text-slate-500">{t('admin.staff.table.lastLogin')}:</span> {(staffMember.lastLoginAt || staffMember.lastLogin) ? formatDate(staffMember.lastLoginAt || staffMember.lastLogin || '') : '—'}
                      </div>}

                      {!canViewBusinessTeam && <div className="text-sm text-slate-700 flex items-center gap-2 flex-wrap">
                        <span className="text-slate-500">{t('admin.staff.form.stamp', 'Stamp')}:</span>
                        {staffMember.useStamp ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-700">Enabled</span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600">Disabled</span>
                        )}
                      </div>}

                      {!canViewBusinessTeam && staffMember.useStamp && staffMember.stampUrl && (
                        <div className="border border-slate-200 rounded-lg bg-white p-3 w-fit">
                          <img src={staffMember.stampUrl} alt="Staff stamp" className="max-h-14 object-contain" />
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-2 pt-1">
                        {canManageStaff && <button
                          onClick={() => openEditModal(staffMember)}
                          className="p-2 rounded-lg text-gray-500 hover:bg-blue-50 hover:text-blue-600 transition"
                          title={t('admin.staff.actions.edit')}
                        >
                          <Pencil className="w-4 h-4" />
                        </button>}
                        {canManageStaff && <button
                          onClick={() => handleToggleStatus(staffMember)}
                          disabled={staffMember.isOwner}
                          className={`p-2 rounded-lg transition-colors ${staffMember.isOwner ? 'cursor-not-allowed text-slate-300' :
                            staffMember.isActive
                              ? 'text-slate-400 hover:text-amber-600 hover:bg-amber-50'
                              : 'text-slate-400 hover:text-green-600 hover:bg-green-50'}
                          }`}
                          title={staffMember.isOwner ? t('admin.staff.ownerProtected') : t(`admin.staff.actions.${staffMember.isActive ? 'block' : 'unblock'}`)}
                        >
                          <Ban className="w-4 h-4" />
                        </button>}
                        {canManageStaff && <button
                          onClick={() => handleDelete(staffMember)}
                          disabled={staffMember.isOwner}
                          className={`p-2 rounded-lg transition ${staffMember.isOwner ? 'cursor-not-allowed text-slate-300' : 'text-gray-500 hover:bg-red-50 hover:text-red-600'}`}
                          title={staffMember.isOwner ? t('admin.staff.ownerProtected') : t('admin.staff.actions.delete')}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>}
                      </div>
                    </div>
                  </div>
                </div>
              )})}
            </div>

            <div className="max-[540px]:hidden overflow-x-auto">
              <table dir={isRTL ? 'rtl' : 'ltr'} className="w-full">
                <thead>
                  <tr className="border-b border-slate-200">
                    {canViewBusinessTeam ? (
                      <>
                        <th className={`px-6 py-3 text-xs font-semibold text-slate-600 uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('admin.staff.table.name')}</th>
                        <th className={`px-6 py-3 text-xs font-semibold text-slate-600 uppercase ${isRTL ? 'text-right' : 'text-left'}`}>{t('admin.staff.table.role')}</th>
                      </>
                    ) : isRTL ? (
                      <>
                        <th className="px-6 py-3 text-right text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.name')}
                        </th>
                        <th className="px-6 py-3 text-right text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.email')}
                        </th>
                        <th className="px-6 py-3 text-right text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.role')}
                        </th>
                        <th className="px-6 py-3 text-right text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.status')}
                        </th>
                        <th className="px-6 py-3 text-right text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.lastLogin')}
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.actions')}
                        </th>
                      </>
                    ) : (
                      <>
                        <th className="px-6 py-3 text-left text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.name')}
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.email')}
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.role')}
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.status')}
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.lastLogin')}
                        </th>
                        <th className="px-6 py-3 text-right text-xs font-semibold text-slate-600 uppercase">
                          {t('admin.staff.table.actions')}
                        </th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredStaff.map((staffMember) => (
                    <tr key={staffMember.id} className="hover:bg-slate-50">
                      <td className="px-6 py-4">
                        <div>
                          <p className="font-medium text-slate-900">{staffMember.fullName}</p>
                            {staffMember.isOwner ? (
                              <span className="px-2 py-1 text-xs font-semibold bg-amber-100 text-amber-800 rounded-full">
                                {t('admin.staff.owner')}
                              </span>
                            ) : staffMember.role?.toLowerCase() === 'admin' ? (
                              <span className="px-2 py-1 text-xs font-semibold bg-purple-100 text-purple-700 rounded-full">
                                אדמין
                              </span>
                            ) : !canViewBusinessTeam ? (
                              <span className="text-sm text-slate-500">
                                {(staffMember.permissions?.length ?? 0)} {t('admin.staff.permissionsLabel')}
                              </span>
                            ) : null}
                        </div>
                      </td>
                      {!canViewBusinessTeam && <td className="px-6 py-4 text-slate-700">{staffMember.email}</td>}
                      <td className="px-6 py-4">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-700">
                          {staffMember.roleLabel}
                        </span>
                      </td>
                      {!canViewBusinessTeam && <td className="px-6 py-4">
                        <Badge variant={staffMember.isActive ? 'success' : 'slate'}>
                          {staffMember.isActive ? t('admin.staff.status.active') : t('admin.staff.status.inactive')}
                        </Badge>
                      </td>}
                      {!canViewBusinessTeam && <td className="px-6 py-4 text-sm text-slate-600">
                        {(staffMember.lastLoginAt || staffMember.lastLogin) ? formatDate(staffMember.lastLoginAt || staffMember.lastLogin || '') : '—'}
                      </td>}
                      {canManageStaff && <td className={`px-6 py-4 ${isRTL ? 'text-left' : 'text-right'}`}>
                        <div className={`flex items-center gap-2 ${isRTL ? 'justify-start' : 'justify-end'}`}>
                          <button
                            onClick={() => openEditModal(staffMember)}
                            className="p-2 rounded-lg text-gray-500 hover:bg-blue-50 hover:text-blue-600 transition"
                            title={t('admin.staff.actions.edit')}
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleToggleStatus(staffMember)}
                            disabled={staffMember.isOwner}
                            className={`p-2 rounded-lg transition-colors ${staffMember.isOwner ? 'cursor-not-allowed text-slate-300' :
                              staffMember.isActive
                                ? 'text-slate-400 hover:text-amber-600 hover:bg-amber-50'
                                : 'text-slate-400 hover:text-green-600 hover:bg-green-50'}
                            }`}
                            title={staffMember.isOwner ? t('admin.staff.ownerProtected') : t(`admin.staff.actions.${staffMember.isActive ? 'block' : 'unblock'}`)}
                          >
                            <Ban className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleDelete(staffMember)}
                            disabled={staffMember.isOwner}
                            className={`p-2 rounded-lg transition ${staffMember.isOwner ? 'cursor-not-allowed text-slate-300' : 'text-gray-500 hover:bg-red-50 hover:text-red-600'}`}
                            title={staffMember.isOwner ? t('admin.staff.ownerProtected') : t('admin.staff.actions.delete')}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Add/Edit Modal */}
      {canManageStaff && showModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            {/* Header */}
            <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between">
              <h2 className="text-xl font-semibold text-slate-900">
                {editingStaff ? t('admin.staff.editTitle') : t('admin.staff.createTitle')}
              </h2>
              <button
                onClick={closeModal}
                className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-6 space-y-6">
              {/* Basic Info */}
              <div className="space-y-4">
                <h3 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">
                  {t('admin.staff.form.basicInfo')}
                </h3>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-2">
                    {t('admin.staff.form.name')} *
                  </label>
                  <input
                    type="text"
                    value={formData.FullName}
                    onChange={(e) => setFormData({ ...formData, FullName: e.target.value })}
                    className="input w-full"
                    placeholder={t('admin.staff.form.namePlaceholder')}
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-2">
                    {t('admin.staff.form.email')} *
                  </label>
                  <input
                    type="email"
                    value={formData.Email}
                    onChange={(e) => setFormData({ ...formData, Email: e.target.value })}
                    className="input w-full"
                    placeholder={t('admin.staff.form.emailPlaceholder')}
                  />
                </div>
                {!isInterpreter && (!editingStaff?.isOwner || user?.id === editingStaff.userId) && (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-2">
                    {t('admin.staff.form.password')} *
                  </label>
                  <input
                    type="password"
                    value={formData.Password}
                    onChange={(e) => setFormData({ ...formData, Password: e.target.value })}
                    className="input w-full"
                    placeholder={t('admin.staff.form.passwordPlaceholder')}
                  />
                </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-2">
                    {t('admin.staff.form.role')}
                  </label>
                  <input
                    type="text"
                    value={formData.RoleLabel}
                    onChange={(e) => setFormData({ ...formData, RoleLabel: e.target.value })}
                    className="input w-full"
                    placeholder={t('admin.staff.form.rolePlaceholder')}
                  />
                  <p className="text-xs text-slate-500 mt-1">{t('admin.staff.form.roleHint')}</p>
                </div>

                <div>
                  <label className="block mb-2 font-medium">{t('admin.staff.form.userType')}</label>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    disabled={editingStaff?.isOwner}
                    className="w-full border rounded p-2 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
                  >
                    <option value="Staff">{t('admin.staff.form.userTypes.staff')}</option>
                    <option value="Admin">{t('admin.staff.form.userTypes.admin')}</option>
                    {!isBusiness && <option value="Interpreter">{t('admin.staff.form.userTypes.interpreter')}</option>}
                    <option value="Technician">{t('admin.staff.form.userTypes.technician')}</option>
                  </select>
                  {editingStaff?.isOwner && (
                    <p className="text-xs text-slate-500 mt-1">{t('admin.staff.ownerProtected')}</p>
                  )}
                </div>
              </div>

              {/* Permissions */}
              {role === 'Staff' && (
              <div className="space-y-4">
                <h3 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">
                  {t('admin.staff.form.permissions')}
                </h3>
                <p className="text-sm text-slate-600">{t('admin.staff.form.permissionsHint')}</p>

                <div className="space-y-3">
                  {permissionOptions.map(({ permission, icon: PermissionIcon }) => (
                    <label
                      key={permission}
                      className="flex items-start gap-3 p-3 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={formData.Permissions.includes(permission)}
                        onChange={() => setFormData(prev => ({ ...prev, Permissions: prev.Permissions.includes(permission) ? prev.Permissions.filter(p => p !== permission) : [...prev.Permissions, permission] }))}
                        className="mt-0.5 w-4 h-4 text-primary-600 rounded border-slate-300 focus:ring-2 focus:ring-primary-500"
                      />
                      <div className="flex-1">
                        <p className="font-medium text-slate-900 inline-flex items-center gap-2">
                          <PermissionIcon className="w-4 h-4 text-slate-500" />
                          {t(`admin.staff.permissions.${permission}.title`)}
                        </p>
                        <p className="text-xs text-slate-500">
                          {t(`admin.staff.permissions.${permission}.description`)}
                        </p>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
              )}

              {/* Departments */}
              {!isSpecializedRole && !isBusiness && (
              <div className="space-y-4">
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">
                    {t('admin.staff.form.departments')}
                  </h3>
                  <p className="text-sm text-slate-600">{t('admin.staff.form.departmentsHint')}</p>
                  {role.toLowerCase() === 'admin' && (
                    <p className="text-xs text-slate-500">{t('admin.staff.form.adminDepartmentsNote')}</p>
                  )}
                </div>

                {loadingDepartments ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-500">
                    {t('common.loading')}
                  </div>
                ) : departments.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-500">
                    {t('admin.staff.form.noDepartments')}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                    {departments.map((department) => {
                      const selected = formData.DepartmentIds.includes(department.id)
                      return (
                        <label
                          key={department.id}
                          className={`cursor-pointer rounded-2xl border p-4 transition shadow-sm hover:shadow-md ${selected ? 'border-sky-500 bg-sky-50' : 'border-slate-200 bg-white hover:border-sky-300'}`}
                        >
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={selected}
                              onChange={() => toggleDepartment(department.id)}
                              className="mt-1 h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-start justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className="h-3.5 w-3.5 shrink-0 rounded-full ring-2 ring-white shadow-sm"
                                    style={{ backgroundColor: department.color || '#3B82F6' }}
                                  />
                                  <span className="font-semibold text-slate-900 break-words whitespace-normal">{department.name}</span>
                                </div>
                                <span className={`rounded-full px-2 py-0.5 text-xs font-medium w-auto ${department.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                                  {department.isActive ? t('admin.departments.status.active') : t('admin.departments.status.inactive')}
                                </span>
                              </div>
                              <p className="mt-2 text-sm text-slate-600 line-clamp-2">
                                {department.description || t('admin.departments.noDescription')}
                              </p>
                            </div>
                          </div>
                        </label>
                      )
                    })}
                  </div>
                )}

                {departmentError && (
                  <p className="text-sm text-red-600">{departmentError}</p>
                )}
              </div>
              )}

              {/* Menu Visibility */}
              {!isSpecializedRole && (
              <div className="space-y-4">
                <h3 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">
                  {t('admin.staff.form.menuVisibility')}
                </h3>
                <p className="text-sm text-slate-600">{t('admin.staff.form.menuVisibilityHint')}</p>

                <div className="space-y-3">
                  {(['clients', ...(!isBusiness ? ['appointments' as const] : [])] as VisibleMenuItem[]).map((item) => (
                    <label
                      key={item}
                      className="flex items-center gap-3 p-3 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={formData.VisibleMenuItems.includes(item)}
                        onChange={() => setFormData(prev => ({ ...prev, VisibleMenuItems: prev.VisibleMenuItems.includes(item) ? prev.VisibleMenuItems.filter(i => i !== item) : [...prev.VisibleMenuItems, item] }))}
                        className="w-4 h-4 text-primary-600 rounded border-slate-300 focus:ring-2 focus:ring-primary-500"
                      />
                      <span className="font-medium text-slate-900">
                        {t(`admin.staff.menuItems.${item}`)}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              )}

              {/* Stamp Settings */}
              {!isSpecializedRole && (
              <div className="space-y-4 border-t border-slate-200 pt-6">
                <h3 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">
                  Stamp Settings
                </h3>

                <label className="flex items-center gap-3 p-3 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formData.UseStamp}
                    onChange={(e) => setFormData(prev => ({ ...prev, UseStamp: e.target.checked }))}
                    className="w-4 h-4 text-primary-600 rounded border-slate-300 focus:ring-2 focus:ring-primary-500"
                  />
                  <span className="font-medium text-slate-900">
                    Use stamp in documents
                  </span>
                </label>

                {formData.UseStamp && (
                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-2">
                        Upload Stamp (PNG only)
                      </label>
                      <input
                        type="file"
                        accept="image/png"
                        onChange={handleStampFileChange}
                        disabled={uploadingStamp}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-transparent disabled:opacity-50"
                      />
                      <p className="text-xs text-slate-500 mt-1">
                        Maximum 5MB, PNG format only
                      </p>
                    </div>

                    {stampPreview && (
                      <div className="flex items-center justify-center p-4 border border-slate-200 rounded-lg bg-slate-50">
                        <img
                          src={stampPreview}
                          alt="Stamp preview"
                          className="max-h-32 max-w-32 object-contain"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
              )}
            </div>

            {/* Footer */}
            <div className="border-t border-slate-200 px-6 py-4 flex items-center justify-end gap-3 bg-slate-50">
              <button
                onClick={closeModal}
                className="btn-ghost"
                disabled={savingStaff}
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={handleCreateOrUpdate}
                className="btn-primary btn-md gap-2"
                disabled={savingStaff}
              >
                {savingStaff ? (
                  <>
                    <div className="animate-spin w-4 h-4 border-2 border-white border-t-transparent rounded-full" />
                    {t('common.saving')}
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    {editingStaff ? t('admin.staff.update') : t('admin.staff.create')}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
