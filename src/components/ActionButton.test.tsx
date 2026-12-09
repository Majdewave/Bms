// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

import ActionButton from './ActionButton'

describe('ActionButton', () => {
  it('shows a spinner and disables the action while loading', () => {
    render(<ActionButton type="arrived" onClick={vi.fn()} loading />)

    const button = screen.getByRole('button', { name: 'appointments.actions.arrived' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button.querySelector('svg.animate-spin')).not.toBeNull()
  })

  it('keeps its existing enabled appearance when not pending', () => {
    render(<ActionButton type="start" onClick={vi.fn()} />)

    const button = screen.getByRole('button', { name: 'appointments.actions.start' })
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute('aria-busy')
    expect(button.querySelector('svg.animate-spin')).toBeNull()
  })
})
