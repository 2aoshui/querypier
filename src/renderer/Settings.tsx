import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import {
  Check,
  Minus,
  Palette,
  PanelsTopLeft,
  Plus,
  RefreshCw,
  RotateCcw,
  TableProperties,
  Type,
} from 'lucide-react'
import { Modal } from './Dialogs'
import { pageSizes, tableDefaults, type TableDefaults } from './model'
import { UpdatePanel, type UpdaterController } from './Updater'

export type Density = 'compact' | 'comfortable' | 'spacious'
export type FontArea = 'editor' | 'table' | 'sidebar' | 'terminal' | 'ui'
export type FontSettings = Record<FontArea, number>

const themes = [
  { id: 'dark', title: 'IDEA 深邃', note: 'JetBrains New UI Dark 风格，中性炭灰护眼', light: false },
  { id: 'darcula', title: 'Darcula 暖灰', note: '经典 IDEA Darcula 暖灰，久看无蓝光疲劳', light: false },
  { id: 'onedark', title: 'One Dark', note: 'VS Code 经典低饱和深灰，柔和耐看', light: false },
  { id: 'dimmed', title: '柔暗护眼', note: 'GitHub Dark Dimmed 柔对比夜间色调', light: false },
  { id: 'ocean', title: '夜幕蓝灰', note: 'Tokyo Night 柔和蓝灰，去刺眼高饱和蓝', light: false },
  { id: 'pine', title: '森林护眼', note: 'Everforest 暖灰绿调，专为长时间阅读设计', light: false },
  { id: 'light', title: '经典浅色', note: '清爽纯白浅色', light: true },
  { id: 'sand', title: '暖沙', note: '柔和米纸暖色调', light: true },
  { id: 'ice', title: '冰川蓝', note: '淡雅浅蓝办公风格', light: true },
]

export const densities: { id: Density; label: string; hint: string }[] = [
  { id: 'compact', label: '紧凑', hint: '更小的行高与间距，同屏显示更多内容' },
  { id: 'comfortable', label: '适中', hint: '默认平衡间距，兼顾信息量与阅读体验' },
  { id: 'spacious', label: '宽松', hint: '更充裕的留白与行距，视觉更舒展' },
]

export const fontSpecs: {
  key: FontArea
  label: string
  hint: string
  defaultValue: number
  min: number
  max: number
}[] = [
  {
    key: 'editor',
    label: 'SQL / 代码编辑器',
    hint: 'SQL、Redis、ES 查询，DDL 预览与远程文件',
    defaultValue: 15,
    min: 11,
    max: 26,
  },
  {
    key: 'table',
    label: '数据表格',
    hint: '查询结果、数据表浏览、表结构与 SFTP 列表',
    defaultValue: 13,
    min: 11,
    max: 22,
  },
  {
    key: 'sidebar',
    label: '侧边栏与详情',
    hint: '左侧连接树、表/字段注释、右侧详情面板',
    defaultValue: 13,
    min: 11,
    max: 18,
  },
  {
    key: 'terminal',
    label: 'SSH 终端',
    hint: '终端输出与底部快捷命令栏',
    defaultValue: 14,
    min: 10,
    max: 26,
  },
  {
    key: 'ui',
    label: '界面文字',
    hint: '顶部标签、工具栏、菜单与弹窗',
    defaultValue: 13,
    min: 11,
    max: 18,
  },
]

export const defaultFonts: FontSettings = {
  editor: 15,
  table: 13,
  sidebar: 13,
  terminal: 14,
  ui: 13,
}

function initialTheme() {
  return themes.find((t) => t.id === localStorage.theme) ?? themes[0]
}
function initialDensity(): Density {
  const saved = localStorage.getItem('density')
  return saved === 'compact' || saved === 'comfortable' || saved === 'spacious' ? saved : 'comfortable'
}
function initialFonts(): FontSettings {
  try {
    const raw = JSON.parse(localStorage.getItem('fontSizes') || '{}') as Partial<Record<FontArea, unknown>>
    const next = { ...defaultFonts }
    for (const spec of fontSpecs) {
      const value = Number(raw?.[spec.key])
      if (Number.isFinite(value)) next[spec.key] = clamp(value, spec.min, spec.max)
    }
    return next
  } catch {
    return { ...defaultFonts }
  }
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
  commit,
}: {
  edge: Edge
  value: number
  min: number
  max: number
  change: (v: number) => void
  commit: (v: number) => void
}) {
  const start = useRef<{ x: number; width: number } | undefined>(undefined)
  const latest = useRef<number | undefined>(undefined)
  const direction = edge === 'left' ? 1 : -1
  const label = edge === 'left' ? '左侧栏宽度' : '右侧栏宽度'
  const finish = () => {
    if (latest.current !== undefined) {
      commit(latest.current)
      latest.current = undefined
    }
    start.current = undefined
  }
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
        latest.current = undefined
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!start.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        const next = clamp(start.current.width + (e.clientX - start.current.x) * direction, min, max)
        latest.current = next
        change(next)
      }}
      onPointerUp={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => {
        change(0)
        commit(0)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Home') {
          change(0)
          commit(0)
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const next = clamp(value + (e.key === 'ArrowLeft' ? -10 : 10) * direction, min, max)
          change(next)
          commit(next)
        } else return
        e.preventDefault()
      }}
    />
  )
}

export function usePreferences(side: boolean) {
  const [theme, setTheme] = useState(initialTheme)
  const [density, setDensity] = useState<Density>(initialDensity)
  const [fonts, setFonts] = useState<FontSettings>(initialFonts)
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
    localStorage.density = density
    localStorage.fontSizes = JSON.stringify(fonts)
    const root = document.documentElement
    root.dataset.density = density
    root.style.setProperty('--font-ui', fonts.ui + 'px')
    root.style.setProperty('--font-sidebar', fonts.sidebar + 'px')
    root.style.setProperty('--font-editor', fonts.editor + 'px')
    root.style.setProperty('--font-table', fonts.table + 'px')
    root.style.setProperty('--font-terminal', fonts.terminal + 'px')
  }, [density, fonts])
  useLayoutEffect(() => {
    localStorage.tabLayout = wrap ? 'wrap' : 'single'
    localStorage.tableLimit = String(defaults.limit)
    localStorage.keyOrder = defaults.desc ? 'desc' : 'asc'
  }, [wrap, defaults])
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
  function commitWidth(edge: Edge, value: number) {
    localStorage[edge === 'left' ? 'leftWidth' : 'rightWidth'] = String(value)
  }
  function setFont(area: FontArea, value: number) {
    const spec = fontSpecs.find((s) => s.key === area)
    if (!spec) return
    const next = clamp(value, spec.min, spec.max)
    setFonts((old) => (old[area] === next ? old : { ...old, [area]: next }))
  }
  function resetFonts() {
    setFonts({ ...defaultFonts })
  }
  function switchTheme() {
    const previous = localStorage.getItem(theme.light ? 'lastDark' : 'lastLight')
    setTheme(
      themes.find((t) => t.id === previous && t.light !== theme.light) ??
        themes.find((t) => t.light !== theme.light)!,
    )
  }
  const style = {
    '--width': left + 'px',
    '--right-width': right + 'px',
    '--font-ui': fonts.ui + 'px',
    '--font-sidebar': fonts.sidebar + 'px',
    '--font-editor': fonts.editor + 'px',
    '--font-table': fonts.table + 'px',
    '--font-terminal': fonts.terminal + 'px',
  } as CSSProperties
  return {
    theme,
    setTheme,
    switchTheme,
    density,
    setDensity,
    fonts,
    setFont,
    resetFonts,
    wrap,
    changeLayout: () => setWrap(!wrap),
    defaults,
    setDefaults,
    style,
    left,
    right,
    reset: () => {
      save({ left: 0, right: 0 })
      localStorage.leftWidth = '0'
      localStorage.rightWidth = '0'
    },
    leftHandle: (
      <Divider
        edge="left"
        min={210}
        max={leftMax}
        value={left}
        change={(n) => changeWidth('left', n)}
        commit={(n) => commitWidth('left', n)}
      />
    ),
    rightHandle: (
      <Divider
        edge="right"
        min={204}
        max={rightMax}
        value={right}
        change={(n) => changeWidth('right', n)}
        commit={(n) => commitWidth('right', n)}
      />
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
  const { theme, setTheme, density, setDensity, fonts, setFont, resetFonts, defaults, setDefaults, wrap, changeLayout } =
    prefs
  const activeDensity = densities.find((d) => d.id === density) ?? densities[1]
  const fontsModified = fontSpecs.some((s) => fonts[s.key] !== s.defaultValue)
  return (
    <Modal title="设置" close={close}>
      <div className="preferences">
        <h3>
          <Palette />
          界面主题
        </h3>
        <div className="theme-group-label">深色主题 · {theme.light ? '低疲劳护眼夜间调色' : theme.note}</div>
        <div className="themes">
          {themes
            .filter((t) => !t.light)
            .map((t) => (
              <button
                key={t.id}
                data-theme-id={t.id}
                title={t.note}
                onClick={() => setTheme(t)}
                aria-pressed={theme.id === t.id}
              >
                <span className="swatch" data-theme={t.id}>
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
        <div className="theme-group-label">浅色主题{theme.light ? ' · ' + theme.note : ''}</div>
        <div className="themes">
          {themes
            .filter((t) => t.light)
            .map((t) => (
              <button
                key={t.id}
                data-theme-id={t.id}
                title={t.note}
                onClick={() => setTheme(t)}
                aria-pressed={theme.id === t.id}
              >
                <span className="swatch light" data-theme={t.id}>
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
        <div className="setting-row density-row">
          <span>
            排版密度
            <small>{activeDensity.hint}</small>
          </span>
          <div className="segments">
            {densities.map((d) => (
              <button
                key={d.id}
                className={density === d.id ? 'chosen' : ''}
                aria-pressed={density === d.id}
                onClick={() => setDensity(d.id)}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>
        <h3 className="pref-section-head">
          <span>
            <Type />
            字体大小
          </span>
          <button
            className="outline mini-reset"
            disabled={!fontsModified}
            onClick={resetFonts}
            title="恢复全部默认字号"
          >
            <RotateCcw size={13} />
            恢复默认
          </button>
        </h3>
        <div className="font-controls">
          {fontSpecs.map((spec) => {
            const value = fonts[spec.key]
            return (
              <div className="font-row" key={spec.key}>
                <div className="font-label">
                  <b>{spec.label}</b>
                  <small>{spec.hint}</small>
                </div>
                <div className="font-stepper">
                  <button
                    type="button"
                    className="icon"
                    title="减小字号"
                    aria-label={'减小' + spec.label + '字号'}
                    disabled={value <= spec.min}
                    onClick={() => setFont(spec.key, value - 1)}
                  >
                    <Minus size={13} />
                  </button>
                  <input
                    type="range"
                    min={spec.min}
                    max={spec.max}
                    step={1}
                    value={value}
                    aria-label={spec.label + '字号'}
                    onChange={(e) => setFont(spec.key, Number(e.target.value))}
                  />
                  <button
                    type="button"
                    className="icon"
                    title="增大字号"
                    aria-label={'增大' + spec.label + '字号'}
                    disabled={value >= spec.max}
                    onClick={() => setFont(spec.key, value + 1)}
                  >
                    <Plus size={13} />
                  </button>
                  <button
                    type="button"
                    className={'font-value' + (value !== spec.defaultValue ? ' custom' : '')}
                    title={'点击恢复默认 (' + spec.defaultValue + 'px)'}
                    onClick={() => setFont(spec.key, spec.defaultValue)}
                  >
                    {value}px
                  </button>
                </div>
              </div>
            )
          })}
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
