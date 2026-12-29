import { memo, useMemo, useRef, useState, useEffect, type MouseEvent } from 'react'
import {
  ArrowDown,
  ArrowUp,
  File,
  FileCode,
  FileText,
  FileArchive,
  Folder,
  Link,
  Download,
  Upload,
  MoreHorizontal,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  LoaderCircle,
} from 'lucide-react'
import type { RemoteFile } from '../shared/types'
import { textCollator } from '../shared/sort'
import { bytes } from './Inspector'
import { useVirtualRows } from './useVirtualRows'

export const child = (directory: string, name: string) => (directory === '/' ? '' : directory) + '/' + name
export const parent = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/'
export const kind = { directory: '文件夹', link: '链接', file: '文件', special: '特殊文件' }
export function permission(file: RemoteFile) {
  if (file.mode == null) return '—'
  const mode = file.mode
  const bits = Array.from('rwxrwxrwx').map((c, i) => (mode & (1 << (8 - i)) ? c : '-'))
  for (const [index, flag, symbol] of [
    [2, 0o4000, 's'],
    [5, 0o2000, 's'],
    [8, 0o1000, 't'],
  ] as const) {
    if (mode & flag) bits[index] = bits[index] === 'x' ? symbol : symbol.toUpperCase()
  }
  return { directory: 'd', file: '-', link: 'l', special: '?' }[file.type] + bits.join('')
}
function fileIcon(file: RemoteFile) {
  if (file.type === 'directory') return <Folder size={14} className="dir-icon" />
  if (file.type === 'link') return <Link size={14} />
  const ext = file.name.toLowerCase().split('.').pop() || ''
  if (['sh', 'js', 'ts', 'py', 'sql', 'json', 'toml', 'yml', 'yaml', 'xml', 'conf', 'go'].includes(ext))
    return <FileCode size={14} className="code-icon" />
  if (['zip', 'gz', 'rar', 'tar', 'xz', '7z'].includes(ext))
    return <FileArchive size={14} className="archive-icon" />
  if (['log', 'md', 'txt', 'csv'].includes(ext)) return <FileText size={14} />
  return <File size={14} />
}
interface Props {
  preview?: (name: string) => void
  local?: boolean
  compact?: boolean
  files: RemoteFile[]
  filter: string
  busy: boolean
  checked: string[]
  select: (names: string[]) => void
  visit: (file: RemoteFile) => void
  transfer: (name: string) => void
  context?: (e: MouseEvent, file?: RemoteFile) => void
}
export const FileGrid = memo(function FileGrid({
  preview,
  files,
  local,
  compact,
  filter,
  busy,
  checked,
  select,
  visit,
  transfer,
  context,
}: Props) {
  const [sort, order] = useState<keyof RemoteFile>('name')
  const [desc, reverse] = useState(false)
  const master = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => {
    const needle = filter.toLowerCase()
    const filtered = needle ? files.filter((f) => f.name.toLowerCase().includes(needle)) : [...files]
    return filtered.sort((a, b) => {
      const folders = Number(b.type === 'directory') - Number(a.type === 'directory')
      const cmp =
        sort === 'name' || sort === 'type'
          ? textCollator.compare(a[sort], b[sort])
          : (a[sort] || 0) - (b[sort] || 0)
      return folders || (desc ? -cmp : cmp) || textCollator.compare(a.name, b.name)
    })
  }, [files, filter, sort, desc])
  const win = useVirtualRows(scroller, rows.length, 32, 100, 14)
  const available = useMemo(() => rows.filter((f) => f.type === 'file').map((f) => f.name), [rows])
  const selected = useMemo(() => new Set(checked), [checked])
  const all = !!available.length && available.every((name) => selected.has(name))
  useEffect(() => {
    if (master.current) master.current.indeterminate = !!checked.length && !all
  }, [checked, all])
  function check(name: string) {
    select(selected.has(name) ? checked.filter((v) => v !== name) : [...checked, name])
  }
  const cols: [keyof RemoteFile, string][] = [
    ['name', '名称'],
    ['size', '大小'],
    ['mtime', '修改时间'],
    ['type', '类型'],
    ['mode', '权限'],
  ]
  return (
    <div
      ref={scroller}
      className={'ssh-list' + (local ? ' local-grid' : ' remote-grid') + (compact ? ' compact-grid' : '')}
      onContextMenu={(e) => context?.(e)}
    >
      <div className="sftp-row sftp-head">
        <input
          type="checkbox"
          ref={master}
          aria-label={local ? '全选本地文件' : '全选远程文件'}
          checked={all}
          disabled={busy || !available.length}
          onChange={() => select(all ? [] : available)}
        />
        {cols.map(([key, label]) => (
          <button
            key={key}
            className={'fc-' + key}
            onClick={() => {
              order(key)
              reverse(sort === key ? !desc : false)
            }}
          >
            {label}
            {sort === key && (desc ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
          </button>
        ))}
        <span />
      </div>
      {win.topPad > 0 && <div aria-hidden="true" style={{ height: win.topPad }} />}
      {rows.slice(win.start, win.end).map((f) => {
        const rowChecked = selected.has(f.name)
        return (
          <div
            key={f.name}
            className={'sftp-row' + (rowChecked ? ' picked-file' : '')}
            onContextMenu={(e) => {
              e.stopPropagation()
              context?.(e, f)
            }}
          >
            {f.type === 'file' ? (
              <input
                type="checkbox"
                disabled={busy}
                aria-label={'选择 ' + f.name}
                checked={rowChecked}
                onChange={() => check(f.name)}
              />
            ) : (
              <span />
            )}
            <button
              className="fc-name"
              onDoubleClick={() => {
                if (f.type === 'file') preview?.(f.name)
              }}
              title={f.name}
              disabled={busy}
              onClick={() => (f.type === 'directory' ? visit(f) : f.type === 'file' && check(f.name))}
            >
              {fileIcon(f)}
              <bdi>{f.name}</bdi>
            </button>
            <span className="fc-size">{f.type === 'directory' ? '—' : bytes(f.size)}</span>
            <span className="fc-mtime">
              {f.mtime ? new Date(f.mtime * 1000).toLocaleString('sv-SE') : '—'}
            </span>
            <span className="fc-type">{kind[f.type]}</span>
            <span className="fc-mode" title={f.mode != null ? (f.mode & 0o7777).toString(8) : ''}>
              {permission(f)}
            </span>
            <span className="file-actions">
              {f.type === 'file' && (
                <button
                  disabled={busy}
                  title={local ? '上传此文件' : '下载此文件'}
                  aria-label={local ? '上传此文件' : '下载此文件'}
                  onClick={() => transfer(f.name)}
                >
                  {local ? <Upload size={13} /> : <Download size={13} />}
                </button>
              )}
              {context && (
                <button disabled={busy} title="文件操作" onClick={(e) => context(e, f)}>
                  <MoreHorizontal size={14} />
                </button>
              )}
            </span>
          </div>
        )
      })}
      {win.bottomPad > 0 && <div aria-hidden="true" style={{ height: win.bottomPad }} />}
      {!rows.length && <div className="ssh-file-status">{filter ? '没有匹配的文件' : '空目录'}</div>}
    </div>
  )
})

export type Branches = Map<string, RemoteFile[]>
interface TreeProps {
  current: string
  branches: Branches
  expanded: Set<string>
  busy: boolean
  loading: string
  toggle: (path: string) => void
  visit: (path: string) => void
  context: (e: MouseEvent, parent: string, file?: RemoteFile) => void
}
export function FolderTree({
  current,
  branches,
  expanded,
  busy,
  loading,
  toggle,
  visit,
  context,
}: TreeProps) {
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const line = scroll.current?.querySelector('.current-dir button:last-child')
    line?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current, branches, expanded])
  function render(path: string, depth: number, file?: RemoteFile): React.ReactNode {
    const open = expanded.has(path)
    const children = branches.get(path)
    const leaf = children && !children.length
    const name = file?.name || path.split('/').at(-1) || '/'
    const contains = path === '/' ? current !== '/' : current.startsWith(path + '/')
    const next = contains ? current.slice(path === '/' ? 1 : path.length + 1).split('/')[0] : ''
    return (
      <div key={path}>
        <div
          className={'dir-line' + (current === path ? ' current-dir' : '')}
          style={{ paddingLeft: 4 + depth * 12 }}
          onContextMenu={(e) => context(e, path, file)}
        >
          <button
            title={open ? '收起目录' : '展开目录'}
            aria-label={(open ? '收起 ' : '展开 ') + path}
            disabled={busy || !!leaf}
            onClick={() => toggle(path)}
          >
            {loading === path ? (
              <LoaderCircle size={12} className="spin" />
            ) : leaf ? (
              <span />
            ) : open ? (
              <ChevronDown size={12} />
            ) : (
              <ChevronRight size={12} />
            )}
          </button>
          <button title={path} disabled={busy} onClick={() => visit(path)}>
            {open ? <FolderOpen size={13} /> : <Folder size={13} />}
            <bdi>{name}</bdi>
          </button>
        </div>
        {open && depth < 90 && (
          <>
            {next && !children?.some((f) => f.name === next) && render(child(path, next), depth + 1)}
            {children?.map((f) => render(child(path, f.name), depth + 1, f))}
          </>
        )}
      </div>
    )
  }
  return (
    <div className="dir-tree">
      <div className="dir-heading">目录树</div>
      <div className="dir-scroll" ref={scroll}>
        {render('/', 0)}
      </div>
    </div>
  )
}
