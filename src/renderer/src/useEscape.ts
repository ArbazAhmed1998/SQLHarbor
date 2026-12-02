import { useEffect } from 'react'

/** Escape closes a dialog wherever focus is (it often stays on the grid / tree behind it). */
export function useEscape(onClose: () => void): void {
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      // an in-app question on top of the dialog handles its own Escape
      if (e.key === 'Escape' && !document.querySelector('.modal.ask')) onClose()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
}
