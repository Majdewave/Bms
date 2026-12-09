// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import i18n from '@/i18n'
import type { InterpretationContentFormat } from '@/api/interpreterPortal'

const mocks = vi.hoisted(() => ({
  getTemplates: vi.fn(),
}))

vi.mock('@/api/interpreterPortal', () => ({
  getInterpretationReportTemplates: mocks.getTemplates,
}))

import InterpretationTemplateControls from './InterpretationTemplateControls'

const templates = [
  {
    id: 'template-1',
    name: 'Chest X-ray',
    modality: 'DX',
    content: 'Findings: no acute abnormality.',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: null,
  },
  {
    id: 'template-2',
    name: 'CT template',
    modality: 'CT',
    content: 'CT template content',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: null,
  },
]

function Harness({
  modality = 'DX',
  initialFormat = 'PlainText',
  initialContent = 'Existing report text',
}: {
  modality?: string
  initialFormat?: InterpretationContentFormat
  initialContent?: string
}) {
  const [report, setReport] = useState(initialContent)
  const [format, setFormat] = useState<InterpretationContentFormat>(initialFormat)
  const handleApply = (content: string, contentFormat: InterpretationContentFormat) => {
    setReport(content)
    setFormat(contentFormat)
  }
  return (
    <>
      <textarea aria-label="Report editor" value={report} onChange={(event) => setReport(event.target.value)} />
      <output data-testid="report-format">{format}</output>
      <InterpretationTemplateControls
        modality={modality}
        reportContent={report}
        reportContentFormat={format}
        onApply={handleApply}
      />
    </>
  )
}

describe('InterpretationTemplateControls', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
    mocks.getTemplates.mockResolvedValue(templates)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('confirms replacement inside the application without invoking a browser dialog', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    render(<Harness />)

    const selector = await screen.findByRole('combobox', { name: 'Select interpretation template' })
    const reportEditor = screen.getByRole('textbox', { name: 'Report editor' })

    expect(screen.getByText('Select interpretation template', { selector: 'label' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Use Template' })).not.toBeInTheDocument()
    fireEvent.change(selector, { target: { value: 'template-1' } })
    expect(await screen.findByRole('alertdialog')).toBeVisible()
    expect(confirm).not.toHaveBeenCalled()
    expect(reportEditor).toHaveValue('Existing report text')
    expect(selector).toHaveValue('')

    fireEvent.click(screen.getByRole('button', { name: 'Apply template' }))
    expect(reportEditor).toHaveValue(templates[0].content)
    expect(selector).toHaveValue('template-1')
  })

  it('restores the previous selection when replacement is cancelled', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    mocks.getTemplates.mockResolvedValue([
      templates[0],
      { ...templates[0], id: 'template-3', name: 'Second template', content: 'Second template content' },
    ])
    render(<Harness />)

    const selector = await screen.findByRole('combobox', { name: 'Select interpretation template' })
    const reportEditor = screen.getByRole('textbox', { name: 'Report editor' })
    fireEvent.change(selector, { target: { value: 'template-1' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Apply template' }))
    expect(reportEditor).toHaveValue(templates[0].content)

    fireEvent.change(selector, { target: { value: 'template-3' } })
    expect(await screen.findByRole('alertdialog')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(reportEditor).toHaveValue(templates[0].content)
    expect(selector).toHaveValue('template-1')
  })

  it('filters template choices to general and matching exam types', async () => {
    const general = { ...templates[0], id: 'general', name: 'General', modality: null }
    const dx = { ...templates[0], id: 'dx', name: 'DX', modality: 'DX' }
    const dr = { ...templates[0], id: 'dr', name: 'DR', modality: 'DR' }
    const us = { ...templates[0], id: 'us', name: 'US', modality: 'US' }
    mocks.getTemplates.mockResolvedValue([general, dx, dr, us])
    const { rerender } = render(<Harness modality="DR" />)

    let selector = await screen.findByRole('combobox', { name: 'Select interpretation template' })
    expect(selector.querySelectorAll('option')).toHaveLength(4)
    expect(screen.getByRole('option', { name: /General/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /^DR/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /^US/ })).not.toBeInTheDocument()

    rerender(
      <>
        <textarea aria-label="Report editor" />
        <InterpretationTemplateControls modality="US" reportContent="" onApply={vi.fn()} />
      </>
    )
    selector = await screen.findByRole('combobox', { name: 'Select interpretation template' })
    expect(selector.querySelectorAll('option')).toHaveLength(3)
    expect(screen.getByRole('option', { name: /^US/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /^DR/ })).not.toBeInTheDocument()
  })

  it('applies rich HTML templates as editable rich report content', async () => {
    const richTemplate = { ...templates[0], id: 'rich', name: 'Rich table', content: '<table></table>', contentFormat: 'Html' }
    mocks.getTemplates.mockResolvedValue([richTemplate])
    const onApply = vi.fn()
    render(
      <InterpretationTemplateControls
        modality="DX"
        reportContent=""
        onApply={onApply}
      />,
    )

    const selector = await screen.findByRole('combobox', { name: 'Select interpretation template' })
    const option = screen.getByRole('option', { name: /Rich table/ })
    expect(option).toBeEnabled()
    fireEvent.change(selector, { target: { value: 'rich' } })
    expect(onApply).toHaveBeenCalledWith('<table></table>', 'Html')
    expect(selector).toHaveValue('rich')
  })

  it('safely converts a plain-text template for a rich report without interpreting markup', async () => {
    const plainTemplate = { ...templates[0], content: '<finding>\n& note' }
    mocks.getTemplates.mockResolvedValue([plainTemplate])
    render(<Harness initialFormat="Html" initialContent="<p><br></p>" />)

    const selector = await screen.findByRole('combobox', { name: 'Select interpretation template' })
    fireEvent.change(selector, { target: { value: 'template-1' } })

    expect(await screen.findByRole('textbox', { name: 'Report editor' })).toHaveValue(
      '<p dir="ltr">&lt;finding&gt;</p><p dir="ltr">&amp; note</p>',
    )
    expect(screen.getByTestId('report-format')).toHaveTextContent('Html')
  })

  it('does not ask to replace a report whose rich document contains no text', async () => {
    const richTemplate = { ...templates[0], content: '<table><tbody><tr><td>Finding</td></tr></tbody></table>', contentFormat: 'Html' }
    mocks.getTemplates.mockResolvedValue([richTemplate])
    const confirm = vi.spyOn(window, 'confirm')
    const onApply = vi.fn()
    render(
      <InterpretationTemplateControls
        modality="DX"
        reportContent="<p></p><p><br></p>"
        reportContentFormat="Html"
        onApply={onApply}
      />,
    )

    const selector = await screen.findByRole('combobox', { name: 'Select interpretation template' })
    fireEvent.change(selector, { target: { value: 'template-1' } })
    expect(confirm).not.toHaveBeenCalled()
    expect(onApply).toHaveBeenCalledWith(richTemplate.content, 'Html')
  })
})
