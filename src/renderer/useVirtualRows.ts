import { useEffect, useRef, useState, type RefObject } from 'react'

export interface VirtualWindow {
  start: number
  end: number
  topPad: number
  bottomPad: number
  virtualized: boolean
}

export function useVirtualRows(
  containerRef: RefObject<HTMLElement | null>,
  total: number,
  rowHeight = 30,
  threshold = 80,
  overscan = 12,
): VirtualWindow {
  const virtualized = total > threshold
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(600)
  const raf = useRef(0)

  useEffect(() => {
    const el = containerRef.current
    if (!el || !virtualized) return
    const sync = () => {
      setScrollTop(el.scrollTop)
      if (el.clientHeight > 0) setViewport(el.clientHeight)
    }
    sync()
    const onScroll = () => {
      if (raf.current) return
      raf.current = requestAnimationFrame(() => {
        raf.current = 0
        setScrollTop(el.scrollTop)
      })
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = new ResizeObserver(() => {
      if (el.clientHeight > 0) setViewport(el.clientHeight)
    })
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
      if (raf.current) cancelAnimationFrame(raf.current)
      raf.current = 0
    }
  }, [containerRef, virtualized])

  if (!virtualized) {
    return { start: 0, end: total, topPad: 0, bottomPad: 0, virtualized: false }
  }
  const visible = Math.max(1, Math.ceil(viewport / rowHeight))
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
  const end = Math.min(total, start + visible + overscan * 2)
  return {
    start,
    end,
    topPad: start * rowHeight,
    bottomPad: Math.max(0, (total - end) * rowHeight),
    virtualized: true,
  }
}
