import { useState } from 'react'
import { useTranslation } from 'react-i18next'

/** Settings: how to put the browser button (the Indeed clipper extension) in the person's browser. */
export function ClipperPanel() {
  const { t } = useTranslation()
  const [missing, setMissing] = useState(false)

  const reveal = async (): Promise<void> => {
    setMissing(!(await window.shortlist.revealClipper()))
  }

  return (
    <section className="sl-tile panel" aria-labelledby="clipper-title">
      <h2 id="clipper-title" className="sl-t-title">
        {t('clipper.title')}
      </h2>
      <p className="sl-t-sm">{t('clipper.lead')}</p>
      <ol className="clipper-steps sl-t-sm">
        <li>{t('clipper.step1')}</li>
        <li>{t('clipper.step2')}</li>
        <li>{t('clipper.step3')}</li>
        <li>{t('clipper.step4')}</li>
      </ol>
      <p className="sl-t-sm">{t('clipper.note')}</p>
      <div className="screen__actions">
        <button type="button" className="sl-btn" onClick={() => void reveal()}>
          {t('clipper.reveal')}
        </button>
      </div>
      {missing && (
        <p role="alert" className="notice">
          {t('clipper.missing')}
        </p>
      )}
    </section>
  )
}
