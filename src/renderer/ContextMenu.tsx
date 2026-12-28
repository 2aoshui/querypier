import { useEffect, useLayoutEffect, useRef } from 'react'
import type { LucideIcon } from 'lucide-react'
export type MenuEntry = {
  label: string
  icon?: LucideIcon
  hint?: string
  disabled?: boolean
  danger?: boolean
  run: () => void
}
export type MenuState = { x: number; y: number; title?: string; items: (MenuEntry | null)[] }

export function ContextMenu({ menu, close }: { menu: MenuState; close: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const hide = useRef(close)
  hide.current = close
  useLayoutEffect(() => {
    const el = root.current!
    const left = Math.max(5, Math.min(menu.x, innerWidth - el.offsetWidth - 5))
    const top = Math.max(5, Math.min(menu.y, innerHeight - el.offsetHeight - 5))
    Object.assign(el.style, { left: left + 'px', top: top + 'px' })
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
  }, [menu])
  useEffect(() => {
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) hide.current()
    }
    const quit = () => hide.current()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('wheel', outside, true)
    window.addEventListener('blur', quit)
    window.addEventListener('resize', quit)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('wheel', outside, true)
      window.removeEventListener('blur', quit)
      window.removeEventListener('resize', quit)
    }
  }, [])
  return (
    <div
      role="menu"
      className="context-menu"
      ref={root}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' || e.key === 'Tab') return close()
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const buttons = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('button:enabled'))
        const next =
          (buttons.indexOf(document.activeElement as HTMLButtonElement) +
            (e.key === 'ArrowDown' ? 1 : -1) +
            buttons.length) %
          buttons.length
        buttons[next]?.focus()
      }}
    >
      {menu.title && (
        <div className="context-title" title={menu.title}>
          {menu.title}
        </div>
      )}
      {menu.items.map((item, i) =>
        item ? (
          <button
            key={i}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={item.danger ? 'context-danger' : ''}
            onClick={() => {
              close()
              item.run()
            }}
          >
            {item.icon && <item.icon size={15} />}
            <span>{item.label}</span>
            {item.hint && <small>{item.hint}</small>}
          </button>
        ) : (
          <hr key={i} />
        ),
      )}
    </div>
  )
}
