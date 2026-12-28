import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Check, Palette, PanelsTopLeft, RefreshCw, RotateCcw, TableProperties } from 'lucide-react'
import { Modal } from './Dialogs'
import { pageSizes, tableDefaults, type TableDefaults } from './model'
import { UpdatePanel, type UpdaterController } from './Updater'

const themes = [
  { id: 'dark', title: '经典深色', light: false },
  { id: 'ocean', title: '深海蓝', light: false },
  { id: 'pine', title: '松林绿', light: false },
  { id: 'light', title: '经典浅色', light: true },
  { id: 'sand', title: '暖沙', light: true },
  { id: 'ice', title: '冰川蓝', light: true },
]
function initialTheme() {
  return themes.find((t) => t.id === localStorage.theme) ?? themes[0]
}
function preference(key: string, fallback: number, min: number, max: number) {
  const value = Number(localStorage.getItem(key))
  return value >= min && value <= max ? value : fallback
}
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)))
type Edge = 'left' | 'right'
function Divider({
  edge,
  value,
  min,
  max,
  change,
}: {
  edge: Edge
  value: number
  min: number
  max: number
  change: (v: number) => void
}) {
  const start = useRef<{ x: number; width: number } | undefined>(undefined)
  const direction = edge === 'left' ? 1 : -1
  const label = edge === 'left' ? '左侧栏宽度' : '右侧栏宽度'
  return (
    <div
      className={'panel-divider divider-' + edge}
      tabIndex={0}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      title={label + ' · 拖动调整，双击复位'}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        start.current = { x: e.clientX, width: value }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!start.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        change(clamp(start.current.width + (e.clientX - start.current.x) * direction, min, max))
      }}
      onLostPointerCapture={() => {
        start.current = undefined
      }}
      onDoubleClick={() => change(0)}
      onKeyDown={(e) => {
        if (e.key === 'Home') change(0)
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
          change(clamp(value + (e.key === 'ArrowLeft' ? -10 : 10) * direction, min, max))
        else return
        e.preventDefault()
      }}
    />
  )
}

export function usePreferences(side: boolean) {
  const [theme, setTheme] = useState(initialTheme)
  const [wrap, setWrap] = useState(localStorage.tabLayout === 'wrap')
  const [defaults, setDefaults] = useState<TableDefaults>(() => ({
    limit: pageSizes.includes(Number(localStorage.tableLimit))
      ? Number(localStorage.tableLimit)
      : tableDefaults.limit,
    desc: localStorage.keyOrder !== 'asc',
  }))
  const [viewport, resize] = useState(window.innerWidth)
  const [widths, save] = useState(() => ({
    left: preference('leftWidth', 0, 210, 560),
    right: preference('rightWidth', 0, 204, 560),
  }))
  useEffect(() => {
    const update = () => resize(window.innerWidth)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  useLayoutEffect(() => {
    localStorage.theme = theme.id
    localStorage[theme.light ? 'lastLight' : 'lastDark'] = theme.id
    document.documentElement.style.colorScheme = theme.light ? 'light' : 'dark'
  }, [theme])
  useLayoutEffect(() => {
    localStorage.tabLayout = wrap ? 'wrap' : 'single'
    localStorage.tableLimit = String(defaults.limit)
    localStorage.keyOrder = defaults.desc ? 'desc' : 'asc'
  }, [wrap, defaults])
  useEffect(() => {
    localStorage.leftWidth = String(widths.left)
    localStorage.rightWidth = String(widths.right)
  }, [widths])
  // Keep enough room for the query toolbar even when both panels are open.
  const available = Math.max(414, viewport - 530)
  const left = clamp(
    widths.left || (viewport <= 1180 ? 212 : Math.min(306, viewport * 0.19)),
    210,
    Math.min(560, available - 204),
  )
  const rightMax = Math.min(560, available - (side ? left : 0))
  const right = clamp(
    widths.right || (viewport <= 1180 ? 220 : Math.min(338, viewport * 0.19)),
    204,
    rightMax,
  )
  const leftMax = Math.min(560, available - right)
  function changeWidth(edge: Edge, value: number) {
    save((old) => ({ ...old, [edge]: value }))
  }
  function switchTheme() {
    const previous = localStorage.getItem(theme.light ? 'lastDark' : 'lastLight')
    setTheme(
      themes.find((t) => t.id === previous && t.light !== theme.light) ??
        themes.find((t) => t.light !== theme.light)!,
    )
  }
  const style = { '--width': left + 'px', '--right-width': right + 'px' } as CSSProperties
  return {
    theme,
    setTheme,
    switchTheme,
    wrap,
    changeLayout: () => setWrap(!wrap),
    defaults,
    setDefaults,
    style,
    left,
    right,
    reset: () => save({ left: 0, right: 0 }),
    leftHandle: (
      <Divider edge="left" min={210} max={leftMax} value={left} change={(n) => changeWidth('left', n)} />
    ),
    rightHandle: (
      <Divider edge="right" min={204} max={rightMax} value={right} change={(n) => changeWidth('right', n)} />
    ),
  }
}

export function Settings({
  prefs,
  updater,
  close,
}: {
  prefs: ReturnType<typeof usePreferences>
  updater: UpdaterController
  close: () => void
}) {
  const { theme, setTheme, defaults, setDefaults, wrap, changeLayout } = prefs
  return (
    <Modal title="设置" close={close}>
      <div className="preferences">
        <h3>
          <Palette />
          界面主题
        </h3>
        <div className="themes">
          {themes.map((t) => (
            <button key={t.id} onClick={() => setTheme(t)} aria-pressed={theme === t}>
              <span className={'swatch ' + (t.light ? 'light' : '')} data-theme={t.id}>
                <i />
                <b />
                <b />
                <b />
              </span>
              <span>
                {t.title}
                {t.id === theme.id && <Check size={14} />}
              </span>
            </button>
          ))}
        </div>
        <h3>
          <PanelsTopLeft />
          工作区
        </h3>
        <div className="setting-row">
          <span>顶部标签</span>
          <div className="segments">
            {['单行滚动', '多行显示'].map((s, i) => (
              <button
                key={s}
                className={!!i === wrap ? 'chosen' : ''}
                onClick={() => {
                  if (!!i !== wrap) changeLayout()
                }}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
        <div className="setting-row">
          <span>
            侧栏宽度
            <small>
              左侧 {prefs.left} px　右侧 {prefs.right} px
            </small>
          </span>
          <button className="outline" onClick={prefs.reset}>
            <RotateCcw size={14} />
            恢复默认宽度
          </button>
        </div>
        <h3>
          <TableProperties />
          打开数据表
        </h3>
        <div className="two">
          <label>
            默认行数
            <select
              value={defaults.limit}
              onChange={(e) => setDefaults({ ...defaults, limit: Number(e.target.value) })}
            >
              {pageSizes.map((n) => (
                <option value={n} key={n}>
                  {n} 行
                </option>
              ))}
            </select>
          </label>
          <label>
            主键排序
            <select
              value={defaults.desc ? 'desc' : 'asc'}
              onChange={(e) => setDefaults({ ...defaults, desc: e.target.value === 'desc' })}
            >
              <option value="desc">倒序 · DESC</option>
              <option value="asc">正序 · ASC</option>
            </select>
          </label>
        </div>
        <p>单击表名浏览数据，双击生成 SQL 并运行。无主键时只限制行数。</p>
        <h3>
          <RefreshCw />
          软件更新
        </h3>
        <UpdatePanel updater={updater} compact />
      </div>
      <footer>
        <span>设置自动保存在本机</span>
        <div className="grow" />
        <button className="primary" onClick={close}>
          完成
        </button>
      </footer>
    </Modal>
  )
}
