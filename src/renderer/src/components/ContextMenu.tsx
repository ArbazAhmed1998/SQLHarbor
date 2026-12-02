import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export type MenuItem =
  | { label: string; shortcut?: string; disabled?: boolean; onClick: () => void }
  | { label: string; submenu: MenuItem[] }
  | 'separator'

export interface MenuState {
  x: number
  y: number
  items: MenuItem[]
}

/** Right-click menu at (x, y); closes on any outside click, Escape, scroll or after a choice. */
export function ContextMenu({
  menu,
  onClose
}: {
  menu: MenuState
  onClose: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: menu.x, top: menu.y })

  // keep the menu inside the window
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect()
    setPos({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 4))
    })
  }, [menu])

  useEffect(() => {
    const down = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', down, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  const renderItems = (items: MenuItem[]): React.JSX.Element[] =>
    items.map((it, i) => {
      if (it === 'separator') return <div key={i} className="menu-sep" />
      if ('submenu' in it)
        return (
          <div
            key={i}
            className="menu-sub-wrap"
            onMouseEnter={(e) => {
              // fixed position, so a scrolling menu cannot clip it; flips to the left near the right edge
              const sub = e.currentTarget.querySelector('.submenu') as HTMLElement
              const r = e.currentTarget.getBoundingClientRect()
              sub.style.display = 'flex'
              const w = sub.offsetWidth
              const h = sub.offsetHeight
              sub.style.left =
                (r.right + w > window.innerWidth ? Math.max(4, r.left - w) : r.right) + 'px'
              sub.style.top = Math.max(4, Math.min(r.top - 4, window.innerHeight - h - 4)) + 'px'
            }}
            onMouseLeave={(e) => {
              ;(e.currentTarget.querySelector('.submenu') as HTMLElement).style.display = ''
            }}
          >
            <button>
              <span>{it.label}</span>
              <span className="menu-key">▸</span>
            </button>
            <div className="context-menu submenu">{renderItems(it.submenu)}</div>
          </div>
        )
      return (
        <button
          key={i}
          disabled={it.disabled}
          onClick={() => {
            onClose()
            it.onClick()
          }}
        >
          <span>{it.label}</span>
          {it.shortcut && <span className="menu-key">{it.shortcut}</span>}
        </button>
      )
    })

  return (
    <div className="context-menu" ref={ref} style={pos} onContextMenu={(e) => e.preventDefault()}>
      {renderItems(menu.items)}
    </div>
  )
}
