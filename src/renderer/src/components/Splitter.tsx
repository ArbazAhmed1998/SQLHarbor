/** Drag bar that resizes the panel before it: dir="col" changes a width, dir="row" a height. */
export function Splitter(p: {
  dir: 'row' | 'col'
  value: number
  min: number
  onChange: (v: number) => void
}): React.JSX.Element {
  const start = (e: React.MouseEvent): void => {
    e.preventDefault()
    const origin = p.dir === 'col' ? e.clientX : e.clientY
    const v0 = p.value
    const move = (ev: MouseEvent): void =>
      p.onChange(Math.max(p.min, v0 + (p.dir === 'col' ? ev.clientX : ev.clientY) - origin))
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  return <div className={'splitter ' + p.dir} onMouseDown={start} />
}
