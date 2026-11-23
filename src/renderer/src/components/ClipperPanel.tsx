import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Settings } from '../../../shared/ipc'

/** Settings: how to put the browser button (the Indeed clipper extension) in the person's browser. */
export function ClipperPanel({ settings, onChange }: { settings: Settings; onChange: (patch: Partial<Settings>) => void }) {
  const { t } = useTranslation()
  const [missing, setMissing] = useState(false)
  const [link, setLink] = useState<{ available: boolean; registered: boolean } | null>(null)
  const [linkFailed, setLinkFailed] = useState(false)

  useEffect(() => {
    void window.shortlist.browserLinkStatus().then(setLink)
  }, [])

  const toggleLink = async (): Promise<void> => {
    const wanted = !settings.browserLink
    setLinkFailed(false)
    // The app turns the switch back off if the browser entries could not be written, so use what it answers.
    const saved = await window.shortlist.setSettings({ browserLink: wanted })
    onChange({ browserLink: saved.browserLink })
    if (wanted && !saved.browserLink) setLinkFailed(true)
    setLink(await window.shortlist.browserLinkStatus())
  }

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
      <div className="setting-row">
        <span className="sl-col">
          <span id="clip-auto-label" className="setting-row__label">
            {t('clipper.auto')}
          </span>
          <span className="sl-t-sm">{settings.autoStartClip ? t('clipper.autoOn') : t('clipper.autoOff')}</span>
        </span>
        <button
          type="button"
          role="switch"
          className="sl-switch"
          aria-checked={settings.autoStartClip}
          aria-labelledby="clip-auto-label"
          onClick={() => onChange({ autoStartClip: !settings.autoStartClip })}
        />
      </div>
      <div className="setting-row">
        <span className="sl-col">
          <span id="clip-link-label" className="setting-row__label">
            {t('clipper.link')}
          </span>
          <span className="sl-t-sm">
            {link && !link.available
              ? t('clipper.linkUnavailable')
              : settings.browserLink
                ? link && !link.registered
                  ? t('clipper.linkBroken')
                  : t('clipper.linkOn')
                : t('clipper.linkOff')}
          </span>
        </span>
        <button
          type="button"
          role="switch"
          className="sl-switch"
          aria-checked={!!link?.available && settings.browserLink}
          aria-labelledby="clip-link-label"
          disabled={!link || !link.available}
          onClick={() => void toggleLink()}
        />
      </div>
      {linkFailed && (
        <p role="alert" className="notice">
          {t('clipper.linkFailed')}
        </p>
      )}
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
