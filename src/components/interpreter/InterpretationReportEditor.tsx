import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import InterpretationTemplateControls from './InterpretationTemplateControls'
import RichInterpretationEditor from './RichInterpretationEditor'
import {
  selectStructuredReportTemplate,
  type InterpretationReportDraft,
  type StructuredReportDefaults,
} from './interpretationReportDraft'
import {
  structuredInterpretationTemplates,
  tableCellValueId,
  type StructuredFieldKind,
  type StructuredReportSection,
  type StructuredReportTableRow,
} from './structuredInterpretationTemplates'

type Props = {
  modality: string
  value: InterpretationReportDraft
  onChange: (draft: InterpretationReportDraft) => void
  defaults?: StructuredReportDefaults
  disabled?: boolean
}

function inputType(kind: StructuredFieldKind) {
  return kind === 'date' || kind === 'number' ? kind : 'text'
}

function StructuredField({
  id,
  label,
  kind,
  unitLabel,
  value,
  disabled,
  onChange,
}: {
  id: string
  label: string
  kind: StructuredFieldKind
  unitLabel?: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const inputClass = 'mt-1 min-h-10 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100'
  return (
    <label htmlFor={`structured-report-${id}`} className="block min-w-0 text-sm font-medium text-slate-700">
      <span>{label}{unitLabel && <span className="ms-1 font-normal text-slate-500">({unitLabel})</span>}</span>
      {kind === 'textarea' ? (
        <textarea
          id={`structured-report-${id}`}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          rows={3}
          className={`${inputClass} resize-y`}
        />
      ) : (
        <input
          id={`structured-report-${id}`}
          type={inputType(kind)}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          step={kind === 'number' ? 'any' : undefined}
          className={inputClass}
        />
      )}
    </label>
  )
}

function StructuredSection({
  section,
  values,
  disabled,
  onValueChange,
  onAddRow,
  onRowLabelChange,
}: {
  section: StructuredReportSection
  values: Record<string, string>
  disabled: boolean
  onValueChange: (valueId: string, value: string) => void
  onAddRow: () => void
  onRowLabelChange: (rowId: string, label: string) => void
}) {
  const { t } = useTranslation()
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-3 sm:p-4">
      <h3 className="mb-3 text-sm font-bold text-slate-900">{section.title}</h3>
      {section.fields && (
        <div className="grid gap-3 sm:grid-cols-2">
          {section.fields.map((field) => (
            <StructuredField
              key={field.id}
              {...field}
              value={values[field.id] ?? ''}
              disabled={disabled}
              onChange={(value) => onValueChange(field.id, value)}
            />
          ))}
        </div>
      )}
      {section.table && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[400px] border-collapse text-sm" dir="rtl">
            <thead>
              <tr className="bg-slate-100 text-slate-800">
                <th scope="col" className="border border-slate-300 px-3 py-2 text-start">{section.table.rowLabel}</th>
                {section.table.columns.map((column) => (
                  <th key={column.id} scope="col" className="border border-slate-300 px-3 py-2 text-start">{column.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {section.table.rows.map((row) => (
                <StructuredTableRow
                  key={row.id}
                  section={section}
                  row={row}
                  values={values}
                  disabled={disabled}
                  onValueChange={onValueChange}
                  onRowLabelChange={onRowLabelChange}
                />
              ))}
              {section.table.rows.length === 0 && (
                <tr>
                  <td colSpan={section.table.columns.length + 1} className="border border-slate-300 px-3 py-4 text-center text-sm text-slate-500">
                    {t('interpreter.structuredNoTableRows')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {section.table.allowAddingRows && (
            <button type="button" onClick={onAddRow} disabled={disabled} className="mt-2 rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {t('interpreter.structuredAddRow')}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function StructuredTableRow({
  section,
  row,
  values,
  disabled,
  onValueChange,
  onRowLabelChange,
}: {
  section: StructuredReportSection
  row: StructuredReportTableRow
  values: Record<string, string>
  disabled: boolean
  onValueChange: (valueId: string, value: string) => void
  onRowLabelChange: (rowId: string, label: string) => void
}) {
  const table = section.table!
  const inputClass = 'min-h-9 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900 outline-none focus:border-blue-500 disabled:bg-slate-100'
  return (
    <tr>
      <th scope="row" className="border border-slate-300 px-2 py-2 text-start font-medium text-slate-800">
        {row.editableLabel ? (
          <input
            aria-label={table.rowLabel}
            value={row.label}
            disabled={disabled}
            onChange={(event) => onRowLabelChange(row.id, event.target.value)}
            className={inputClass}
          />
        ) : (
          <span>{row.label}{row.unitLabel && <span className="ms-1 font-normal text-slate-500">({row.unitLabel})</span>}</span>
        )}
      </th>
      {table.columns.map((column) => {
        const valueId = tableCellValueId(section.id, table.id, row.id, column.id)
        const cellKind = row.kind ?? column.kind
        return (
          <td key={column.id} className="border border-slate-300 p-2">
            <input
              aria-label={`${row.label || table.rowLabel} · ${column.label}`}
              type={inputType(cellKind)}
              step={cellKind === 'number' ? 'any' : undefined}
              value={values[valueId] ?? ''}
              disabled={disabled}
              onChange={(event) => onValueChange(valueId, event.target.value)}
              className={inputClass}
            />
          </td>
        )
      })}
    </tr>
  )
}

export default function InterpretationReportEditor({
  modality,
  value,
  onChange,
  defaults,
  disabled = false,
}: Props) {
  const { t } = useTranslation()
  const activeTemplate = value.structuredTemplates[value.activeTemplateId]
  const templateOptions = useMemo(() => structuredInterpretationTemplates, [])
  const latestTemplate = templateOptions.find((template) => template.id === value.activeTemplateId)

  useEffect(() => {
    if (value.mode === 'structured'
      && activeTemplate
      && latestTemplate
      && activeTemplate.template.version < latestTemplate.version) {
      onChange(selectStructuredReportTemplate(value, latestTemplate.id, defaults))
    }
  }, [activeTemplate, defaults, latestTemplate, onChange, value])

  const updateFree = (patch: Partial<InterpretationReportDraft['free']>) => {
    onChange({ ...value, free: { ...value.free, ...patch } })
  }
  const updateStructuredValue = (valueId: string, nextValue: string) => {
    const currentTemplate = value.structuredTemplates[value.activeTemplateId]
    if (!currentTemplate) return
    onChange({
      ...value,
      structuredTemplates: {
        ...value.structuredTemplates,
        [value.activeTemplateId]: {
          ...currentTemplate,
          values: { ...currentTemplate.values, [valueId]: nextValue },
        },
      },
    })
  }
  const addTableRow = (section: StructuredReportSection) => {
    const currentTemplate = value.structuredTemplates[value.activeTemplateId]
    const table = section.table
    if (!currentTemplate || !table?.allowAddingRows) return
    const existingRows = new Set(table.rows.map((row) => row.id))
    let rowNumber = table.rows.length + 1
    while (existingRows.has(`user-row-${rowNumber}`)) rowNumber += 1
    const row = { id: `user-row-${rowNumber}`, label: '', editableLabel: true }
    const template = {
      ...currentTemplate.template,
      sections: currentTemplate.template.sections.map((item) =>
        item.id === section.id && item.table
          ? { ...item, table: { ...item.table, rows: [...item.table.rows, row] } }
          : item,
      ),
    }
    const values = { ...currentTemplate.values }
    table.columns.forEach((column) => {
      values[tableCellValueId(section.id, table.id, row.id, column.id)] = ''
    })
    onChange({
      ...value,
      structuredTemplates: {
        ...value.structuredTemplates,
        [value.activeTemplateId]: { ...currentTemplate, template, values },
      },
    })
  }
  const changeTableRowLabel = (section: StructuredReportSection, rowId: string, label: string) => {
    const currentTemplate = value.structuredTemplates[value.activeTemplateId]
    if (!currentTemplate?.template) return
    const template = {
      ...currentTemplate.template,
      sections: currentTemplate.template.sections.map((item) =>
        item.id === section.id && item.table
          ? {
              ...item,
              table: {
                ...item.table,
                rows: item.table.rows.map((row) => row.id === rowId ? { ...row, label } : row),
              },
            }
          : item,
      ),
    }
    onChange({
      ...value,
      structuredTemplates: {
        ...value.structuredTemplates,
        [value.activeTemplateId]: { ...currentTemplate, template },
      },
    })
  }

  return (
    <div dir="rtl" className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('interpreter.reportModeLabel')}>
        <button
          type="button"
          aria-pressed={value.mode === 'free'}
          onClick={() => onChange({ ...value, mode: 'free' })}
          disabled={disabled}
          className={`rounded-md border px-3 py-2 text-sm font-semibold ${value.mode === 'free' ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-300 bg-white text-slate-700'}`}
        >
          {t('interpreter.reportModeFree')}
        </button>
        <button
          type="button"
          aria-pressed={value.mode === 'structured'}
          onClick={() => onChange({ ...value, mode: 'structured' })}
          disabled={disabled}
          className={`rounded-md border px-3 py-2 text-sm font-semibold ${value.mode === 'structured' ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-300 bg-white text-slate-700'}`}
        >
          {t('interpreter.reportModeStructured')}
        </button>
      </div>

      {value.mode === 'free' ? (
        <>
          <InterpretationTemplateControls
            modality={modality}
            reportContent={value.free.content}
            reportContentFormat={value.free.contentFormat}
            selectedTemplateId={value.free.templateId}
            onSelectedTemplateChange={(templateId) => updateFree({ templateId })}
            onApply={(content, contentFormat) => {
              if (contentFormat !== 'Structured') updateFree({ content, contentFormat })
            }}
            disabled={disabled}
          />
          <RichInterpretationEditor
            value={value.free.content}
            onChange={(content) => updateFree({ content, contentFormat: 'Html' })}
            disabled={disabled}
          />
        </>
      ) : (
        <div className="space-y-3">
          <label className="block text-sm font-semibold text-slate-700">
            {t('interpreter.structuredTemplateLabel')}
            <select
              aria-label={t('interpreter.structuredTemplateLabel')}
              value={value.activeTemplateId}
              disabled={disabled}
              onChange={(event) => onChange(selectStructuredReportTemplate(value, event.target.value, defaults))}
              className="mt-1 min-h-10 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              <option value="">{t('interpreter.chooseTemplate')}</option>
              {templateOptions.map((template) => (
                <option key={template.id} value={template.id}>{template.name}</option>
              ))}
            </select>
          </label>
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {t('interpreter.structuredUnitReviewNotice')}
          </p>
          {activeTemplate ? (
            <div className="space-y-3">
              {activeTemplate.template.sections.map((section) => (
                <StructuredSection
                  key={section.id}
                  section={section}
                  values={activeTemplate.values}
                  disabled={disabled}
                  onValueChange={updateStructuredValue}
                  onAddRow={() => addTableRow(section)}
                  onRowLabelChange={(rowId, label) => changeTableRowLabel(section, rowId, label)}
                />
              ))}
            </div>
          ) : (
            <div className="rounded-md border border-slate-200 bg-white p-4 text-sm text-slate-500">
              {t('interpreter.structuredTemplatePrompt')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
