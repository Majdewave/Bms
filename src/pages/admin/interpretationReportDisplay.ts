import type { InterpretationContentFormat } from '@/api/interpreterPortal'
import {
  decodeInterpretationReportDraft,
  type InterpretationReportDraft,
  type StructuredTemplateDraft,
} from '@/components/interpreter/interpretationReportDraft'
import { tableCellValueId } from '@/components/interpreter/structuredInterpretationTemplates'

type InterpretationReportContent = {
  content: string
  contentFormat?: InterpretationContentFormat
}

const excludedHtmlElements = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'form',
  'input',
  'button',
  'img',
  'link',
  'meta',
])

const blockHtmlElements = new Set([
  'address',
  'article',
  'blockquote',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'ol',
  'p',
  'section',
  'ul',
])

function htmlNodeToText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? ''
  if (node.nodeType !== 1) {
    return Array.from(node.childNodes, htmlNodeToText).join('')
  }

  const element = node as Element
  const tag = element.tagName.toLowerCase()
  if (excludedHtmlElements.has(tag)) return ''
  if (tag === 'br') return '\n'
  if (tag === 'table') {
    return Array.from(element.querySelectorAll('tr'), row => {
      const cells = Array.from(row.children)
        .filter(cell => ['td', 'th'].includes(cell.tagName.toLowerCase()))
        .map(htmlNodeToText)
        .map(value => value.trim())
      return cells.join(' | ')
    }).join('\n')
  }

  const content = Array.from(element.childNodes, htmlNodeToText).join('')
  if (tag === 'li') return `• ${content.trim()}\n`
  return blockHtmlElements.has(tag) ? `\n${content.trim()}\n` : content
}

function htmlToReadableText(html: string): string {
  const document = new DOMParser().parseFromString(html, 'text/html')
  document.querySelectorAll(Array.from(excludedHtmlElements).join(',')).forEach(element => element.remove())
  return htmlNodeToText(document.body)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function valueFor(values: Record<string, string>, id: string): string {
  return values[id]?.trim() ?? ''
}

function renderStructuredTemplate(template: StructuredTemplateDraft): string {
  const lines = [template.template.name]

  for (const section of template.template.sections) {
    const sectionLines: string[] = []

    for (const field of section.fields ?? []) {
      const value = valueFor(template.values, field.id)
      if (!value) continue
      sectionLines.push(`${field.label}: ${value}${field.unitLabel ? ` ${field.unitLabel}` : ''}`)
    }

    const table = section.table
    if (table) {
      const rows = table.rows
        .map((row, rowIndex) => ({
          label: row.label.trim() || `מדידה ${rowIndex + 1}`,
          unitLabel: row.unitLabel,
          values: table.columns.map(column => valueFor(
            template.values,
            tableCellValueId(section.id, table.id, row.id, column.id),
          )),
        }))
        .filter(row => row.values.some(Boolean))

      if (rows.length > 0) {
        sectionLines.push([table.rowLabel, ...table.columns.map(column => column.label)].join(' | '))
        rows.forEach(row => {
          const label = row.unitLabel ? `${row.label} (${row.unitLabel})` : row.label
          sectionLines.push([label, ...row.values].join(' | '))
        })
      }
    }

    if (sectionLines.length > 0) {
      lines.push('', section.title, ...sectionLines)
    }
  }

  return lines.join('\n').trim()
}

function renderDraft(draft: InterpretationReportDraft): string {
  if (draft.mode === 'free') {
    return draft.free.contentFormat === 'Html'
      ? htmlToReadableText(draft.free.content)
      : draft.free.content.trim()
  }

  const template = draft.structuredTemplates[draft.activeTemplateId]
  return template ? renderStructuredTemplate(template) : ''
}

export function interpretationReportDisplayText(
  report: InterpretationReportContent,
): string | null {
  if (!report.content.trim()) return null

  if (report.contentFormat === 'Html') {
    return htmlToReadableText(report.content) || null
  }

  if (report.contentFormat === 'Structured') {
    let draft: InterpretationReportDraft
    try {
      draft = decodeInterpretationReportDraft({
        id: 'client-profile-report',
        content: report.content,
        contentFormat: 'Structured',
        createdAt: '',
        updatedAt: null,
      })
    } catch (error) {
      if (error instanceof Error && [
        'The saved structured interpretation draft is invalid JSON.',
        'The saved structured interpretation draft has an unsupported shape.',
      ].includes(error.message)) {
        return null
      }
      throw error
    }

    return renderDraft(draft) || null
  }

  if (report.contentFormat !== undefined && report.contentFormat !== 'PlainText') return null
  const plainText = report.content.trim()
  return /^[\[{]/.test(plainText) ? null : plainText || null
}
