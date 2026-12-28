import { createContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { EditorView, lineNumbers, highlightActiveLine, keymap, drawSelection } from '@codemirror/view'
import { EditorState } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { Activity, Copy, Eye, FileText, Pause, Pencil, Play, RefreshCw, Save, Search } from 'lucide-react'
import type { RemoteText } from '../shared/types'
import { message } from './model'
import { Modal } from './Dialogs'
import { bytes } from './Inspector'
import { child } from './FileGrid'
import './remote-editor.css'

type Mode = 'view' | 'edit' | 'tail'
type OpenFile = { id: string; dir: string; name: string; mode: Mode; closed: () => void; saved: () => void }
export const RemoteEditorContext = createContext<(file: OpenFile) => void>(() => {})
// Keep a modified buffer available for copying even if its SSH tab disconnects.
export function RemoteEditorProvider({ children }: { children: ReactNode }) {
  const [file, open] = useState<OpenFile>()
  return (
    <RemoteEditorContext.Provider value={open}>
      {children}
      {file && (
        <RemoteEditor
          file={file}
          close={() => {
            file.closed()
            open(undefined)
          }}
        />
      )}
    </RemoteEditorContext.Provider>
  )
}
const normalized = (text: string) => text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
function RemoteEditor({ file, close }: { file: OpenFile; close: () => void }) {
  const { id, name, dir } = file
  const [mode, change] = useState(file.mode)
  const [source, show] = useState<RemoteText>()
  const [dirty, mark] = useState(false)
  const [saving, saveState] = useState(false)
  const [busy, wait] = useState(true)
  const [error, report] = useState('')
  const [hint, hintAt] = useState('')
  const [paused, pause] = useState(false)
  const [cycle, refresh] = useState(0)
  const [discard, confirm] = useState<'close' | 'reload'>()
  const [needle, find] = useState('')
  const [bottom, stick] = useState(true)
  const editor = useRef<EditorView | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLPreElement>(null)
  const live = mode === 'tail'
  const edit = mode === 'edit'
  const crlf = !!source?.text.includes('\r\n')
  const bom = source?.text.startsWith('\ufeff')
  const mixed = !!source?.text.match(/\r(?!\n)/) || (crlf && /(^|[^\r])\n/.test(source?.text ?? ''))
  useEffect(() => {
    if (live && paused) return
    let disposed = false,
      timer = 0
    async function read() {
      try {
        const data = await window.pier.readRemote(id, dir, name, live)
        if (disposed) return
        report('')
        show((prev) => (prev?.version === data.version ? prev : data))
        if (live) timer = window.setTimeout(read, 2000)
      } catch (e) {
        if (!disposed) {
          report(message(e))
          if (live) pause(true)
        }
      } finally {
        if (!disposed) wait(false)
      }
    }
    void read()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [id, dir, name, live, paused, cycle])
  useLayoutEffect(() => {
    if (live && log.current && bottom) log.current.scrollTop = log.current.scrollHeight
  }, [source, live, bottom])
  useEffect(() => {
    if (!source || !host.current || live || busy) return
    const initial = normalized(source.text)
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initial,
        extensions: [
          lineNumbers(),
          drawSelection(),
          highlightActiveLine(),
          history(),
          EditorView.lineWrapping,
          EditorState.readOnly.of(!edit),
          EditorView.contentAttributes.of({ 'aria-label': '远程文件内容', spellcheck: 'false' }),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) {
              mark(u.state.doc.toString() !== initial)
              hintAt('')
            }
          }),
        ],
      }),
    })
    editor.current = v
    if (edit) v.focus()
    return () => {
      editor.current = null
      v.destroy()
    }
  }, [source, mode, busy])
  useEffect(() => {
    if (!dirty && !saving) return
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = false
    }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [dirty, saving])
  function load(next: Mode) {
    if (saving) return
    if (dirty) {
      confirm('reload')
      return
    }
    confirm(undefined)
    hintAt('')
    report('')
    find('')
    if ((next === 'tail') !== live || !source || next === mode) {
      show(undefined)
      wait(true)
      pause(false)
      stick(true)
      refresh((n) => n + 1)
    }
    change(next)
  }
  function requestClose() {
    if (!saving) {
      if (dirty) confirm('close')
      else close()
    }
  }
  function getText() {
    return editor.current?.state.doc.toString() ?? source?.text ?? ''
  }
  async function save() {
    if (!edit || !source || !dirty || saving || mixed) return
    saveState(true)
    report('')
    hintAt('')
    confirm(undefined)
    const doc = getText()
    const text = (bom ? '\ufeff' : '') + (crlf ? doc.replace(/\n/g, '\r\n') : doc)
    try {
      const result = await window.pier.saveRemote(id, dir, name, text, source.version)
      show(result)
      mark(false)
      hintAt('已保存到服务器')
      file.saved()
    } catch (e) {
      report(message(e))
    } finally {
      saveState(false)
    }
  }
  function next() {
    const v = editor.current
    if (!v || !needle) return
    const text = v.state.doc.toString()
    let at = text.indexOf(needle, v.state.selection.main.to)
    if (at < 0) at = text.indexOf(needle)
    hintAt(at < 0 ? '未找到匹配项' : '')
    if (at >= 0) {
      v.dispatch({ selection: { anchor: at, head: at + needle.length }, scrollIntoView: true })
      v.focus()
    }
  }
  return (
    <Modal
      title={(edit ? '编辑文件' : live ? '实时追踪' : '查看文件') + (dirty ? ' · 未保存' : '')}
      wide
      busy={saving}
      close={requestClose}
    >
      <section
        className="remote-editor"
        onKeyDownCapture={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            e.stopPropagation()
            void save()
          }
        }}
      >
        <div className="remote-caption">
          <FileText />
          <bdi title={child(dir, name)}>{child(dir, name)}</bdi>
          <span className="grow" />
          {source && (
            <small>
              {bytes(source.size)}　UTF-8 {bom ? 'BOM' : ''}　{live ? '' : crlf ? 'CRLF' : 'LF'}
            </small>
          )}
        </div>
        <div className="remote-options">
          <button
            disabled={saving || dirty}
            className={mode === 'view' ? 'picked' : ''}
            onClick={() => load('view')}
          >
            <Eye />
            查看
          </button>
          <button
            disabled={saving || dirty || !!(source && source.size > 2097152)}
            className={edit ? 'picked' : ''}
            onClick={() => load('edit')}
          >
            <Pencil />
            编辑
          </button>
          <button disabled={saving || dirty} className={live ? 'picked' : ''} onClick={() => load('tail')}>
            <Activity />
            实时追踪
          </button>
          <button title="重新加载文件" disabled={saving || busy} onClick={() => load(mode)}>
            <RefreshCw />
          </button>
          <div className="grow" />
          {live ? (
            <>
              <button aria-pressed={bottom} className={bottom ? 'picked' : ''} onClick={() => stick(!bottom)}>
                跟随末尾
              </button>
              <button onClick={() => pause(!paused)}>
                {paused ? (
                  <>
                    <Play />
                    继续
                  </>
                ) : (
                  <>
                    <Pause />
                    暂停
                  </>
                )}
              </button>
            </>
          ) : (
            <form
              className="remote-find"
              onSubmit={(e) => {
                e.preventDefault()
                next()
              }}
            >
              <input placeholder="查找文件内容" value={needle} onChange={(e) => find(e.target.value)} />
              <button title="查找下一处">
                <Search />
              </button>
            </form>
          )}
          <button
            title="复制全部内容"
            disabled={!source}
            onClick={() =>
              navigator.clipboard
                .writeText(getText())
                .then(() => hintAt('已复制'))
                .catch((e) => report(message(e)))
            }
          >
            <Copy />
          </button>
        </div>
        {busy ? (
          <div className="remote-message">正在读取文件…</div>
        ) : !source ? (
          <div className="remote-message">无法读取文件</div>
        ) : live ? (
          <pre className="remote-log" ref={log}>
            {source.text || '等待日志写入…'}
          </pre>
        ) : (
          <div className="editor remote-content" ref={host} inert={saving} />
        )}
        {edit && mixed && (
          <div className="design-warn">检测到混合换行或单独 CR，为避免格式变化，请下载后处理。</div>
        )}
        {error && <div className="remote-error">{error}</div>}
        {discard ? (
          <footer>
            <span>草稿尚未保存，确认放弃更改？</span>
            <div className="grow" />
            <button onClick={() => confirm(undefined)}>继续编辑</button>
            <button
              className="primary danger-confirm"
              onClick={() => {
                if (discard === 'close') close()
                else {
                  mark(false)
                  confirm(undefined)
                  report('')
                  show(undefined)
                  wait(true)
                  refresh((n) => n + 1)
                }
              }}
            >
              放弃更改
            </button>
          </footer>
        ) : (
          <footer>
            <span>
              {hint ||
                (live
                  ? (paused ? '已暂停' : '每 2 秒刷新') + ' · 最近 64 KiB · 只读'
                  : edit
                    ? '保存前核对远程版本，写入后替换原文件'
                    : '只读预览')}
            </span>
            <div className="grow" />
            <button className="outline" disabled={saving} onClick={requestClose}>
              关闭文件
            </button>
            {edit && (
              <button className="primary" disabled={!dirty || saving || mixed} onClick={save}>
                <Save />
                {saving ? '正在保存…' : '保存文件'} <small>Ctrl S</small>
              </button>
            )}
          </footer>
        )}
      </section>
    </Modal>
  )
}
