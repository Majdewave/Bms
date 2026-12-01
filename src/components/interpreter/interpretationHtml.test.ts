// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  hasMeaningfulInterpretationContent,
  normalizePastedInterpretationHtml,
  plainTextToInterpretationHtml,
} from './interpretationHtml'

describe('interpretationHtml', () => {
  it('normalizes Word-style markup while preserving formatting, RTL, tables, and safe spans', () => {
    const normalized = normalizePastedInterpretationHtml(`
      <div dir="rtl" class="WordSection1">
        <p class="MsoNormal" style="text-align: right; color: red; mso-margin-top-alt: auto" onclick="alert(1)">
          <span style="font-weight: bold; font-style: italic; text-decoration: underline">מדדים</span>
        </p>
        <table class="MsoTableGrid">
          <tr><th colspan="2" rowspan="1">Measurement</th></tr>
          <tr><td rowspan="3" style="width: 50px">HR</td><td dir="ltr">72</td></tr>
        </table>
        <script>alert("removed")</script>
        <svg><text>removed vector</text></svg>
        <iframe src="https://invalid.example">removed frame</iframe>
      </div>
    `)
    const parsed = new DOMParser().parseFromString(normalized, 'text/html')

    expect(parsed.querySelector('p')?.getAttribute('dir')).toBe('rtl')
    expect(parsed.querySelector('p')?.getAttribute('style')).toBe('text-align: right;')
    expect(parsed.querySelector('u em strong')?.textContent).toBe('מדדים')
    expect(parsed.querySelector('table')).not.toBeNull()
    expect(parsed.querySelector('th')?.getAttribute('colspan')).toBe('2')
    expect(parsed.querySelector('td[dir="ltr"]')?.textContent).toBe('72')
    expect(parsed.querySelector('td[style]')).toBeNull()
    expect(parsed.querySelector('script, svg, iframe, [onclick], .MsoNormal, .MsoTableGrid')).toBeNull()
    expect(normalized).not.toContain('removed')
  })

  it('escapes legacy plain text and preserves its line breaks during explicit conversion', () => {
    expect(plainTextToInterpretationHtml('<finding>\n& comment')).toBe(
      '<p dir="ltr">&lt;finding&gt;</p><p dir="ltr">&amp; comment</p>',
    )
  })

  it('distinguishes empty TipTap markup from meaningful HTML report text', () => {
    expect(hasMeaningfulInterpretationContent('<p></p><p><br></p>', 'Html')).toBe(false)
    expect(hasMeaningfulInterpretationContent('<table><tr><td>HR</td></tr></table>', 'Html')).toBe(true)
    expect(hasMeaningfulInterpretationContent('<finding>', 'PlainText')).toBe(true)
  })
})
