import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { CalendarDays, CheckCircle, ChevronLeft, ChevronRight, Clock, Eye, FilterX, Layers, Search, Send } from 'lucide-react'

import {
  getInterpretationOverview,
  getInterpretationOverviewInterpreters,
} from '@/api/interpretationOverview'
import type {
  InterpretationOverviewItem,
  InterpretationOverviewPeriod,
  InterpretationOverviewQuery,
  InterpretationOverviewResponse,
  InterpretationOverviewStatus,
} from '@/api/interpretationOverview'
import { getClinicInterpretationPdf } from '@/api/imagingInterpretations'
import type { ImagingInterpreterOption } from '@/api/imagingInterpretations'
import PdfViewerModal from '@/components/PdfViewerModal'

type StatusFilter = InterpretationOverviewStatus | 'all'

interface FilterState {
  period: InterpretationOverviewPeriod
  fromDate: string
  toDate: string
  clientName: string
  clientIdNumber: string
  accessionNumber: string
  status: StatusFilter
  interpreterId: string
  pageSize: number
}

const initialFilters: FilterState = {
  period: 'today',
  fromDate: '',
  toDate: '',
  clientName: '',
  clientIdNumber: '',
  accessionNumber: '',
  status: 'all',
  interpreterId: '',
  pageSize: 25,
}

const statusTranslationKeys: Record<InterpretationOverviewStatus, string> = {
  NotSent: 'notSent',
  Pending: 'pending',
  Completed: 'completed',
}

const localeByLanguage: Record<string, string> = {
  en: 'en-US',
  he: 'he-IL',
  ar: 'ar-EG',
}

function formatDateTime(value: string | null | undefined, locale: string) {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Jerusalem',
  }).format(date)
}

function toQuery(filters: FilterState, page: number): InterpretationOverviewQuery {
  const query: InterpretationOverviewQuery = {
    period: filters.period,
    page,
    pageSize: filters.pageSize,
  }
  if (filters.period === 'custom') {
    query.fromDate = filters.fromDate
    query.toDate = filters.toDate
  }
  if (filters.clientName.trim()) query.clientName = filters.clientName.trim()
  if (filters.clientIdNumber.trim()) query.clientIdNumber = filters.clientIdNumber.trim()
  if (filters.accessionNumber.trim()) query.accessionNumber = filters.accessionNumber.trim()
  if (filters.status !== 'all') query.status = filters.status
  if (filters.interpreterId) query.interpreterId = filters.interpreterId
  return query
}

export default function InterpretationOverviewPage() {
  const { t, i18n } = useTranslation()
  const [formFilters, setFormFilters] = useState(initialFilters)
  const [appliedFilters, setAppliedFilters] = useState(initialFilters)
  const [page, setPage] = useState(1)
  const [data, setData] = useState<InterpretationOverviewResponse | null>(null)
  const [interpreters, setInterpreters] = useState<ImagingInterpreterOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [interpreterError, setInterpreterError] = useState(false)
  const [filterError, setFilterError] = useState(false)
  const requestIdRef = useRef(0)
  const interpreterRequestIdRef = useRef(0)
  const pdfRequestIdRef = useRef(0)
  const [pdfOpen, setPdfOpen] = useState(false)
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null)
  const [pdfLoading, setPdfLoading] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)

  const locale = localeByLanguage[i18n.language.split('-')[0]] ?? 'en-US'
  const direction = i18n.dir(i18n.language)
  const pageCount = Math.max(1, Math.ceil((data?.pagination.totalCount ?? 0) / appliedFilters.pageSize))

  useEffect(() => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setError(null)

    getInterpretationOverview(toQuery(appliedFilters, page))
      .then((response) => {
        if (requestId === requestIdRef.current) setData(response)
      })
      .catch(() => {
        if (requestId === requestIdRef.current) {
          setData(null)
          setError(t('interpretationOverview.loadError'))
        }
      })
      .finally(() => {
        if (requestId === requestIdRef.current) setLoading(false)
      })

    return () => {
      if (requestId === requestIdRef.current) requestIdRef.current += 1
    }
  }, [appliedFilters, page, t])

  useEffect(() => {
    const requestId = ++interpreterRequestIdRef.current
    getInterpretationOverviewInterpreters()
      .then((options) => {
        if (requestId === interpreterRequestIdRef.current) {
          setInterpreters(options)
          setInterpreterError(false)
        }
      })
      .catch(() => {
        if (requestId === interpreterRequestIdRef.current) setInterpreterError(true)
      })

    return () => {
      if (requestId === interpreterRequestIdRef.current) interpreterRequestIdRef.current += 1
    }
  }, [])

  const statusLabel = useCallback((status: InterpretationOverviewStatus) => (
    t(`interpretationOverview.status.${statusTranslationKeys[status]}`)
  ), [t])

  const applyFilters = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (
      formFilters.period === 'custom' &&
      (!formFilters.fromDate || !formFilters.toDate || formFilters.fromDate > formFilters.toDate)
    ) {
      setFilterError(true)
      return
    }

    setFilterError(false)
    setPage(1)
    setAppliedFilters({ ...formFilters })
  }

  const selectStatus = (status: StatusFilter) => {
    setFormFilters((previous) => ({ ...previous, status }))
    setAppliedFilters((previous) => ({ ...previous, status }))
    setPage(1)
  }

  const updateFormFilter = <K extends keyof FilterState>(key: K, value: FilterState[K]) => {
    setFormFilters((previous) => ({ ...previous, [key]: value }))
  }

  const openPdf = async (item: InterpretationOverviewItem) => {
    if (!item.interpretationRequestId) return
    const requestId = ++pdfRequestIdRef.current
    setPdfBlob(null)
    setPdfError(null)
    setPdfLoading(true)
    setPdfOpen(true)

    try {
      const blob = await getClinicInterpretationPdf(item.interpretationRequestId)
      if (requestId === pdfRequestIdRef.current) setPdfBlob(blob)
    } catch {
      if (requestId === pdfRequestIdRef.current) setPdfError(t('interpretationOverview.pdfError'))
    } finally {
      if (requestId === pdfRequestIdRef.current) setPdfLoading(false)
    }
  }

  const closePdf = () => {
    pdfRequestIdRef.current += 1
    setPdfOpen(false)
    setPdfBlob(null)
    setPdfError(null)
    setPdfLoading(false)
  }

  const summaryCards = useMemo(() => {
    if (!data) return []
    return [
      {
        status: 'all' as const,
        label: t('interpretationOverview.totalExams'),
        count: data.summary.totalExams,
        icon: Layers,
        tone: 'border-blue-300 bg-blue-50 text-blue-700',
        selected: 'border-blue-500 ring-2 ring-blue-200',
        hover: 'hover:bg-blue-100',
      },
      {
        status: 'NotSent' as const,
        label: statusLabel('NotSent'),
        count: data.summary.notSentCount,
        icon: Send,
        tone: 'border-red-300 bg-red-50 text-red-700',
        selected: 'border-red-500 ring-2 ring-red-200',
        hover: 'hover:bg-red-100',
      },
      {
        status: 'Pending' as const,
        label: statusLabel('Pending'),
        count: data.summary.pendingCount,
        icon: Clock,
        tone: 'border-orange-300 bg-orange-50 text-orange-700',
        selected: 'border-orange-500 ring-2 ring-orange-200',
        hover: 'hover:bg-orange-100',
      },
      {
        status: 'Completed' as const,
        label: statusLabel('Completed'),
        count: data.summary.completedCount,
        icon: CheckCircle,
        tone: 'border-green-300 bg-green-50 text-green-700',
        selected: 'border-green-500 ring-2 ring-green-200',
        hover: 'hover:bg-green-100',
      },
    ]
  }, [data, statusLabel, t])

  const renderItem = (item: InterpretationOverviewItem) => (
    <article
      key={item.imagingOrderId}
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      aria-label={`${item.clientFullName} ${item.accessionNumber}`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <Link
            to={`/admin/clients/${encodeURIComponent(item.clientId)}`}
            className="break-words text-base font-semibold text-blue-700 hover:text-blue-900 hover:underline"
          >
            {item.clientFullName}
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600">
            <span>{t('interpretationOverview.accessionNumber')}: <bdi>{item.accessionNumber}</bdi></span>
            <span>{t('interpretationOverview.modality')}: <bdi>{item.modality}</bdi></span>
            {item.clientIdNumber && (
              <span>{t('interpretationOverview.clientIdNumber')}: <bdi>{item.clientIdNumber}</bdi></span>
            )}
          </div>
        </div>
        <span className={`inline-flex w-fit shrink-0 rounded-full px-3 py-1 text-xs font-semibold ${
          item.overviewStatus === 'Completed'
            ? 'bg-emerald-100 text-emerald-800'
            : item.overviewStatus === 'Pending'
              ? 'bg-amber-100 text-amber-800'
              : 'bg-slate-100 text-slate-700'
        }`}>
          {statusLabel(item.overviewStatus)}
        </span>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 text-sm text-slate-600 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <div className="text-xs font-medium text-slate-500">{t('interpretationOverview.receivedAt')}</div>
          <div className="mt-1">{formatDateTime(item.receivedAt, locale)}</div>
        </div>
        <div>
          <div className="text-xs font-medium text-slate-500">{t('interpretationOverview.interpreter')}</div>
          <div className="mt-1">{item.interpreterName || '-'}</div>
        </div>
        <div>
          <div className="text-xs font-medium text-slate-500">{t('interpretationOverview.requestedAt')}</div>
          <div className="mt-1">{formatDateTime(item.requestedAt, locale)}</div>
        </div>
        <div>
          <div className="text-xs font-medium text-slate-500">{t('interpretationOverview.completedAt')}</div>
          <div className="mt-1">{formatDateTime(item.completedAt, locale)}</div>
        </div>
        {item.sentToClientAt && (
          <div>
            <div className="text-xs font-medium text-slate-500">{t('interpretationOverview.sentToClientAt')}</div>
            <div className="mt-1">{formatDateTime(item.sentToClientAt, locale)}</div>
          </div>
        )}
      </div>

      {item.hasReportPdf && item.interpretationRequestId && (
        <div className="mt-4 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => void openPdf(item)}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-green-300 bg-green-50 px-3 py-2 text-sm font-medium text-green-700 transition hover:bg-green-100"
          >
            <Eye className="h-4 w-4" aria-hidden="true" />
            {t('interpretationOverview.viewReport')}
          </button>
        </div>
      )}
    </article>
  )

  return (
    <main dir={direction} className="mx-auto w-full max-w-7xl space-y-5 pb-8">
      <header className="flex items-start gap-3">
        <div className="rounded-xl bg-blue-50 p-3 text-blue-700">
          <CalendarDays className="h-6 w-6" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{t('interpretationOverview.title')}</h1>
          <p className="mt-1 text-sm text-slate-600">{t('interpretationOverview.subtitle')}</p>
        </div>
      </header>

      {interpreterError && (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {t('interpretationOverview.interpreterLoadError')}
        </div>
      )}

      {data && (
        <section aria-label={t('interpretationOverview.summary')} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {summaryCards.map((card) => (
            <button
              key={card.status}
              type="button"
              aria-pressed={appliedFilters.status === card.status}
              onClick={() => selectStatus(card.status)}
              className={`min-h-24 rounded-xl border p-4 text-start shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md ${card.tone} ${card.hover} ${
                appliedFilters.status === card.status ? card.selected : ''
              }`}
            >
              <span className="flex items-start justify-between gap-2">
                <span className="text-sm font-semibold text-current">{card.label}</span>
                <card.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
              </span>
              <span className="mt-2 block text-2xl font-bold">{card.count}</span>
            </button>
          ))}
        </section>
      )}

      <form onSubmit={applyFilters} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            {t('interpretationOverview.period')}
            <select
              value={formFilters.period}
              onChange={(event) => updateFormFilter('period', event.target.value as InterpretationOverviewPeriod)}
              className="min-h-10 rounded-lg border border-slate-300 bg-white px-3"
            >
              {(['today', 'yesterday', 'last7days', 'last30days', 'all', 'custom'] as InterpretationOverviewPeriod[]).map((period) => (
                <option key={period} value={period}>{t(`interpretationOverview.periods.${period}`)}</option>
              ))}
            </select>
          </label>

          {formFilters.period === 'custom' && (
            <>
              <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
                {t('interpretationOverview.fromDate')}
                <input
                  type="date"
                  value={formFilters.fromDate}
                  onChange={(event) => updateFormFilter('fromDate', event.target.value)}
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-3"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
                {t('interpretationOverview.toDate')}
                <input
                  type="date"
                  value={formFilters.toDate}
                  onChange={(event) => updateFormFilter('toDate', event.target.value)}
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-3"
                />
              </label>
            </>
          )}

          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            {t('interpretationOverview.clientName')}
            <input
              value={formFilters.clientName}
              onChange={(event) => updateFormFilter('clientName', event.target.value)}
              className="min-h-10 rounded-lg border border-slate-300 px-3"
              type="search"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            {t('interpretationOverview.clientIdNumber')}
            <input
              value={formFilters.clientIdNumber}
              onChange={(event) => updateFormFilter('clientIdNumber', event.target.value)}
              className="min-h-10 rounded-lg border border-slate-300 px-3"
              type="search"
              dir="auto"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            {t('interpretationOverview.accessionNumber')}
            <input
              value={formFilters.accessionNumber}
              onChange={(event) => updateFormFilter('accessionNumber', event.target.value)}
              className="min-h-10 rounded-lg border border-slate-300 px-3"
              type="search"
              dir="auto"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            {t('interpretationOverview.status.label')}
            <select
              value={formFilters.status}
              onChange={(event) => updateFormFilter('status', event.target.value as StatusFilter)}
              className="min-h-10 rounded-lg border border-slate-300 bg-white px-3"
            >
              <option value="all">{t('interpretationOverview.status.all')}</option>
              {(['NotSent', 'Pending', 'Completed'] as InterpretationOverviewStatus[]).map((status) => (
                <option key={status} value={status}>{statusLabel(status)}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            {t('interpretationOverview.interpreter')}
            <select
              value={formFilters.interpreterId}
              onChange={(event) => updateFormFilter('interpreterId', event.target.value)}
              className="min-h-10 rounded-lg border border-slate-300 bg-white px-3"
            >
              <option value="">{t('interpretationOverview.allInterpreters')}</option>
              {interpreters.map((interpreter) => (
                <option key={interpreter.userId} value={interpreter.userId}>{interpreter.fullName}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            {t('interpretationOverview.pageSize')}
            <select
              value={formFilters.pageSize}
              onChange={(event) => {
                const pageSize = Number(event.target.value)
                updateFormFilter('pageSize', pageSize)
                setAppliedFilters((previous) => ({ ...previous, pageSize }))
                setPage(1)
              }}
              className="min-h-10 rounded-lg border border-slate-300 bg-white px-3"
            >
              {[10, 25, 50, 100].map((pageSize) => (
                <option key={pageSize} value={pageSize}>{pageSize}</option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap items-end gap-3">
            <button
              type="submit"
              className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              {t('interpretationOverview.applyFilters')}
            </button>
            <button
              type="button"
              onClick={() => {
                setFormFilters(initialFilters)
                setAppliedFilters(initialFilters)
                setPage(1)
                setFilterError(false)
              }}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-pink-200 bg-pink-50 px-4 py-2 text-sm font-medium text-pink-700 transition hover:bg-pink-100"
            >
              <FilterX className="h-4 w-4" aria-hidden="true" />
              {t('interpretationOverview.clearFilters')}
            </button>
          </div>
        </div>

        {filterError && (
          <p role="alert" className="mt-3 text-sm text-red-700">{t('interpretationOverview.invalidDateRange')}</p>
        )}
      </form>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => setAppliedFilters((previous) => ({ ...previous }))}
            className="mt-2 font-semibold underline"
          >
            {t('interpretationOverview.retry')}
          </button>
        </div>
      )}

      <section aria-label={t('interpretationOverview.results')} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-900">{t('interpretationOverview.results')}</h2>
          {data && (
            <span className="text-sm text-slate-600">
              {t('interpretationOverview.resultCount', { count: data.pagination.totalCount })}
            </span>
          )}
        </div>

        {loading ? (
          <div role="status" className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
            {t('interpretationOverview.loading')}
          </div>
        ) : data?.items.length ? (
          <div className="space-y-3">{data.items.map(renderItem)}</div>
        ) : !error ? (
          <div role="status" className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600">
            {t('interpretationOverview.empty')}
          </div>
        ) : null}
      </section>

      {data && data.pagination.totalCount > 0 && (
        <nav aria-label={t('interpretationOverview.pagination')} className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            disabled={page <= 1 || loading}
            className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-300 px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
          >
            {direction === 'rtl' ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
            {t('interpretationOverview.previous')}
          </button>
          <span className="text-sm text-slate-600">
            {t('interpretationOverview.pageOf', { page: data.pagination.page, pageCount })}
          </span>
          <button
            type="button"
            onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
            disabled={page >= pageCount || loading}
            className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-300 px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
          >
            {direction === 'rtl' ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            {t('interpretationOverview.next')}
          </button>
        </nav>
      )}

      <PdfViewerModal
        isOpen={pdfOpen}
        blob={pdfBlob}
        loading={pdfLoading}
        error={pdfError}
        title={t('interpretationOverview.pdfTitle')}
        direction={direction}
        closeLabel={t('interpretationOverview.close')}
        unavailableLabel={t('interpretationOverview.pdfUnavailable')}
        onClose={closePdf}
      />
    </main>
  )
}
