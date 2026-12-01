import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { FileText, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react'
import {
  createInterpretationReportTemplate,
  deactivateInterpretationReportTemplate,
  getInterpretationReportTemplates,
  updateInterpretationReportTemplate,
  type InterpretationContentFormat,
  type InterpretationReportTemplate,
} from '@/api/interpreterPortal'
import RichInterpretationEditor from './RichInterpretationEditor'
import { plainTextToInterpretationHtml } from './interpretationHtml'

type Props = {
  onOpen?: () => void
}

type TemplateForm = {
  name: string
  modality: string
  content: string
  contentFormat: InterpretationContentFormat
}

type FormMode = 'create' | 'edit' | null

const emptyForm: TemplateForm = { name: '', modality: '', content: '', contentFormat: 'Html' }

function hasTemplateContent(content: string, contentFormat: InterpretationContentFormat) {
  return contentFormat === 'Html'
    ? /<(?:table|ul|ol)\b/i.test(content) || content.replace(/<[^>]*>/g, '').trim().length > 0
    : content.trim().length > 0
}

export default function InterpretationTemplateManager({ onOpen }: Props) {
  const { t, i18n } = useTranslation()
  const [isOpen, setIsOpen] = useState(false)
  const [templates, setTemplates] = useState<InterpretationReportTemplate[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [formMode, setFormMode] = useState<FormMode>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<TemplateForm>(emptyForm)
  const listRequest = useRef(0)
  const hasContent = hasTemplateContent(form.content, form.contentFormat)

  const openManager = async () => {
    setIsOpen(true)
    onOpen?.()
    setError('')
    setLoading(true)
    const requestId = ++listRequest.current

    try {
      const result = await getInterpretationReportTemplates()
      if (requestId === listRequest.current) setTemplates(result)
    } catch (loadError) {
      console.error('Failed to load interpretation templates for management', loadError)
      if (requestId === listRequest.current) setError(t('interpreter.templatesLoadError'))
    } finally {
      if (requestId === listRequest.current) setLoading(false)
    }
  }

  const resetForm = () => {
    setFormMode(null)
    setEditingId(null)
    setForm(emptyForm)
    setError('')
  }

  const startCreate = () => {
    setEditingId(null)
    setForm(emptyForm)
    setFormMode('create')
    setError('')
  }

  const startEdit = (template: InterpretationReportTemplate) => {
    setEditingId(template.id)
    setForm({
      name: template.name,
      modality: template.modality ?? '',
      content: template.content,
      contentFormat: template.contentFormat ?? 'PlainText',
    })
    setFormMode('edit')
    setError('')
  }

  const handleSave = async () => {
    const hasContent = hasTemplateContent(form.content, form.contentFormat)
    if (!form.name.trim() || !hasContent || form.content.length > 100000 || saving) return

    setSaving(true)
    setError('')
    const request = {
      name: form.name.trim(),
      modality: form.modality.trim() || null,
      content: form.content,
      contentFormat: form.contentFormat,
    }

    try {
      const saved = formMode === 'edit' && editingId
        ? await updateInterpretationReportTemplate(editingId, request)
        : await createInterpretationReportTemplate(request)
      setTemplates((current) => [
        ...current.filter((template) => template.id !== saved.id),
        saved,
      ].sort((a, b) => a.name.localeCompare(b.name)))
      resetForm()
    } catch (saveError) {
      console.error('Failed to save interpretation template', saveError)
      setError(t('interpreter.templateSaveError'))
    } finally {
      setSaving(false)
    }
  }

  const handleDeactivate = async (template: InterpretationReportTemplate) => {
    if (!window.confirm(t('interpreter.confirmDeactivateTemplate'))) return

    try {
      await deactivateInterpretationReportTemplate(template.id)
      setTemplates((current) => current.filter((item) => item.id !== template.id))
      if (editingId === template.id) resetForm()
    } catch (deactivateError) {
      console.error('Failed to deactivate interpretation template', deactivateError)
      setError(t('interpreter.templateSaveError'))
    }
  }

  const closeManager = () => {
    if (saving) return
    setIsOpen(false)
    resetForm()
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void openManager()}
        className="inline-flex min-h-9 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-white hover:text-blue-700"
      >
        <FileText className="h-4 w-4 text-blue-600" />
        {t('interpreter.manageTemplates')}
      </button>

      {isOpen && createPortal((
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-3 sm:p-5"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeManager()
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="interpretation-templates-title"
            dir={i18n.dir()}
            className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
          >
            <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-100 px-5 py-4">
              <div>
                <h2 id="interpretation-templates-title" className="text-lg font-bold text-slate-900">
                  {t('interpreter.manageTemplates')}
                </h2>
                <p className="mt-1 text-sm text-slate-500">{t('interpreter.manageTemplatesSubtitle')}</p>
              </div>
              <button
                type="button"
                aria-label={t('common.cancel')}
                onClick={closeManager}
                disabled={saving}
                className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 disabled:opacity-50"
              >
                <X className="h-5 w-5" />
              </button>
            </header>

            <div className="min-h-0 space-y-4 overflow-y-auto p-4 sm:p-5">
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('interpreter.templatesLoading')}
                </div>
              ) : formMode ? (
                <form
                  className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void handleSave()
                  }}
                >
                  <h3 className="text-sm font-semibold text-slate-900">
                    {formMode === 'create' ? t('interpreter.newTemplate') : t('interpreter.editTemplate')}
                  </h3>
                  <label className="block text-sm font-medium text-slate-700">
                    {t('interpreter.templateName')}
                    <input
                      value={form.name}
                      onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                      maxLength={120}
                      required
                      className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                    />
                  </label>
                  <label className="block text-sm font-medium text-slate-700">
                    {t('interpreter.templateModality')}
                    <select
                      value={form.modality}
                      onChange={(event) => setForm((current) => ({ ...current, modality: event.target.value }))}
                      className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                    >
                      <option value="">{t('interpreter.generalTemplate')}</option>
                      <option value="DX">{t('services.imagingOptions.dx')}</option>
                      <option value="US">{t('services.imagingOptions.us')}</option>
                      <option value="CR">{t('services.imagingOptions.cr')}</option>
                      {form.modality && !['DX', 'US', 'CR'].includes(form.modality.toUpperCase()) && (
                        <option value={form.modality}>{form.modality}</option>
                      )}
                    </select>
                  </label>
                  <div className="space-y-1">
                    <label className="block text-sm font-medium text-slate-700">
                      {t('interpreter.templateContent')}
                    </label>
                    {form.contentFormat === 'Html' ? (
                      <RichInterpretationEditor
                        value={form.content}
                        onChange={(content) => setForm((current) => ({ ...current, content }))}
                        disabled={saving}
                      />
                    ) : (
                      <>
                        <textarea
                          aria-label={t('interpreter.templateContent')}
                          value={form.content}
                          onChange={(event) => setForm((current) => ({ ...current, content: event.target.value }))}
                          rows={6}
                          maxLength={100000}
                          required
                          className="mt-1 max-h-[35vh] min-h-32 w-full resize-y overflow-y-auto rounded-lg border border-slate-200 bg-white p-3 text-sm leading-6 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        />
                        {formMode === 'edit' && (
                          <button
                            type="button"
                            onClick={() => setForm((current) => ({
                              ...current,
                              content: plainTextToInterpretationHtml(
                                current.content,
                                i18n.dir() === 'rtl' ? 'rtl' : 'ltr',
                              ),
                              contentFormat: 'Html',
                            }))}
                            className="text-sm font-semibold text-blue-700 underline-offset-2 hover:underline"
                          >
                            {t('interpreter.convertTemplateToRichText')}
                          </button>
                        )}
                      </>
                    )}
                    {form.content.length > 100000 && (
                      <p role="alert" className="text-sm text-red-600">{t('interpreter.templateContentTooLong')}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      onClick={resetForm}
                      disabled={saving}
                      className="min-h-10 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                    >
                      {t('interpreter.cancelTemplateEdit')}
                    </button>
                    <button
                      type="submit"
                      disabled={saving || !form.name.trim() || !hasContent || form.content.length > 100000}
                      className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                      {saving
                        ? t('interpreter.templatesSaving')
                        : formMode === 'create'
                          ? t('interpreter.saveTemplate')
                          : t('interpreter.saveTemplateChanges')}
                    </button>
                  </div>
                </form>
              ) : templates.length === 0 ? (
                <div className="flex flex-col items-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-8 text-center">
                  <FileText className="h-8 w-8 text-blue-500" />
                  <h3 className="mt-3 text-sm font-semibold text-slate-800">{t('interpreter.noTemplatesTitle')}</h3>
                  <p className="mt-1 max-w-sm text-sm text-slate-500">{t('interpreter.noTemplatesDescription')}</p>
                  <button
                    type="button"
                    onClick={startCreate}
                    className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700"
                  >
                    <Plus className="h-4 w-4" />
                    {t('interpreter.newTemplate')}
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-sm font-semibold text-slate-800">{t('interpreter.reportTemplates')}</h3>
                    <button
                      type="button"
                      onClick={startCreate}
                      className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100"
                    >
                      <Plus className="h-4 w-4" />
                      {t('interpreter.newTemplate')}
                    </button>
                  </div>
                  <ul className="max-h-[45vh] space-y-2 overflow-y-auto pe-1">
                    {templates.map((template) => (
                      <li key={template.id} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-3">
                        <FileText className="h-4 w-4 shrink-0 text-blue-500" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-slate-800">{template.name}</p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                            <span>{template.modality || t('interpreter.generalTemplate')}</span>
                            <span aria-hidden="true">·</span>
                            <span>{template.contentFormat === 'Html'
                              ? t('interpreter.richTextFormat')
                              : t('interpreter.plainTextFormat')}</span>
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={`${t('interpreter.editTemplate')}: ${template.name}`}
                          onClick={() => startEdit(template)}
                          className="rounded-lg p-2 text-blue-700 transition hover:bg-blue-50"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          aria-label={`${t('interpreter.deactivateTemplate')}: ${template.name}`}
                          onClick={() => void handleDeactivate(template)}
                          className="rounded-lg p-2 text-slate-500 transition hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            </div>
          </section>
        </div>
      ), document.body)}
    </>
  )
}
