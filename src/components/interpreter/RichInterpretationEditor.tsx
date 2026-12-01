import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Extension } from '@tiptap/core'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Underline from '@tiptap/extension-underline'
import TextAlign from '@tiptap/extension-text-align'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Plus,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
} from 'lucide-react'
import { normalizePastedInterpretationHtml } from './interpretationHtml'

type Props = {
  value: string
  onChange?: (value: string) => void
  disabled?: boolean
  readOnly?: boolean
}

type TextDirection = 'ltr' | 'rtl'

function createTextDirectionExtension(defaultDirection: TextDirection) {
  return Extension.create({
    name: 'interpretationTextDirection',
    addGlobalAttributes() {
      return [{
        types: ['paragraph', 'heading', 'tableCell', 'tableHeader'],
        attributes: {
          dir: {
            default: defaultDirection,
            parseHTML: (element: HTMLElement) => {
              const direction = element.getAttribute('dir')?.toLowerCase()
              return direction === 'ltr' || direction === 'rtl' || direction === 'auto'
                ? direction
                : defaultDirection
            },
            renderHTML: (attributes: { dir?: string }) => ({ dir: attributes.dir ?? defaultDirection }),
          },
        },
      }]
    },
  })
}

export default function RichInterpretationEditor({
  value,
  onChange,
  disabled = false,
  readOnly = false,
}: Props) {
  const { t, i18n } = useTranslation()
  const direction: TextDirection = i18n.dir() === 'rtl' ? 'rtl' : 'ltr'
  const editorRef = useRef<Editor | null>(null)
  const isReadOnly = disabled || readOnly
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ underline: false }),
      Underline,
      TextAlign.configure({ types: ['heading', 'paragraph', 'tableCell', 'tableHeader'] }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      createTextDirectionExtension(direction),
    ],
    content: value || '<p></p>',
    editable: !isReadOnly,
    editorProps: {
      attributes: {
        class: 'rich-interpretation-content min-h-40 px-3 py-2 text-sm text-slate-800 outline-none',
        dir: direction,
        'aria-label': t('interpreter.templateContent'),
      },
      handlePaste: (_view, event) => {
        const html = event.clipboardData?.getData('text/html')
        if (!html)
          return false

        const cleanedHtml = normalizePastedInterpretationHtml(html)
        if (cleanedHtml)
          editorRef.current?.chain().insertContent(cleanedHtml).run()
        return true
      },
    },
    onUpdate: ({ editor: currentEditor }) => onChange?.(currentEditor.getHTML()),
  }, [direction])

  useEffect(() => {
    editorRef.current = editor
  }, [editor])

  useEffect(() => {
    if (editor && editor.getHTML() !== value)
      editor.commands.setContent(value || '<p></p>', { emitUpdate: false })
  }, [editor, value])

  useEffect(() => {
    editor?.setEditable(!isReadOnly)
  }, [editor, isReadOnly])

  if (!editor)
    return <div className="min-h-40 rounded-lg border border-slate-200 bg-white" aria-busy="true" />

  const inTable = editor.isActive('table')
  const directionAction = (nextDirection: TextDirection) => {
    const nodeType = editor.isActive('heading') ? 'heading' : 'paragraph'
    editor.chain().focus().updateAttributes(nodeType, { dir: nextDirection }).run()
  }

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      {!readOnly && <div
        role="toolbar"
        aria-label={t('interpreter.richEditorToolbar')}
        dir={direction}
        className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50 p-2"
      >
        <ToolButton editor={editor} label={t('interpreter.richParagraph')} onClick={() => editor.chain().focus().setParagraph().run()}>
          <Pilcrow className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richHeading1')} active={editor.isActive('heading', { level: 1 })} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}>
          <Heading1 className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richHeading2')} active={editor.isActive('heading', { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>
          <Heading2 className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richHeading3')} active={editor.isActive('heading', { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>
          <Heading3 className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richBold')} active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
          <Bold className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richItalic')} active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
          <Italic className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richUnderline')} active={editor.isActive('underline')} onClick={() => editor.chain().focus().toggleUnderline().run()}>
          <UnderlineIcon className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richBullets')} active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
          <List className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richNumberedList')} active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
          <ListOrdered className="h-4 w-4" />
        </ToolButton>
        <span className="mx-1 h-5 border-s border-slate-200" aria-hidden="true" />
        <ToolButton editor={editor} label={t('interpreter.richAlignLeft')} onClick={() => editor.chain().focus().setTextAlign('left').run()}>
          <AlignLeft className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richAlignCenter')} onClick={() => editor.chain().focus().setTextAlign('center').run()}>
          <AlignCenter className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richAlignRight')} onClick={() => editor.chain().focus().setTextAlign('right').run()}>
          <AlignRight className="h-4 w-4" />
        </ToolButton>
        <button type="button" aria-label={t('interpreter.richLtr')} title={t('interpreter.richLtr')} disabled={isReadOnly} onClick={() => directionAction('ltr')} className="rich-editor-tool text-xs font-bold">
          LTR
        </button>
        <button type="button" aria-label={t('interpreter.richRtl')} title={t('interpreter.richRtl')} disabled={isReadOnly} onClick={() => directionAction('rtl')} className="rich-editor-tool text-xs font-bold">
          RTL
        </button>
        <span className="mx-1 h-5 border-s border-slate-200" aria-hidden="true" />
        <ToolButton editor={editor} label={t('interpreter.richInsertTable')} disabled={inTable} onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run()}>
          <Table2 className="h-4 w-4" />
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richAddRow')} disabled={!inTable} onClick={() => editor.chain().focus().addRowAfter().run()}>
          <Plus className="h-4 w-4" /><span className="text-[10px]">↕</span>
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richDeleteRow')} disabled={!inTable} onClick={() => editor.chain().focus().deleteRow().run()}>
          <Minus className="h-4 w-4" /><span className="text-[10px]">↕</span>
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richAddColumn')} disabled={!inTable} onClick={() => editor.chain().focus().addColumnAfter().run()}>
          <Plus className="h-4 w-4" /><span className="text-[10px]">↔</span>
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richDeleteColumn')} disabled={!inTable} onClick={() => editor.chain().focus().deleteColumn().run()}>
          <Minus className="h-4 w-4" /><span className="text-[10px]">↔</span>
        </ToolButton>
        <ToolButton editor={editor} label={t('interpreter.richDeleteTable')} disabled={!inTable} onClick={() => editor.chain().focus().deleteTable().run()}>
          <Trash2 className="h-4 w-4" />
        </ToolButton>
      </div>}
      <EditorContent editor={editor} />
    </div>
  )
}

function ToolButton({
  editor,
  label,
  active = false,
  disabled = false,
  children,
  onClick,
}: {
  editor: Editor
  label: string
  active?: boolean
  disabled?: boolean
  children: React.ReactNode
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={disabled || !editor.isEditable}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`rich-editor-tool ${active ? 'is-active' : ''}`}
    >
      {children}
    </button>
  )
}
