import { Children, useLayoutEffect, useState, useRef, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, ChevronDown, Rows3, Rows2, Check, Pin } from 'lucide-react'
import type { Tab } from './model'
type Props = {
  tabs: Tab[]
  active: string
  select: (id: string) => void
  children: ReactNode
  tools: ReactNode
  wrap: boolean
  toggle: () => void
}

export function TabStrip({ tabs, active, select, children, tools, wrap, toggle }: Props) {
  const root = useRef<HTMLElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const [count, fit] = useState(1)
  const cells = Children.toArray(children)
  function arrange() {
    const nav = root.current!
    if (!wrap) return
    const tools = toolbar.current!.offsetWidth
    const brand = nav.parentElement!.querySelector<HTMLElement>('.brand')!.offsetWidth
    nav.style.setProperty('--tools-width', tools + 'px')
    let space = nav.clientWidth - brand - tools
    let n = 0
    for (const tab of nav.querySelectorAll('.tab')) {
      space -= tab.getBoundingClientRect().width
      if (space < 0) break
      n++
    }
    fit(Math.max(1, n))
  }
  const [left, canLeft] = useState(false)
  const [right, canRight] = useState(false)
  const [list, show] = useState(false)
  const [term, search] = useState('')
  const overflow = !wrap && (left || right)
  const label = wrap ? '单行显示标签' : '多行显示标签'
  function adjust() {
    const nav = root.current!
    canLeft(nav.scrollLeft > 1)
    canRight(nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1)
  }
  function reveal() {
    const nav = root.current!
    nav.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    adjust()
  }
  useLayoutEffect(() => {
    const nav = root.current!
    const ro = new ResizeObserver(() => {
      arrange()
      reveal()
    })
    ro.observe(toolbar.current!)
    ro.observe(nav)
    function wheel(e: WheelEvent) {
      if (
        wrap ||
        e.ctrlKey ||
        !e.deltaY ||
        Math.abs(e.deltaX) > Math.abs(e.deltaY) ||
        nav.scrollWidth <= nav.clientWidth
      )
        return
      e.preventDefault()
      nav.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 25 : e.deltaMode === 2 ? nav.clientWidth : 1)
    }
    nav.addEventListener('wheel', wheel, { passive: false })
    return () => {
      ro.disconnect()
      nav.removeEventListener('wheel', wheel)
    }
  }, [wrap])
  useLayoutEffect(arrange, [wrap, tabs])
  useLayoutEffect(reveal, [active, tabs.length, wrap, overflow, count])
  function step(n: number) {
    const nav = root.current!
    nav.scrollLeft += n * Math.max(140, nav.clientWidth * 0.65)
    adjust()
  }
  const filtered = tabs.filter((t) =>
    (t.profile.name + ' ' + t.name).toLowerCase().includes(term.trim().toLowerCase()),
  )
  function go(id: string) {
    show(false)
    select(id)
    if (id === active) reveal()
  }
  return (
    <>
      {overflow && (
        <button className="icon tab-step" disabled={!left} title="向左滚动标签" onClick={() => step(-1)}>
          <ChevronLeft />
        </button>
      )}
      <nav aria-label="打开的标签" ref={root} onScroll={adjust}>
        {wrap ? (
          <>
            <div className="tab-main">{cells.slice(0, count)}</div>
            {cells.length > count && <div className="tab-extra">{cells.slice(count)}</div>}
          </>
        ) : (
          children
        )}
      </nav>
      {overflow && (
        <button className="icon tab-step" disabled={!right} title="向右滚动标签" onClick={() => step(1)}>
          <ChevronRight />
        </button>
      )}
      <div ref={toolbar} className="title-tools">
        <button
          className={'icon tab-layout ' + (wrap ? 'picked' : '')}
          title={label}
          aria-pressed={wrap}
          onClick={toggle}
        >
          {wrap ? <Rows2 /> : <Rows3 />}
        </button>
        <div
          className="relative tab-list"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) show(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') show(false)
          }}
        >
          <button
            className="icon"
            title="查看全部标签"
            aria-expanded={list}
            onClick={() => {
              search('')
              show(!list)
            }}
          >
            <ChevronDown />
          </button>
          {list && (
            <div className="popup right">
              <input
                autoFocus
                placeholder="查找标签或连接"
                value={term}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filtered[0]) go(filtered[0].id)
                }}
              />
              <button onClick={() => go('')}>工作台</button>
              {filtered.map((t) => (
                <button
                  key={t.id}
                  title={t.profile.name + ' · ' + t.name}
                  onClick={() => go(t.id)}
                  className={active === t.id ? 'picked' : ''}
                >
                  <span>
                    {t.pinned && <Pin size={12} className="tab-pin" />}
                    {t.dirty ? '● ' : ''}
                    {t.name}
                  </span>
                  <small>{t.profile.name}</small>
                  {active === t.id && <Check size={14} />}
                </button>
              ))}
            </div>
          )}
        </div>
        {tools}
      </div>
    </>
  )
}
