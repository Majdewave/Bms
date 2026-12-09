import { Check, X, UserCheck, Play, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

type Props = {
  type: 'arrived' | 'start' | 'complete' | 'cancel' | 'noshow' | 'notDocumented'
  onClick: () => void
  disabled?: boolean
  loading?: boolean
}

export default function ActionButton({ type, onClick, disabled = false, loading = false }: Props) {
  const { t } = useTranslation()

  const config = {
    arrived: {
      label: t('appointments.actions.arrived'),
      icon: <UserCheck size={16} />,
      className: 'bg-yellow-100 text-yellow-700 hover:bg-yellow-200',
    },
    start: {
      label: t('appointments.actions.start'),
      icon: <Play size={16} />,
      className: 'bg-blue-100 text-blue-700 hover:bg-blue-200',
    },
    complete: {
      label: t('appointments.actions.complete'),
      icon: <Check size={16} />,
      className: 'bg-green-100 text-green-700 hover:bg-green-200',
    },
    cancel: {
      label: t('appointments.actions.cancel'),
      icon: <X size={16} />,
      className: 'bg-red-100 text-red-700 hover:bg-red-200',
    },
    noshow: {
      label: t('appointments.actions.noshow'),
      icon: <X size={16} />,
      className: 'bg-gray-100 text-gray-600 hover:bg-gray-200',
    },
    notDocumented: {
      label: 'לא לתעד',
      icon: <X size={16} />,
      className: 'bg-red-300 text-gray-800 hover:bg-red-500',
    },
  }

  const item = config[type]

  return (
    <button
      onClick={onClick}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${item.className}`}
    >
      {loading ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : item.icon}
      {item.label}
    </button>
  )
}
