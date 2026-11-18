import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { ClipOffer } from '../../../shared/clip'
import { isIndeedLink } from '../../../shared/links'

interface AddJobDialogProps {
  open: boolean
  onClose: () => void
  /** link: the posting's own address, kept on the job and never sent to the command. */
  onSubmit: (input: string, link?: string | null) => Promise<string | null>
  /** The block already used, turned down or started automatically (kept by the app, so none runs twice). */
  handled: MutableRefObject<string>
}

/**
 * "Add a job": paste a link or the posting text, then "Check my fit". While it is open it also looks
 * for a job copied with the browser button; only a valid block is shown, nothing else on the clipboard.
 */
export function AddJobDialog({ open, onClose, onSubmit, handled }: AddJobDialogProps) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [offer, setOffer] = useState<ClipOffer | null>(null)
  const look = useCallback(async (): Promise<void> => {
    const found = await window.shortlist.readClip()
    if (found && found.input !== handled.current) setOffer(found)
  }, [handled])

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) {
      setError(null)
      setOffer(null)
      d.showModal()
      void look()
    } else if (!open && d.open) d.close()
  }, [open, look])

  // Copying on the job page, then switching back here, is the usual order: look again on focus.
  useEffect(() => {
    if (!open) return
    const onFocus = (): void => void look()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [open, look])

  const send = async (input: string, link: string | null): Promise<boolean> => {
    setBusy(true)
    const problem = await onSubmit(input, link)
    setBusy(false)
    if (problem) setError(problem)
    return !problem
  }

  const submit = async (): Promise<void> => {
    if (await send(text, null)) setText('')
  }

  const acceptOffer = async (): Promise<void> => {
    if (!offer) return
    if (await send(offer.input, offer.link)) {
      handled.current = offer.input
      setOffer(null)
    }
  }

  const ignoreOffer = (): void => {
    if (offer) handled.current = offer.input
    setOffer(null)
  }

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="add-job-title" onClose={onClose}>
      <form
        method="dialog"
        className="dialog__body"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <h2 id="add-job-title" className="sl-t-title">
          {t('addJob.title')}
        </h2>
        {offer && (
          <div className="clip-offer rise" role="status">
            <p className="sl-t-sm">{t('addJob.clip.found')}</p>
            <p className="clip-offer__title">{offer.title}</p>
            {(offer.company || offer.location) && <p className="sl-t-sm">{[offer.company, offer.location].filter(Boolean).join(' · ')}</p>}
            <p className="sl-t-sm">{t('addJob.clip.size', { count: offer.chars })}</p>
            <div className="clip-offer__actions">
              <button type="button" className="sl-btn sl-btn--primary sl-btn--sm" disabled={busy} onClick={() => void acceptOffer()}>
                {t('addJob.clip.use')}
              </button>
              <button type="button" className="sl-btn sl-btn--sm" onClick={ignoreOffer}>
                {t('addJob.clip.ignore')}
              </button>
            </div>
          </div>
        )}
        <label htmlFor="add-job-input" className="sl-t-sm">
          {t('addJob.label')}
        </label>
        <textarea
          id="add-job-input"
          className="field field--area"
          rows={8}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('addJob.placeholder')}
          autoFocus
        />
        {isIndeedLink(text) && (
          <p role="note" className="notice">
            {t('addJob.indeedLink')}
          </p>
        )}
        <p className="sl-t-sm">{t('addJob.note')}</p>
        {error && (
          <p role="alert" className="notice">
            {error}
          </p>
        )}
        <div className="screen__actions dialog__actions">
          <button type="button" className="sl-btn" onClick={onClose}>
            {t('addJob.cancel')}
          </button>
          <button type="submit" className="sl-btn sl-btn--primary" disabled={!text.trim() || busy}>
            {t('addJob.submit')}
          </button>
        </div>
      </form>
    </dialog>
  )
}
