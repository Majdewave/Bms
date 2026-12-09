import type { InterpretationContentFormat, InterpreterReport } from '@/api/interpreterPortal'
import { hasMeaningfulInterpretationContent } from './interpretationHtml'
import {
  structuredInterpretationTemplates,
  tableCellValueId,
  type StructuredReportTemplate,
} from './structuredInterpretationTemplates'

export type FreeInterpretationContentFormat = Exclude<InterpretationContentFormat, 'Structured'>

export type StructuredTemplateDraft = {
  template: StructuredReportTemplate
  values: Record<string, string>
}

export type InterpretationReportDraft = {
  schemaVersion: 1
  mode: 'free' | 'structured'
  free: {
    content: string
    contentFormat: FreeInterpretationContentFormat
    templateId: string
  }
  activeTemplateId: string
  structuredTemplates: Record<string, StructuredTemplateDraft>
}

export type StructuredReportDefaults = {
  examDate: string
  interpreterName: string
}

export function getStructuredExamDateValue(value: string | null | undefined) {
  if (!value?.trim()) return ''

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''

  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function createEmptyInterpretationReportDraft(): InterpretationReportDraft {
  return {
    schemaVersion: 1,
    mode: 'free',
    free: { content: '', contentFormat: 'Html', templateId: '' },
    activeTemplateId: '',
    structuredTemplates: {},
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTemplateDraft(value: unknown): value is StructuredTemplateDraft {
  if (!isRecord(value) || !isRecord(value.template) || !isRecord(value.values)) return false
  const template = value.template
  return typeof template.id === 'string'
    && typeof template.version === 'number'
    && typeof template.name === 'string'
    && Array.isArray(template.sections)
    && template.sections.every((section: unknown) => {
      if (!isRecord(section) || typeof section.id !== 'string' || typeof section.title !== 'string') return false
      if (section.fields !== undefined && section.fields !== null && (!Array.isArray(section.fields) || !section.fields.every((field: unknown) =>
        isRecord(field)
        && typeof field.id === 'string'
        && typeof field.label === 'string'
        && ['text', 'textarea', 'date', 'number'].includes(String(field.kind))
        && (field.unitId === undefined || field.unitId === null || typeof field.unitId === 'string')
        && (field.unitLabel === undefined || field.unitLabel === null || typeof field.unitLabel === 'string')
      ))) return false
      if (section.table === undefined || section.table === null) return true
      if (!isRecord(section.table)
        || typeof section.table.id !== 'string'
        || typeof section.table.rowLabel !== 'string'
        || !Array.isArray(section.table.columns)
        || section.table.columns.length === 0
        || !Array.isArray(section.table.rows)
        || (section.table.allowAddingRows !== undefined && typeof section.table.allowAddingRows !== 'boolean')) return false
      return section.table.columns.every((column: unknown) =>
        isRecord(column)
        && typeof column.id === 'string'
        && typeof column.label === 'string'
        && ['text', 'number'].includes(String(column.kind))
      ) && section.table.rows.every((row: unknown) =>
        isRecord(row)
        && typeof row.id === 'string'
        && typeof row.label === 'string'
        && (row.kind === undefined || row.kind === null || ['text', 'number'].includes(String(row.kind)))
        && (row.editableLabel === undefined || typeof row.editableLabel === 'boolean')
        && (row.unitId === undefined || row.unitId === null || typeof row.unitId === 'string')
        && (row.unitLabel === undefined || row.unitLabel === null || typeof row.unitLabel === 'string')
      )
    })
    && Object.values(value.values).every((item) => typeof item === 'string')
}

function isStructuredDraft(value: unknown): value is InterpretationReportDraft {
  if (!isRecord(value) || !isRecord(value.free) || !isRecord(value.structuredTemplates)) return false
  return value.schemaVersion === 1
    && (value.mode === 'free' || value.mode === 'structured')
    && typeof value.free.content === 'string'
    && (value.free.contentFormat === 'Html' || value.free.contentFormat === 'PlainText')
    && typeof value.free.templateId === 'string'
    && typeof value.activeTemplateId === 'string'
    && Object.entries(value.structuredTemplates).every(([templateId, templateDraft]) =>
      isTemplateDraft(templateDraft) && templateDraft.template.id === templateId
    )
    && (value.mode !== 'structured'
      || (typeof value.activeTemplateId === 'string'
        && value.activeTemplateId.length > 0
        && Object.prototype.hasOwnProperty.call(value.structuredTemplates, value.activeTemplateId)))
}

export function decodeInterpretationReportDraft(report: InterpreterReport | null): InterpretationReportDraft {
  if (!report) return createEmptyInterpretationReportDraft()
  if (report.contentFormat !== 'Structured') {
    return {
      ...createEmptyInterpretationReportDraft(),
      free: {
        content: report.content,
        contentFormat: report.contentFormat ?? 'PlainText',
        templateId: '',
      },
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(report.content)
  } catch {
    throw new Error('The saved structured interpretation draft is invalid JSON.')
  }
  if (!isStructuredDraft(parsed)) {
    throw new Error('The saved structured interpretation draft has an unsupported shape.')
  }
  return parsed
}

function createTemplateDraft(
  template: StructuredReportTemplate,
  defaults?: StructuredReportDefaults,
): StructuredTemplateDraft {
  const values: Record<string, string> = {}
  template.sections.forEach((section) => {
    section.fields?.forEach((field) => { values[field.id] = '' })
    const table = section.table
    if (!table) return
    table.rows.forEach((row) => {
      table.columns.forEach((column) => {
        values[tableCellValueId(section.id, table.id, row.id, column.id)] = ''
      })
    })
  })
  const defaultValues = {
    'exam-date': defaults?.examDate.trim() ?? '',
    'interpreter-details': defaults?.interpreterName.trim() ?? '',
  }
  Object.entries(defaultValues).forEach(([fieldId, value]) => {
    if (value && template.sections.some((section) => section.fields?.some((field) => field.id === fieldId))) {
      values[fieldId] = value
    }
  })
  return {
    template: JSON.parse(JSON.stringify(template)) as StructuredReportTemplate,
    values,
  }
}

function upgradeTemplateDraft(
  previous: StructuredTemplateDraft,
  template: StructuredReportTemplate,
  defaults?: StructuredReportDefaults,
): StructuredTemplateDraft {
  const sections = template.sections.map((section) => {
    const previousSection = previous.template.sections.find((item) => item.id === section.id)
    if (!section.table || !previousSection?.table) return section

    const rows = [...section.table.rows]
    previousSection.table.rows.forEach((previousRow) => {
      if (rows.some((row) => row.id === previousRow.id)) return
      const hasValues = previousSection.table!.columns.some((column) => {
        const valueId = tableCellValueId(
          previousSection.id,
          previousSection.table!.id,
          previousRow.id,
          column.id,
        )
        return (previous.values[valueId] ?? '').trim().length > 0
      })
      if (!previousRow.editableLabel && !hasValues) return
      rows.push({
        ...previousRow,
        label: previousRow.editableLabel ? previousRow.label : `${previousRow.label} (נתון קודם)`,
      })
    })
    return { ...section, table: { ...section.table, rows } }
  })
  const upgraded = createTemplateDraft({ ...template, sections }, defaults)
  const values = { ...upgraded.values }

  upgraded.template.sections.forEach((section) => {
    const previousSection = previous.template.sections.find((item) => item.id === section.id)
    if (!previousSection) return

    section.fields?.forEach((field) => {
      if (previousSection.fields?.some((previousField) => previousField.id === field.id)
        && Object.prototype.hasOwnProperty.call(previous.values, field.id)) {
        values[field.id] = previous.values[field.id]
      }
    })

    if (!section.table || !previousSection.table) return
    section.table.rows.forEach((row) => {
      const previousRow = previousSection.table!.rows.find((item) => item.id === row.id)
      if (!previousRow) return
      section.table!.columns.forEach((column) => {
        const previousColumn = previousSection.table!.columns.find((item) => item.id === column.id)
        if (!previousColumn) return
        const previousValueId = tableCellValueId(
          previousSection.id,
          previousSection.table!.id,
          previousRow.id,
          previousColumn.id,
        )
        const valueId = tableCellValueId(section.id, section.table!.id, row.id, column.id)
        if (Object.prototype.hasOwnProperty.call(previous.values, previousValueId)) {
          values[valueId] = previous.values[previousValueId]
        }
      })
    })
  })

  return { ...upgraded, values }
}

export function selectStructuredReportTemplate(
  draft: InterpretationReportDraft,
  templateId: string,
  defaults?: StructuredReportDefaults,
): InterpretationReportDraft {
  const template = structuredInterpretationTemplates.find((item) => item.id === templateId)
  if (!template) return draft
  const existing = draft.structuredTemplates[templateId]
  const selectedTemplate = !existing
    ? createTemplateDraft(template, defaults)
    : existing.template.version < template.version
      ? upgradeTemplateDraft(existing, template, defaults)
      : existing
  return {
    ...draft,
    mode: 'structured',
    activeTemplateId: templateId,
    structuredTemplates: {
      ...draft.structuredTemplates,
      [templateId]: selectedTemplate,
    },
  }
}

export function encodeInterpretationReportDraft(draft: InterpretationReportDraft) {
  return {
    content: JSON.stringify(draft),
    contentFormat: 'Structured' as const,
  }
}

export function hasMeaningfulInterpretationReportDraft(draft: InterpretationReportDraft) {
  if (draft.mode === 'free') {
    return hasMeaningfulInterpretationContent(draft.free.content, draft.free.contentFormat)
  }
  const activeTemplate = draft.structuredTemplates[draft.activeTemplateId]
  return !!activeTemplate && Object.values(activeTemplate.values).some((value) => value.trim().length > 0)
}

export function hasInterpretationReportDraftState(draft: InterpretationReportDraft) {
  return hasMeaningfulInterpretationReportDraft(draft)
    || (draft.mode === 'structured' && draft.activeTemplateId.length > 0)
    || draft.free.templateId.length > 0
}

export function interpretationReportDraftSnapshot(draft: InterpretationReportDraft) {
  return JSON.stringify(draft)
}
