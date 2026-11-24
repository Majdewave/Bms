import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle, Send } from 'lucide-react'
import {
  updateInterpretationDeliveryStatus,
  type InterpretationRequest,
} from '@/api/imagingInterpretations'

export default function InterpretationDeliveryStatus({
  request,
  onUpdated,
}: {
  request: InterpretationRequest
  onUpdated: (request: InterpretationRequest) => void
}) {
  const { t, i18n } = useTranslation()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  if (request.status !== 'Completed') return null

  const isSent = Boolean(request.sentToClientAt)
  const updateStatus = async () => {
    if (saving) return
    setSaving(true)
    setError('')
    setSuccess('')
    try {
      const updated = await updateInterpretationDeliveryStatus(request.id, !isSent)
      onUpdated(updated)
      setSuccess(t('imaging.deliveryStatus.saved'))
    } catch {
      setError(t('imaging.deliveryStatus.error'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section dir={i18n.dir()} className="mt-3 rounded-lg border border-slate-200 bg-white p-3" aria-label={t('imaging.deliveryStatus.title')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-slate-800">{t('imaging.deliveryStatus.title')}</p>
          <p className="text-xs text-slate-500">{t('imaging.deliveryStatus.description')}</p>
          {!isSent && (
            <p className="mt-1 text-sm text-slate-600">{t('imaging.deliveryStatus.notSent')}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isSent ? (
            <>
              <button
                type="button"
                disabled
                aria-pressed="true"
                className="inline-flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800"
              >
                <CheckCircle aria-hidden="true" className="h-4 w-4" />
                {t('imaging.deliveryStatus.sentToClient')}
              </button>
              {request.sentToClientAt && (
                <span className="w-full text-end text-xs text-slate-500">
                  {new Date(request.sentToClientAt).toLocaleString(i18n.language)}
                </span>
              )}
              <button
                type="button"
                onClick={() => void updateStatus()}
                disabled={saving}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving ? t('imaging.deliveryStatus.saving') : t('imaging.deliveryStatus.markNotSent')}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void updateStatus()}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-900 shadow-sm transition-colors hover:bg-amber-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Send aria-hidden="true" className="h-4 w-4" />
              {saving ? t('imaging.deliveryStatus.saving') : t('imaging.deliveryStatus.markSent')}
            </button>
          )}
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      {success && <p role="status" className="mt-2 text-sm text-emerald-700">{success}</p>}
    </section>
  )
}
