import { useEffect, useRef } from 'react'
import { EditorState, Prec } from '@codemirror/state'
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  lineNumbers,
  keymap,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
} from '@codemirror/autocomplete'
import { tags as t } from '@lezer/highlight'
import { sql, MySQL, SQLite } from '@codemirror/lang-sql'
import { json } from '@codemirror/lang-json'
import type { DbObject } from '../shared/types'
import type { Tab } from './model'
import { isSql } from './model'

const colors = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--keyword)', fontWeight: '600' },
  { tag: [t.number, t.bool, t.null], color: 'var(--number)' },
  { tag: [t.operator, t.punctuation], color: 'var(--muted)' },
  { tag: t.string, color: 'var(--green)' },
  { tag: t.comment, color: 'var(--muted)', fontStyle: 'italic' },
  {
    tag: [t.typeName, t.special(t.name), t.propertyName, t.standard(t.name), t.function(t.name)],
    color: 'var(--blue)',
  },
])
export function Editor({
  tab,
  objects,
  editor,
  run,
  save,
  active,
}: {
  tab: Tab
  objects: DbObject[]
  editor: React.RefObject<EditorView | null>
  run: () => void
  save: () => void
  active: boolean
}) {
  const root = useRef<HTMLDivElement>(null)
  const actions = useRef({ run, save })
  actions.current = { run, save }
  useEffect(() => {
    const schema = Object.fromEntries(objects.map((o) => [o.name, o.columns?.map((c) => c.name) || []]))
    const language = isSql(tab.profile)
      ? sql({ dialect: tab.profile.kind === 'mysql' ? MySQL : SQLite, schema, upperCaseKeywords: true })
      : tab.profile.kind === 'es'
        ? json()
        : []
    const view = new EditorView({
      parent: root.current!,
      state: EditorState.create({
        doc: tab.code,
        extensions: [
          lineNumbers(),
          drawSelection(),
          history(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          bracketMatching(),
          closeBrackets(),
          autocompletion(),
          language,
          syntaxHighlighting(colors),
          EditorView.contentAttributes.of({ 'aria-label': '查询编辑器', spellcheck: 'false' }),
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-Enter',
                run: () => {
                  actions.current.run()
                  return true
                },
              },
              {
                key: 'Mod-s',
                run: () => {
                  actions.current.save()
                  return true
                },
              },
            ]),
          ),
          keymap.of([
            ...closeBracketsKeymap,
            ...completionKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
        ],
      }),
    })
    editor.current = view
    return () => {
      view.destroy()
      editor.current = null
    }
  }, [tab.id])
  useEffect(() => {
    if (active) editor.current?.requestMeasure()
  }, [active])
  return <div className="editor" ref={root} />
}
