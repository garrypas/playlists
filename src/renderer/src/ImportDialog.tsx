import { useEffect, useRef } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { ImportProgress } from '../../shared/playlist'

// Shown while songs are being added and measured. As a modal dialog it makes the rest of the window inert (no clicks,
// keys or focus) until the add finishes, and it can't be dismissed with Esc.
export function ImportDialog({ progress }: { progress: ImportProgress }) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  const { done, total } = progress
  const songs = `${total} ${total === 1 ? 'song' : 'songs'}`
  return (
    <dialog
      ref={dialogRef}
      className="import-dialog"
      aria-labelledby="import-dialog-heading"
      aria-describedby="import-dialog-detail"
      onCancel={(event) => event.preventDefault()}
    >
      <LoaderCircle className="import-spinner" size={22} aria-hidden="true" />
      <h2 id="import-dialog-heading">Adding {songs}…</h2>
      <p id="import-dialog-detail">Measuring loudness so every song plays at the playlist’s level.</p>
      <div
        className="import-progress"
        role="progressbar"
        aria-label="Songs measured"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-valuetext={`${done} of ${total}`}
      >
        <div className="import-progress-fill" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      <p className="import-count">
        {done} of {total}
      </p>
    </dialog>
  )
}
