import type { InterpretationContentFormat } from '@/api/interpreterPortal'

const allowedTags = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u',
  'h1', 'h2', 'h3', 'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
])

const discardedTags = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'svg',
  'form', 'input', 'button', 'img', 'link', 'meta',
])

const validDirections = new Set(['ltr', 'rtl', 'auto'])
const validAlignments = new Set(['left', 'center', 'right', 'justify'])

export function normalizePastedInterpretationHtml(html: string): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const output = document.createElement('div')
  appendNormalizedChildren(parsed.body, output, parsed.documentElement.getAttribute('dir'))
  return output.innerHTML
}

export function plainTextToInterpretationHtml(
  plainText: string,
  direction: 'ltr' | 'rtl' = 'ltr',
): string {
  const escapeText = (value: string) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

  return plainText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => `<p dir="${direction}">${escapeText(line) || '<br>'}</p>`)
    .join('')
}

export function hasMeaningfulInterpretationContent(
  content: string,
  contentFormat: InterpretationContentFormat,
): boolean {
  if (contentFormat === 'PlainText')
    return content.trim().length > 0

  const parsed = new DOMParser().parseFromString(content, 'text/html')
  return (parsed.body.textContent ?? '').trim().length > 0
}

function appendNormalizedChildren(
  source: ParentNode,
  target: Node,
  inheritedDirection: string | null,
) {
  for (const child of Array.from(source.childNodes)) {
    const normalized = normalizeNode(child, inheritedDirection)
    if (normalized) target.appendChild(normalized)
  }
}

function normalizeNode(node: Node, inheritedDirection: string | null): Node | null {
  if (node.nodeType === Node.TEXT_NODE)
    return document.createTextNode(node.textContent ?? '')

  if (!(node instanceof Element))
    return null

  const tag = node.tagName.toLowerCase()
  if (discardedTags.has(tag))
    return null

  const direction = normalizeDirection(node.getAttribute('dir')) ?? inheritedDirection
  const style = parseInlineStyles(node.getAttribute('style'))
  const alignment = normalizeAlignment(style.get('text-align') ?? node.getAttribute('align'))

  if (!allowedTags.has(tag)) {
    const fragment = document.createDocumentFragment()
    appendNormalizedChildren(node, fragment, direction)
    applyInheritedAttributes(fragment, direction, alignment)

    if (tag !== 'span')
      return fragment

    return wrapWordSpanFormatting(fragment, style)
  }

  const result = document.createElement(tag)
  if (direction)
    result.setAttribute('dir', direction)
  if (alignment)
    result.setAttribute('style', `text-align: ${alignment};`)

  if (tag === 'td' || tag === 'th') {
    copyPositiveSpan(node, result, 'colspan', false)
    copyPositiveSpan(node, result, 'rowspan', true)
  }

  appendNormalizedChildren(node, result, direction)
  return result
}

function applyInheritedAttributes(
  fragment: DocumentFragment,
  direction: string | null,
  alignment: string | null,
) {
  if (!direction && !alignment)
    return

  for (const child of Array.from(fragment.children)) {
    if (!allowedTags.has(child.tagName.toLowerCase()))
      continue
    if (direction && !child.hasAttribute('dir'))
      child.setAttribute('dir', direction)
    if (alignment && !child.hasAttribute('style'))
      child.setAttribute('style', `text-align: ${alignment};`)
  }
}

function wrapWordSpanFormatting(
  content: DocumentFragment,
  styles: Map<string, string>,
): Node {
  const wrappers: string[] = []
  if (styles.get('font-weight') === 'bold' || Number(styles.get('font-weight')) >= 600)
    wrappers.push('strong')
  if (styles.get('font-style') === 'italic')
    wrappers.push('em')
  if (styles.get('text-decoration')?.split(/\s+/).includes('underline'))
    wrappers.push('u')

  let result: Node = content
  for (const tag of wrappers) {
    const wrapper = document.createElement(tag)
    wrapper.appendChild(result)
    result = wrapper
  }
  return result
}

function parseInlineStyles(style: string | null): Map<string, string> {
  const declarations = new Map<string, string>()
  for (const declaration of style?.split(';') ?? []) {
    const separator = declaration.indexOf(':')
    if (separator <= 0)
      continue
    const property = declaration.slice(0, separator).trim().toLowerCase()
    const value = declaration.slice(separator + 1).trim().toLowerCase()
    if (property && value)
      declarations.set(property, value)
  }
  return declarations
}

function normalizeDirection(value: string | null): string | null {
  const normalized = value?.trim().toLowerCase() ?? ''
  return validDirections.has(normalized) ? normalized : null
}

function normalizeAlignment(value: string | null): string | null {
  const normalized = value?.trim().toLowerCase() ?? ''
  return validAlignments.has(normalized) ? normalized : null
}

function copyPositiveSpan(
  source: Element,
  target: Element,
  attribute: 'colspan' | 'rowspan',
  allowZero: boolean,
) {
  const value = source.getAttribute(attribute)
  if (!value || !/^\d+$/.test(value))
    return

  const span = Number(value)
  if (span < (allowZero ? 0 : 1) || span > 1000)
    return

  target.setAttribute(attribute, String(span))
}
