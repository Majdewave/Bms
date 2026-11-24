import { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Sliders, CheckCircle, X, BarChart2, Receipt, Pill, Database, Image as ImageIcon, FileText, MessageCircle,Smartphone, FileQuestion, ScanLine, Tv, Clock3 } from 'lucide-react'
import * as apiClient from '@/api/apiClient'
import type { Features } from '@/contexts/FeatureContext'
import { useFeatures } from '@/contexts/FeatureContext'
import { useDepartmentFeatures } from '@/contexts/DepartmentFeatureContext'
import { isMedicalImagingEntitled } from '@/api/medicalImagingEntitlement'
import { isAttendanceEntitled } from '@/api/attendanceEntitlement'

interface ToggleRowProps {
  label: string
  description: string
  checked: boolean
  onChange: (val: boolean) => void
  disabled: boolean
}

function ToggleRow({ label, description, checked, onChange, disabled, icon }: ToggleRowProps & { icon: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-4 border-b border-slate-100 last:border-0 bg-transparent">
      <div className="flex items-center gap-3 flex-1 pe-4">
        <span>{icon}</span>
        <div>
          <p className="text-base font-medium leading-6 text-slate-800">{label}</p>
          <p className="text-sm leading-6 text-slate-500 mt-1">{description}</p>
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative w-12 h-6 flex-shrink-0 rounded-full transition-colors duration-300 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed ${
          checked ? 'bg-blue-600' : 'bg-gray-300'
        } ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
      >
        <div
          className={`absolute top-1 left-1 w-4 h-4 bg-white rounded-full shadow transition-transform duration-300 ${
            checked ? 'translate-x-6' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  )
}

export default function AdminFeatures() {
  const { t, i18n } = useTranslation()
  const isRTL = i18n.language === 'he' || i18n.language === 'ar'
  const { reload } = useFeatures()
  const { reload: reloadDepartmentFeatures } = useDepartmentFeatures()

  const [settings, setSettings] = useState<Features | null>(null) 
  const [medicalImagingEntitled, setMedicalImagingEntitled] = useState(false)
  const [attendanceEntitled, setAttendanceEntitled] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showToast, setShowToast] = useState(false)
  const [toastError, setToastError] = useState(false)
  const [toastMessage, setToastMessage] = useState('')

  const notify = (message: string, isError = false) => {
    setToastError(isError)
    setToastMessage(message)
    setShowToast(true)
    setTimeout(() => setShowToast(false), 3000)
  }

  useEffect(() => {
    Promise.all([
      apiClient.get<Features>('/api/features'),
      isMedicalImagingEntitled(),
      isAttendanceEntitled(),
    ])
      .then(([data, imagingEntitled, attendanceIsEntitled]) => {
        setMedicalImagingEntitled(imagingEntitled)
        setAttendanceEntitled(attendanceIsEntitled)
        setSettings({
          ...data,
          medicalImagingEnabled: imagingEntitled && data.medicalImagingEnabled,
          attendanceEnabled: attendanceIsEntitled && data.attendanceEnabled === true,
        })
      })
      .catch((error) => {
        console.error('Failed to load feature settings:', error)
      })
  }, [])

  const handleToggle = async (key: keyof Features, value: boolean) => {
    if (!settings) return;
    if (key === 'medicalImagingEnabled' && !medicalImagingEntitled) return
    if (key === 'attendanceEnabled' && !attendanceEntitled) return

    const updated: Features = {
      reportsEnabled: key === 'reportsEnabled' ? value : settings.reportsEnabled,
      invoicesEnabled: key === 'invoicesEnabled' ? value : settings.invoicesEnabled,
      quotesEnabled: key === 'quotesEnabled' ? value : settings.quotesEnabled,
      prescriptionsEnabled:
        key === 'prescriptionsEnabled' ? value : settings.prescriptionsEnabled,
      drugsEnabled: key === 'drugsEnabled' ? value : settings.drugsEnabled,
      beforeAfterPhotosEnabled:
        key === 'beforeAfterPhotosEnabled' ? value : settings.beforeAfterPhotosEnabled,
      visitSummariesEnabled: key === 'visitSummariesEnabled' ? value : settings.visitSummariesEnabled,
      teamChatEnabled: key === 'teamChatEnabled' ? value : settings.teamChatEnabled,
      queueDisplayEnabled: key === 'queueDisplayEnabled' ? value : settings.queueDisplayEnabled,
      whatsAppEnabled: key === 'whatsAppEnabled' ? value : settings.whatsAppEnabled,
      notDocumentedEnabled: key === 'notDocumentedEnabled' ? value : settings.notDocumentedEnabled,
      medicalImagingEnabled: key === 'medicalImagingEnabled' ? value : settings.medicalImagingEnabled,
      attendanceEnabled: key === 'attendanceEnabled' ? value : settings.attendanceEnabled,
    }

    setSettings(updated)
    setSaving(true)

    try {
      await apiClient.put('/api/features', updated)
      reload()
      await reloadDepartmentFeatures()

      notify(isRTL ? 'ההגדרות נשמרו בהצלחה' : 'Settings saved successfully')
    } catch {
      setSettings(settings) // rollback
      notify(isRTL ? 'שגיאה בשמירת ההגדרות' : 'Failed to save settings', true)
    } finally {
      setSaving(false)
    }
  }

  if (!settings) return null;
  
  return (
    <div className={`p-6 ${isRTL ? 'rtl' : 'ltr'}`}>
      {/* Toast */}
      {showToast && (
        <div
          className={`fixed bottom-6 ${isRTL ? 'left-6' : 'right-6'} z-50 flex items-center gap-2 px-4 py-3 rounded-xl shadow-lg text-white text-sm ${
            toastError ? 'bg-red-500' : 'bg-emerald-600'
          }`}
        >
          {toastError ? <X className="w-4 h-4" /> : <CheckCircle className="w-4 h-4" />}
          {toastMessage}
        </div>
      )}

      {/* Header */}
      <div className="flex items-center gap-3 mb-8">
        <div className="w-10 h-10 rounded-xl flex items-center justify-center">
          <Sliders className="w-5 h-5 text-blue-600" />
        </div>
        <div>
          <h1 className="text-[30px] font-bold text-gray-900 leading-tight">
            {t('features.title')}
          </h1>
          <p className="text-[16px] text-gray-500 mt-1">
            {t('features.subtitle')}
          </p>
        </div>
      </div>

      {/* Card */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-100 p-6 max-w-xl">
        <h2 className="text-lg font-semibold leading-7 text-slate-700 mb-2">
          {t('features.activeModules')}
        </h2>
        <p className="text-sm leading-6 text-slate-500 mb-4">
          {t('features.description')}
        </p>

        <ToggleRow
          label={t('features.reports')}
          description={t('features.reportsDesc') + ' - הצג את עמוד הדוחות בתפריט הניווט'}
          checked={settings?.reportsEnabled ?? false}
          onChange={(val) => handleToggle('reportsEnabled', val)}
          disabled={saving}
          icon={<BarChart2 className="w-5 h-5 text-blue-400" />}
        />

        <ToggleRow
          label={t('features.invoices')}
          description={t('features.invoicesDesc') + ' - הצג את עמוד החשבוניות בתפריט הניווט'}
          checked={settings.invoicesEnabled}
          onChange={(val) => handleToggle('invoicesEnabled', val)}
          disabled={saving}
          icon={<Receipt className="w-5 h-5 text-green-400" />}
        />

        <ToggleRow
          label={t('features.quotes', 'הצעות מחיר')}
          description={t('features.quotesDesc', 'הצג את עמוד הצעות המחיר בתפריט הניווט')}
          checked={settings.quotesEnabled}
          onChange={(val) => handleToggle('quotesEnabled', val)}
          disabled={saving}
          icon={<Receipt className="w-5 h-5 text-emerald-500" />}
        />

        <ToggleRow
          label={t('features.prescriptions')}
          description={t('features.prescriptionsDesc') + ' - הצג את אפשרות כתיבת מרשם בפרופיל הלקוח'}
          checked={settings.prescriptionsEnabled}
          onChange={(val) => handleToggle('prescriptionsEnabled', val)}
          disabled={saving}
          icon={<Pill className="w-5 h-5 text-purple-400" />}
        />

        <ToggleRow
          label={t('features.drugs')}
          description={t('features.drugsDesc') + ' - הצג את מאגר התרופות במערכת'}
          checked={settings.drugsEnabled}
          onChange={(val) => handleToggle('drugsEnabled', val)}
          disabled={saving}
          icon={<Database className="w-5 h-5 text-indigo-400" />}
        />

        <ToggleRow
          label={t('features.beforeAfterPhotos')}
          description={t('features.beforeAfterPhotosDesc') + ' - הצג העלאת תמונות לפני ואחרי בפרופיל הלקוח'}
          checked={settings.beforeAfterPhotosEnabled}
          onChange={(val) => handleToggle('beforeAfterPhotosEnabled', val)}
          disabled={saving}
          icon={<ImageIcon className="w-5 h-5 text-pink-400" />}
        />

        <ToggleRow
          label={t('features.visitSummaries')}
          description={t('features.visitSummariesDesc') + ' - הצג את אפשרות סיכומי ביקור בפרופיל הלקוח'}
          checked={settings.visitSummariesEnabled}
          onChange={(val) => handleToggle('visitSummariesEnabled', val)}
          disabled={saving}
          icon={<FileText className="w-5 h-5 text-blue-400" />}
        />

        <ToggleRow
          label="צ'אט צוות (Team Chat)"
          description="מאפשר לאנשי הצוות המחוברים לנהל שיחות פנימיות בזמן אמת. ההודעות זמניות ואינן נשמרות לאחר יציאה או רענון הדף."
          checked={settings.teamChatEnabled}
          onChange={(val) => handleToggle('teamChatEnabled', val)}
          disabled={saving}
          icon={<MessageCircle className="w-5 h-5 text-indigo-500" />}
        />

        <ToggleRow
          label="Queue Display"
          description="מסך תור ציבורי בזמן אמת (למסך המתנה/טלוויזיה) עם קישור מאובטח לפי עסק."
          checked={settings.queueDisplayEnabled}
          onChange={(val) => handleToggle('queueDisplayEnabled', val)}
          disabled={saving}
          icon={<Tv className="w-5 h-5 text-cyan-500" />}
        />
        <ToggleRow
          label="WhatsApp"
          description="הפעלת אפשרויות WhatsApp במערכת."
          checked={settings.whatsAppEnabled}
          onChange={(val) => handleToggle('whatsAppEnabled', val)}
          disabled={saving}
          icon={<Smartphone className="w-5 h-5 text-green-500" />}
        />

        <ToggleRow
          label="לא מתועד"
          description='הצגת אפשרות "לא מתועד" במערכת.'
          checked={settings.notDocumentedEnabled}
          onChange={(val) => handleToggle('notDocumentedEnabled', val)}
          disabled={saving}
          icon={<FileQuestion className="w-5 h-5 text-amber-500" />}
        />

        <ToggleRow
          label={t('features.medicalImaging')}
          description={medicalImagingEntitled
            ? t('features.medicalImagingDesc')
            : t('features.medicalImagingPlanUnavailable')}
          checked={settings.medicalImagingEnabled}
          onChange={(val) => handleToggle('medicalImagingEnabled', val)}
          disabled={saving || !medicalImagingEntitled}
          icon={<ScanLine className="w-5 h-5 text-violet-500" />}
        />
        <ToggleRow
          label={t('features.attendance')}
          description={attendanceEntitled
            ? t('features.attendanceDesc')
            : t('features.attendancePlanUnavailable')}
          checked={settings.attendanceEnabled}
          onChange={(val) => handleToggle('attendanceEnabled', val)}
          disabled={saving || !attendanceEntitled}
          icon={<Clock3 className="w-5 h-5 text-orange-500" />}
        />
      </div>
    </div>
  )
}