import { describe, expect, it } from 'vitest'
import type { InterpreterReport } from '@/api/interpreterPortal'
import {
  createEmptyInterpretationReportDraft,
  decodeInterpretationReportDraft,
  encodeInterpretationReportDraft,
  getStructuredExamDateValue,
  hasInterpretationReportDraftState,
  hasMeaningfulInterpretationReportDraft,
  selectStructuredReportTemplate,
} from './interpretationReportDraft'
import { structuredInterpretationTemplates } from './structuredInterpretationTemplates'

describe('interpretation report draft codec', () => {
  it('preserves legacy HTML reports as free-text drafts', () => {
    const report: InterpreterReport = {
      id: 'report-1',
      content: '<p dir="rtl">Existing draft</p>',
      contentFormat: 'Html',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: null,
    }

    expect(decodeInterpretationReportDraft(report).free).toEqual({
      content: report.content,
      contentFormat: 'Html',
      templateId: '',
    })
  })

  it('accepts nullable optional fields serialized by the API', () => {
    const report: InterpreterReport = {
      id: 'report-structured',
      content: JSON.stringify({
        schemaVersion: 1,
        mode: 'structured',
        free: { content: '', contentFormat: 'Html', templateId: '' },
        activeTemplateId: 'clienta.echo-doppler',
        structuredTemplates: {
          'clienta.echo-doppler': {
            template: {
              id: 'clienta.echo-doppler',
              version: 1,
              name: 'Echo Doppler',
              sections: [{
                id: 'summary',
                title: 'Summary',
                fields: null,
                table: null,
              }],
            },
            values: {},
          },
        },
      }),
      contentFormat: 'Structured',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: null,
    }

    expect(decodeInterpretationReportDraft(report).activeTemplateId).toBe('clienta.echo-doppler')
  })

  it('keeps blank and zero-valued structured cells distinct across save and reload', () => {
    let draft = selectStructuredReportTemplate(
      createEmptyInterpretationReportDraft(),
      'clienta.stress-echo',
    )
    const state = draft.structuredTemplates['clienta.stress-echo']
    const restId = 'rest-heart-rate'
    const peakId = 'peak-heart-rate'
    draft = {
      ...draft,
      structuredTemplates: {
        ...draft.structuredTemplates,
        'clienta.stress-echo': {
          ...state,
          values: { ...state.values, [restId]: '', [peakId]: '0' },
        },
      },
    }

    const encoded = encodeInterpretationReportDraft(draft)
    const reloaded = decodeInterpretationReportDraft({
      id: 'report-1',
      content: encoded.content,
      contentFormat: encoded.contentFormat,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: null,
    })

    expect(reloaded.structuredTemplates['clienta.stress-echo'].values[restId]).toBe('')
    expect(reloaded.structuredTemplates['clienta.stress-echo'].values[peakId]).toBe('0')
  })

  it('seeds both new templates without replacing saved or manually edited values', () => {
    const defaults = { examDate: '2026-12-07', interpreterName: 'Dr. Alex Interpreter' }
    const doppler = selectStructuredReportTemplate(
      createEmptyInterpretationReportDraft(),
      'clienta.echo-doppler',
      defaults,
    )
    const stress = selectStructuredReportTemplate(
      createEmptyInterpretationReportDraft(),
      'clienta.stress-echo',
      defaults,
    )

    expect(doppler.structuredTemplates['clienta.echo-doppler'].values['exam-date']).toBe(defaults.examDate)
    expect(doppler.structuredTemplates['clienta.echo-doppler'].values['interpreter-details']).toBe(defaults.interpreterName)
    expect(stress.structuredTemplates['clienta.stress-echo'].values['exam-date']).toBe(defaults.examDate)
    expect(stress.structuredTemplates['clienta.stress-echo'].values['interpreter-details']).toBe(defaults.interpreterName)

    const corrected = {
      ...doppler,
      structuredTemplates: {
        ...doppler.structuredTemplates,
        'clienta.echo-doppler': {
          ...doppler.structuredTemplates['clienta.echo-doppler'],
          values: {
            ...doppler.structuredTemplates['clienta.echo-doppler'].values,
            'exam-date': '2026-12-08',
            'interpreter-details': 'Corrected name',
          },
        },
      },
    }
    const reselected = selectStructuredReportTemplate(corrected, 'clienta.echo-doppler', {
      examDate: '2026-12-09',
      interpreterName: 'Changed name',
    })
    const payload = encodeInterpretationReportDraft(reselected)
    const reloaded = decodeInterpretationReportDraft({
      id: 'report-defaults',
      content: payload.content,
      contentFormat: payload.contentFormat,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: null,
    })

    expect(reloaded.structuredTemplates['clienta.echo-doppler'].values['exam-date']).toBe('2026-12-08')
    expect(reloaded.structuredTemplates['clienta.echo-doppler'].values['interpreter-details']).toBe('Corrected name')
  })

  it('adds defaults only for newly introduced fields while upgrading an existing stress draft', () => {
    const savedDate = '2026-12-08'
    const previousDraft = createEmptyInterpretationReportDraft()
    const legacyStressTemplate = {
      id: 'clienta.stress-echo',
      version: 2,
      name: 'אקו במאמץ',
      sections: [{
        id: 'exam-details',
        title: 'פרטי הבדיקה',
        fields: [{ id: 'exam-date', label: 'תאריך הבדיקה', kind: 'date' as const }],
      }],
    }
    const upgraded = selectStructuredReportTemplate({
      ...previousDraft,
      mode: 'structured',
      activeTemplateId: legacyStressTemplate.id,
      structuredTemplates: {
        [legacyStressTemplate.id]: {
          template: legacyStressTemplate,
          values: { 'exam-date': savedDate },
        },
      },
    }, legacyStressTemplate.id, {
      examDate: '2026-12-09',
      interpreterName: 'Dr. Alex Interpreter',
    })
    const state = upgraded.structuredTemplates[legacyStressTemplate.id]

    expect(state.template.version).toBe(3)
    expect(state.values['exam-date']).toBe(savedDate)
    expect(state.values['interpreter-details']).toBe('Dr. Alex Interpreter')
  })

  it('formats the exam date for a date input and leaves missing dates blank', () => {
    const sourceDate = new Date('2026-12-07T12:00:00Z')
    const expected = `${sourceDate.getFullYear()}-${String(sourceDate.getMonth() + 1).padStart(2, '0')}-${String(sourceDate.getDate()).padStart(2, '0')}`

    expect(getStructuredExamDateValue(sourceDate.toISOString())).toBe(expected)
    expect(getStructuredExamDateValue(null)).toBe('')
    expect(getStructuredExamDateValue('not-a-date')).toBe('')
  })

  it('preserves values when upgrading a saved structured template', () => {
    const previousTemplate = {
      id: 'clienta.echo-doppler',
      version: 1,
      name: 'אקו דופלר',
      sections: [
        {
          id: 'exam-details',
          title: 'פרטי הבדיקה',
          fields: [{ id: 'height', label: 'גובה', kind: 'number' as const }],
        },
        {
          id: 'aorta',
          title: 'אאורטה',
          table: {
            id: 'aorta-measurements',
            rowLabel: 'מדידה',
            columns: [{ id: 'value', label: 'ערך', kind: 'number' as const }],
            rows: [{ id: 'user-row', label: 'מדידה נוספת', editableLabel: true }],
          },
        },
      ],
    }
    const draft = createEmptyInterpretationReportDraft()
    const upgraded = selectStructuredReportTemplate({
      ...draft,
      mode: 'structured',
      activeTemplateId: previousTemplate.id,
      structuredTemplates: {
        [previousTemplate.id]: {
          template: previousTemplate,
          values: {
            height: '172',
            'table:aorta:aorta-measurements:user-row:value': '0',
          },
        },
      },
    }, previousTemplate.id)
    const result = upgraded.structuredTemplates[previousTemplate.id]
    const aortaTable = result.template.sections.find((section) => section.id === 'aorta')?.table

    expect(result.template.version).toBe(2)
    expect(result.values.height).toBe('172')
    expect(aortaTable?.rows.some((row) => row.id === 'user-row')).toBe(true)
    expect(result.values['table:aorta:aorta-measurements:user-row:value']).toBe('0')
  })

  it('keeps the fixed stress-echo rows in the requested order after RWMA fields', () => {
    const stressTemplate = structuredInterpretationTemplates.find((template) => template.id === 'clienta.stress-echo')!
    const responseSection = stressTemplate.sections.find((section) => section.id === 'response')!
    const hemodynamicsSection = stressTemplate.sections.find((section) => section.id === 'hemodynamics')!
    const stressDraft = selectStructuredReportTemplate(createEmptyInterpretationReportDraft(), stressTemplate.id)
    const values = stressDraft.structuredTemplates[stressTemplate.id].values

    const responseFieldIds = responseSection.fields?.map((field) => field.id) ?? []
    expect(responseFieldIds.indexOf('rwma-rest')).toBeLessThan(responseFieldIds.indexOf('rwma-peak'))
    expect(responseFieldIds.indexOf('rwma-peak')).toBeLessThan(responseFieldIds.indexOf('stress-echo-examination'))
    expect(hemodynamicsSection.table?.columns.map((column) => column.label)).toEqual(['מנוחה', 'שיא מאמץ'])
    expect(hemodynamicsSection.table?.rows.map((row) => row.label)).toEqual([
      'מפל סיסטולי על ה־Tricuspid',
      'מפל מיטרלי ממ״כ (שיא/ממוצע)',
      'חומרת MR',
      'מפל אאורטלי ממ״כ (שיא/ממוצע)',
      'מפל באפיק המוצא של חדר שמאל',
    ])
    expect(hemodynamicsSection.table?.rows.every((row) =>
      hemodynamicsSection.table?.columns.every((column) =>
        values[`table:${hemodynamicsSection.id}:${hemodynamicsSection.table?.id}:${row.id}:${column.id}`] === '',
      ),
    )).toBe(true)
  })

  it('retains each template values when switching templates', () => {
    const first = selectStructuredReportTemplate(
      createEmptyInterpretationReportDraft(),
      'clienta.echo-doppler',
    )
    const firstWithValue = {
      ...first,
      structuredTemplates: {
        ...first.structuredTemplates,
        'clienta.echo-doppler': {
          ...first.structuredTemplates['clienta.echo-doppler'],
          values: {
            ...first.structuredTemplates['clienta.echo-doppler'].values,
            'heart-rate': '72',
          },
        },
      },
    }

    const second = selectStructuredReportTemplate(firstWithValue, 'clienta.stress-echo')
    const returnedToFirst = selectStructuredReportTemplate(second, 'clienta.echo-doppler')

    expect(returnedToFirst.structuredTemplates['clienta.echo-doppler'].values['heart-rate']).toBe('72')
  })

  it('distinguishes a selected empty form from content ready for completion', () => {
    const draft = selectStructuredReportTemplate(
      createEmptyInterpretationReportDraft(),
      'clienta.stress-echo',
    )

    expect(hasInterpretationReportDraftState(draft)).toBe(true)
    expect(hasMeaningfulInterpretationReportDraft(draft)).toBe(false)
  })
})
