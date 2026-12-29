import { useEffect, useRef } from 'react'
import { Compartment, EditorState, Prec, type Text } from '@codemirror/state'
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
  changed,
  active,
  appearance,
}: {
  tab: Tab
  objects: DbObject[]
  editor: React.RefObject<EditorView | null>
  run: () => void
  save: () => void
  changed: (doc: Text, initial: boolean) => void
  active: boolean
  appearance?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const actions = useRef({ run, save, changed })
  actions.current = { run, save, changed }
  const language = useRef(new Compartment())
  useEffect(() => {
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
          language.current.of(tab.profile.kind === 'es' ? json() : []),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) actions.current.changed(update.state.doc, false)
          }),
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
    actions.current.changed(view.state.doc, true)
    return () => {
      view.destroy()
      editor.current = null
    }
  }, [tab.id])
  useEffect(() => {
    if (!active || !isSql(tab.profile)) return
    const schema = Object.fromEntries(objects.map((o) => [o.name, o.columns?.map((c) => c.name) || []]))
    editor.current?.dispatch({
      effects: language.current.reconfigure(
        sql({
          dialect: tab.profile.kind === 'mysql' ? MySQL : SQLite,
          schema,
          upperCaseKeywords: true,
        }),
      ),
    })
  }, [active, objects, tab.id, tab.profile.kind])
  useEffect(() => {
    if (active) editor.current?.requestMeasure()
  }, [active, appearance])
  return <div className="editor" ref={root} />
}
