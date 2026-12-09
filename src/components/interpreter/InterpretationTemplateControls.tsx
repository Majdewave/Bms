import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  getInterpretationReportTemplates,
  type InterpretationContentFormat,
  type InterpretationReportTemplate,
} from '@/api/interpreterPortal'
import {
  hasMeaningfulInterpretationContent,
  plainTextToInterpretationHtml,
} from './interpretationHtml'

type Props = {
  modality: string
  reportContent: string
  reportContentFormat?: InterpretationContentFormat
  selectedTemplateId?: string
  onSelectedTemplateChange?: (templateId: string) => void
  onApply: (content: string, contentFormat: InterpretationContentFormat) => void
  disabled?: boolean
}

function normalizeTemplateModality(modality: string | null | undefined) {
  const normalized = modality?.trim().toUpperCase() ?? ''
  return ['DX', 'DR', 'CR'].includes(normalized) ? 'DX' : normalized
}

export default function InterpretationTemplateControls({
  modality,
  reportContent,
  reportContentFormat = 'PlainText',
  selectedTemplateId,
  onSelectedTemplateChange,
  onApply,
  disabled = false,
}: Props) {
  const { t, i18n } = useTranslation()
  const [allTemplates, setAllTemplates] = useState<InterpretationReportTemplate[]>([])
  const [internalSelectedId, setInternalSelectedId] = useState('')
  const selectedId = selectedTemplateId ?? internalSelectedId
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pendingTemplateId, setPendingTemplateId] = useState<string | null>(null)

  const applicableTemplates = useMemo(() => {
    const currentModality = normalizeTemplateModality(modality)
    return allTemplates.filter((template) =>
      !template.modality || normalizeTemplateModality(template.modality) === currentModality
    )
  }, [allTemplates, modality])

  useEffect(() => {
    let active = true
    setLoading(true)
    getInterpretationReportTemplates()
      .then((result) => {
        if (active) setAllTemplates(result)
      })
      .catch((loadError) => {
        console.error('Failed to load interpretation templates', loadError)
        if (active) setError(t('interpreter.templatesLoadError'))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [t])

  const selectTemplate = (templateId: string) => {
    if (onSelectedTemplateChange) onSelectedTemplateChange(templateId)
    else setInternalSelectedId(templateId)
  }

  const applyTemplate = (templateId: string) => {
    const nextTemplate = applicableTemplates.find((template) => template.id === templateId)
    if (!nextTemplate) return
    const templateFormat = nextTemplate.contentFormat ?? 'PlainText'
    selectTemplate(templateId)
    if (templateFormat === 'Html') {
      onApply(nextTemplate.content, 'Html')
    } else if (reportContentFormat === 'Html') {
      onApply(plainTextToInterpretationHtml(nextTemplate.content, i18n.dir() === 'rtl' ? 'rtl' : 'ltr'), 'Html')
    } else {
      onApply(nextTemplate.content, 'PlainText')
    }
  }

  const handleTemplateChange = (nextSelectedId: string) => {
    const nextTemplate = applicableTemplates.find((template) => template.id === nextSelectedId)
    if (!nextTemplate) {
      selectTemplate(nextSelectedId)
      return
    }

    if (hasMeaningfulInterpretationContent(reportContent, reportContentFormat)) {
      setPendingTemplateId(nextSelectedId)
      return
    }

    applyTemplate(nextSelectedId)
  }

  const pendingTemplate = applicableTemplates.find((template) => template.id === pendingTemplateId)
  const pendingTemplateFormat = pendingTemplate?.contentFormat ?? 'PlainText'
  const confirmationMessage = pendingTemplateFormat === 'Html' && reportContentFormat === 'PlainText'
    ? t('interpreter.confirmReplaceWithRichTemplate')
    : t('interpreter.confirmReplaceReport')

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2 sm:gap-3" dir={i18n.dir()}>
        <label htmlFor="interpretation-template-select" className="shrink-0 text-sm font-semibold text-slate-700">
          {t('interpreter.selectTemplateLabel')}
        </label>
        <select
          id="interpretation-template-select"
          aria-label={t('interpreter.selectTemplateLabel')}
          value={selectedId}
          onChange={(event) => handleTemplateChange(event.target.value)}
          disabled={disabled || loading || applicableTemplates.length === 0}
          className="min-h-10 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50"
        >
          <option value="">
            {loading ? t('interpreter.templatesLoading') : t('interpreter.chooseTemplate')}
          </option>
          {applicableTemplates.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name}{template.modality ? ` · ${template.modality}` : ` · ${t('interpreter.generalTemplate')}`}{template.contentFormat === 'Html' ? ` · ${t('interpreter.richTextFormat')}` : ''}
            </option>
          ))}
        </select>
        {error && <p role="alert" className="w-full text-sm text-red-600">{error}</p>}
      </div>
      {pendingTemplate && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="template-replacement-title"
            dir={i18n.dir()}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl"
          >
            <h2 id="template-replacement-title" className="text-base font-bold">
              {t('interpreter.selectTemplateLabel')}
            </h2>
            <p className="mt-2 text-sm text-slate-700">{confirmationMessage}</p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingTemplateId(null)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const templateId = pendingTemplateId
                  setPendingTemplateId(null)
                  if (templateId) applyTemplate(templateId)
                }}
                className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800"
              >
                {t('interpreter.applyTemplate')}
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  )
}
