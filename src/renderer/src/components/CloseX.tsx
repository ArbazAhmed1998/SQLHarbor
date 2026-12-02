/** The × at the top right of every dialog. */
export function CloseX({ onClick }: { onClick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      className="modal-x"
      title="Close (Esc)"
      aria-label="Close"
      onClick={onClick}
    >
      ×
    </button>
  )
}
