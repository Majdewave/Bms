// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import i18n from '@/i18n'
import RichInterpretationEditor from './RichInterpretationEditor'

describe('RichInterpretationEditor', () => {
  afterEach(() => {
    cleanup()
  })

  it('pastes normalized Word content as editable table and RTL report HTML', async () => {
    await i18n.changeLanguage('he')
    const onChange = vi.fn()
    render(<RichInterpretationEditor value='<p dir="rtl"> </p>' onChange={onChange} />)
    await screen.findByRole('toolbar')
    const editor = document.querySelector('[contenteditable="true"]')
    expect(editor).not.toBeNull()
    const wordHtml = `
      <div class="WordSection1" dir="rtl">
        <p class="MsoNormal" style="text-align: right; mso-margin-top-alt: auto">
          <span style="font-weight: bold">בדיקה</span>
        </p>
        <table class="MsoTableGrid">
          <tr><th>מדד</th><th>תוצאה</th></tr>
          <tr><td>HR</td><td>72</td></tr>
        </table>
        <script>alert("removed")</script>
      </div>
    `
    fireEvent.paste(editor as HTMLElement, {
      clipboardData: {
        getData: (type: string) => type === 'text/html' ? wordHtml : '',
      },
    })

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(
      expect.stringContaining('<table'),
    ))
    const savedHtml = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0] as string
    expect(savedHtml).toContain('<strong>בדיקה</strong>')
    expect(savedHtml).toContain('dir="rtl"')
    expect(savedHtml).toContain('<td')
    expect(savedHtml).not.toContain('Mso')
    expect(savedHtml).not.toContain('<script')
  })

  it('loads report tables into the editable document without flattening cells', async () => {
    const onChange = vi.fn()
    render(
      <RichInterpretationEditor
        value='<table><tbody><tr><th>Measurement</th><th>Result</th></tr><tr><td>HR</td><td></td></tr></tbody></table>'
        onChange={onChange}
      />,
    )

    const editor = await screen.findByRole('toolbar')
    const editableDocument = document.querySelector('[contenteditable="true"]')
    expect(editableDocument).not.toBeNull()
    expect(editableDocument?.querySelector('table')).not.toBeNull()
    expect(editableDocument?.querySelectorAll('td')).toHaveLength(2)
    expect(editableDocument?.querySelectorAll('th')).toHaveLength(2)
    expect(editor).toBeVisible()
  })

  it('keeps result cells editable for direct measurement entry', async () => {
    const onChange = vi.fn()
    render(
      <RichInterpretationEditor
        value="<table><tbody><tr><th>Measurement</th><th>Result</th></tr><tr><td>HR</td><td><p></p></td></tr></tbody></table>"
        onChange={onChange}
      />,
    )

    await screen.findByRole('toolbar')
    const editableDocument = document.querySelector('[contenteditable="true"]')
    const resultCell = editableDocument?.querySelectorAll('td')[1]
    expect(resultCell).not.toBeUndefined()
    fireEvent.click(resultCell!)
    resultCell!.querySelector('p')!.textContent = '72'
    fireEvent.input(editableDocument!, { inputType: 'insertText', data: '72' })

    await waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('72'))
    })
  })
})
