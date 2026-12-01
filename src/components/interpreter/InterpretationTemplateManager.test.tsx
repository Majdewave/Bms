// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import i18n from '@/i18n'

const mocks = vi.hoisted(() => ({
  getTemplates: vi.fn(),
  updateTemplate: vi.fn(),
  createTemplate: vi.fn(),
  deactivateTemplate: vi.fn(),
}))

vi.mock('@/api/interpreterPortal', () => ({
  getInterpretationReportTemplates: mocks.getTemplates,
  updateInterpretationReportTemplate: mocks.updateTemplate,
  createInterpretationReportTemplate: mocks.createTemplate,
  deactivateInterpretationReportTemplate: mocks.deactivateTemplate,
}))

import InterpretationTemplateManager from './InterpretationTemplateManager'

const template = {
  id: 'template-1',
  name: 'Chest X-ray',
  modality: 'DX',
  content: 'Findings: no acute abnormality.',
  contentFormat: 'PlainText' as const,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: null,
}

describe('InterpretationTemplateManager', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
    mocks.getTemplates.mockResolvedValue([template])
    mocks.updateTemplate.mockImplementation(async (id, request) => ({ ...template, id, ...request }))
    mocks.createTemplate.mockImplementation(async (request) => ({
      ...template,
      id: 'template-created',
      ...request,
    }))
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('shows the template list first and only opens the edit form after an explicit edit action', async () => {
    render(<InterpretationTemplateManager />)

    fireEvent.click(screen.getByRole('button', { name: 'Manage Templates' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(await screen.findByText('Chest X-ray')).toBeInTheDocument()
    expect(screen.queryByLabelText('Template name')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Edit template: Chest X-ray' }))
    expect(screen.getByLabelText('Template name')).toHaveValue('Chest X-ray')
    expect(screen.getByLabelText('Exam / Template Type')).toHaveValue('DX')
    expect(screen.getByLabelText('Template content')).toHaveValue(template.content)
    expect(screen.queryByRole('button', { name: 'Edit template: Chest X-ray' })).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Template content'), {
      target: { value: 'Updated findings.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => expect(mocks.updateTemplate).toHaveBeenCalledWith('template-1', {
      name: template.name,
      modality: 'DX',
      content: 'Updated findings.',
      contentFormat: 'PlainText',
    }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByLabelText('Template content')).not.toBeInTheDocument()
    expect(screen.getByText('Chest X-ray')).toBeInTheDocument()
  })

  it('opens create mode from the empty state and keeps the modal open after saving', async () => {
    mocks.getTemplates.mockResolvedValue([])
    render(<InterpretationTemplateManager />)

    fireEvent.click(screen.getByRole('button', { name: 'Manage Templates' }))
    expect(await screen.findByText('No templates yet')).toBeInTheDocument()
    expect(screen.queryByLabelText('Template name')).not.toBeInTheDocument()

    fireEvent.click(await screen.findByRole('button', { name: 'New Template' }))
    fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'Chest DX' } })
    fireEvent.change(screen.getByLabelText('Exam / Template Type'), { target: { value: 'DX' } })
    expect(screen.getByRole('toolbar', { name: i18n.t('interpreter.richEditorToolbar') })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Insert table' }))
    const editable = document.querySelector('[contenteditable="true"]')
    expect(editable?.querySelector('table td')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save template' }))

    expect(await screen.findByText('Chest DX')).toBeInTheDocument()
    expect(mocks.createTemplate).toHaveBeenCalledWith({
      name: 'Chest DX',
      modality: 'DX',
      content: expect.stringContaining('<table'),
      contentFormat: 'Html',
    })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByLabelText('Template name')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit template: Chest DX' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'New Template' }))
    expect(screen.getByLabelText('Template name')).toBeInTheDocument()
  })

  it('keeps legacy plain-text templates unchanged until explicit safe conversion', async () => {
    const legacy = { ...template, content: '<existing>\n& text' }
    mocks.getTemplates.mockResolvedValue([legacy])
    render(<InterpretationTemplateManager />)

    fireEvent.click(screen.getByRole('button', { name: 'Manage Templates' }))
    await screen.findByText('Chest X-ray')
    fireEvent.click(screen.getByRole('button', { name: 'Edit template: Chest X-ray' }))

    expect(screen.getByLabelText('Template content')).toHaveValue(legacy.content)
    expect(screen.queryByRole('toolbar', { name: i18n.t('interpreter.richEditorToolbar') })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Convert to rich text' }))
    expect(screen.getByRole('toolbar', { name: i18n.t('interpreter.richEditorToolbar') })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => expect(mocks.updateTemplate).toHaveBeenCalledWith('template-1', expect.objectContaining({
      contentFormat: 'Html',
      content: expect.stringContaining('&lt;existing&gt;'),
    })))
    expect(mocks.updateTemplate.mock.calls[0][1].content).toContain('&amp; text')
  })
})
