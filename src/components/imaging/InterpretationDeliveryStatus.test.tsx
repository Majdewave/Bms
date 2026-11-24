// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

const mocks = vi.hoisted(() => ({ updateInterpretationDeliveryStatus: vi.fn() }))
vi.mock('@/api/imagingInterpretations', () => ({
  updateInterpretationDeliveryStatus: mocks.updateInterpretationDeliveryStatus,
}))

import i18n from '@/i18n'
import InterpretationDeliveryStatus from './InterpretationDeliveryStatus'
import type { InterpretationRequest } from '@/api/imagingInterpretations'

const request: InterpretationRequest = {
  id: 'request-1',
  imagingOrderId: 'order-1',
  imagingStudyId: 'study-1',
  assignedInterpreterId: 'interpreter-1',
  assignedInterpreterName: 'Interpreter',
  report: null,
  status: 'Completed',
  requestedAt: '2026-03-08T09:00:00Z',
  requestedByUserId: 'staff-1',
  startedAt: null,
  completedAt: '2026-03-08T10:00:00Z',
  createdAt: '2026-03-08T09:00:00Z',
  updatedAt: null,
  hasFinalPdf: true,
  sentToClientAt: null,
  sentToClientByUserId: null,
}

describe('Interpretation delivery status', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
  })

  afterEach(cleanup)

  it('does not expose delivery controls until the interpretation is completed', () => {
    render(
      <InterpretationDeliveryStatus
        request={{ ...request, status: 'InProgress' }}
        onUpdated={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Mark sent' })).not.toBeInTheDocument()
  })

  it('marks a completed request as sent and reports success', async () => {
    const updated = { ...request, sentToClientAt: '2026-03-08T11:00:00Z', sentToClientByUserId: 'staff-1' }
    const onUpdated = vi.fn()
    mocks.updateInterpretationDeliveryStatus.mockResolvedValue(updated)
    const { rerender } = render(<InterpretationDeliveryStatus request={request} onUpdated={onUpdated} />)

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Sent to Client' }))
    await waitFor(() => expect(mocks.updateInterpretationDeliveryStatus).toHaveBeenCalledWith('request-1', true))
    expect(onUpdated).toHaveBeenCalledWith(updated)
    rerender(<InterpretationDeliveryStatus request={updated} onUpdated={onUpdated} />)
    const sentStatus = await screen.findByRole('button', { name: 'Sent to Client' })
    expect(sentStatus).toBeDisabled()
    expect(sentStatus).toHaveAttribute('aria-pressed', 'true')
    expect(sentStatus.className).toContain('text-emerald-800')
    expect(screen.getByText(new Date('2026-03-08T11:00:00Z').toLocaleString('en'))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mark not sent' })).toBeInTheDocument()
    expect(await screen.findByRole('status')).toHaveTextContent('Delivery status updated.')
  })

  it('disables the action while the delivery update is in progress', async () => {
    let resolveUpdate!: (value: InterpretationRequest) => void
    mocks.updateInterpretationDeliveryStatus.mockReturnValue(
      new Promise<InterpretationRequest>(resolve => { resolveUpdate = resolve }),
    )
    render(<InterpretationDeliveryStatus request={request} onUpdated={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Sent to Client' }))
    const savingButton = await screen.findByRole('button', { name: 'Saving...' })
    expect(savingButton).toBeDisabled()

    await act(async () => resolveUpdate({ ...request, sentToClientAt: '2026-03-08T11:00:00Z' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Delivery status updated.')
  })

  it('allows marking a sent request as not sent and surfaces errors', async () => {
    mocks.updateInterpretationDeliveryStatus.mockRejectedValue(new Error('failed'))
    render(
      <InterpretationDeliveryStatus
        request={{ ...request, sentToClientAt: '2026-03-08T11:00:00Z' }}
        onUpdated={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mark not sent' }))
    await waitFor(() => expect(mocks.updateInterpretationDeliveryStatus).toHaveBeenCalledWith('request-1', false))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not update delivery status.')
  })

  it('uses localized warning and sent labels in Hebrew and Arabic', async () => {
    for (const [language, expected, title] of [
      ['he', 'סמן כנשלח ללקוח', 'סטטוס שליחה ללקוח'],
      ['ar', 'تحديد كمرسل إلى العميل', 'حالة الإرسال إلى العميل'],
    ]) {
      await i18n.changeLanguage(language)
      const { unmount } = render(<InterpretationDeliveryStatus request={request} onUpdated={vi.fn()} />)
      expect(screen.getByRole('region', { name: title })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: expected })).toBeInTheDocument()
      unmount()

      render(
        <InterpretationDeliveryStatus
          request={{ ...request, sentToClientAt: '2026-03-08T11:00:00Z' }}
          onUpdated={vi.fn()}
        />,
      )
      expect(screen.getByRole('button', {
        name: language === 'he' ? 'נשלח ללקוח' : 'تم الإرسال إلى العميل',
      })).toBeInTheDocument()
      cleanup()
    }
  })
})
