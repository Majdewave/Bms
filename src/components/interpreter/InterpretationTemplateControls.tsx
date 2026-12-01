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
  onApply: (content: string, contentFormat: InterpretationContentFormat) => void
}

function normalizeTemplateModality(modality: string | null | undefined) {
  const normalized = modality?.trim().toUpperCase() ?? ''
  return ['DX', 'DR', 'CR'].includes(normalized) ? 'DX' : normalized
}

export default function InterpretationTemplateControls({
  modality,
  reportContent,
  reportContentFormat = 'PlainText',
  onApply,
}: Props) {
  const { t, i18n } = useTranslation()
  const [allTemplates, setAllTemplates] = useState<InterpretationReportTemplate[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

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

  const handleTemplateChange = (nextSelectedId: string) => {
    const nextTemplate = applicableTemplates.find((template) => template.id === nextSelectedId)
    if (!nextTemplate) {
      setSelectedId(nextSelectedId)
      return
    }

    const templateFormat = nextTemplate.contentFormat ?? 'PlainText'
    if (
      hasMeaningfulInterpretationContent(reportContent, reportContentFormat) &&
      !window.confirm(
        templateFormat === 'Html' && reportContentFormat === 'PlainText'
          ? t('interpreter.confirmReplaceWithRichTemplate')
          : t('interpreter.confirmReplaceReport')
      )
    ) {
      setSelectedId(selectedId)
      return
    }

    setSelectedId(nextSelectedId)
    if (templateFormat === 'Html') {
      onApply(nextTemplate.content, 'Html')
    } else if (reportContentFormat === 'Html') {
      onApply(plainTextToInterpretationHtml(nextTemplate.content, i18n.dir() === 'rtl' ? 'rtl' : 'ltr'), 'Html')
    } else {
      onApply(nextTemplate.content, 'PlainText')
    }
  }

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 sm:gap-3" dir={i18n.dir()}>
      <label htmlFor="interpretation-template-select" className="shrink-0 text-sm font-semibold text-slate-700">
        {t('interpreter.selectTemplateLabel')}
      </label>
      <select
        id="interpretation-template-select"
        aria-label={t('interpreter.selectTemplateLabel')}
        value={selectedId}
        onChange={(event) => handleTemplateChange(event.target.value)}
        disabled={loading || applicableTemplates.length === 0}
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
  )
}
