// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  createEmptyInterpretationReportDraft,
  encodeInterpretationReportDraft,
  selectStructuredReportTemplate,
} from '@/components/interpreter/interpretationReportDraft'
import { interpretationReportDisplayText } from './interpretationReportDisplay'

describe('client interpretation report display', () => {
  it('renders structured fields and table rows in template order, including zero and units', () => {
    let draft = selectStructuredReportTemplate(
      createEmptyInterpretationReportDraft(),
      'clienta.stress-echo',
    )
    const templateId = draft.activeTemplateId
    const current = draft.structuredTemplates[templateId]
    const template = {
      ...current.template,
      sections: current.template.sections.map(section => section.id === 'hemodynamics'
        ? {
          ...section,
          table: section.table && {
            ...section.table,
            rows: section.table.rows.map(row => row.id === 'tricuspid-systolic-gradient'
              ? { ...row, unitLabel: 'mmHg' }
              : row),
          },
        }
        : section),
    }
    draft = {
      ...draft,
      structuredTemplates: {
        ...draft.structuredTemplates,
        [templateId]: {
          ...current,
          template,
          values: {
            ...current.values,
            'exam-date': '2026-12-07',
            'height': '0',
            'summary': 'Summary follows measurements',
            'table:hemodynamics:hemodynamic-measurements:tricuspid-systolic-gradient:rest': '12',
            'table:hemodynamics:hemodynamic-measurements:tricuspid-systolic-gradient:peak': '24',
          },
        },
      },
    }
    const encoded = encodeInterpretationReportDraft(draft)

    const text = interpretationReportDisplayText({
      content: encoded.content,
      contentFormat: encoded.contentFormat,
    })

    expect(text).toContain('תאריך הבדיקה: 2026-12-07')
    expect(text).toContain('גובה: 0')
    expect(text).toContain('שם בדיקה | מנוחה | שיא מאמץ')
    expect(text).toContain('מפל סיסטולי על ה־Tricuspid (mmHg) | 12 | 24')
    expect(text!.indexOf('מפל סיסטולי על ה־Tricuspid')).toBeLessThan(text!.indexOf('Summary follows measurements'))
  })

  it('converts legacy HTML and free-text HTML to readable text with line breaks', () => {
    const html = '<h2>ממצאים</h2><p>שורה ראשונה</p><p>שורה שנייה<br>המשך</p><table><tr><th>מדד</th><td>0</td></tr></table>'
    const text = interpretationReportDisplayText({ content: html, contentFormat: 'Html' })

    expect(text).toContain('ממצאים\n')
    expect(text).toContain('שורה ראשונה\n\nשורה שנייה\nהמשך')
    expect(text).toContain('מדד | 0')
    expect(text).not.toContain('<p>')

    const draft = createEmptyInterpretationReportDraft()
    const freeDraft = {
      ...draft,
      free: { content: html, contentFormat: 'Html' as const, templateId: '' },
    }
    const encoded = encodeInterpretationReportDraft(freeDraft)

    expect(interpretationReportDisplayText({
      content: encoded.content,
      contentFormat: encoded.contentFormat,
    })).toContain('שורה ראשונה')
  })

  it('returns no display text for malformed structured JSON', () => {
    expect(interpretationReportDisplayText({
      content: '{"mode":"structured"',
      contentFormat: 'Structured',
    })).toBeNull()
  })
})
