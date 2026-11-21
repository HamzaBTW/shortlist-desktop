import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { APP_NAME } from '../../../shared/app-info'
import type { ClipOffer } from '../../../shared/clip'
import { shortenFit } from '../../../shared/fit'
import { kindOf } from '../../../shared/documents'
import { miniScreen } from '../../../shared/mini'
import type { Job } from '../jobs'
import { PermissionCard, QuestionCard } from './AskCards'
import { FitRing } from './FitRing'
import { Markdown } from './Markdown'

interface MiniWindowProps {
  /** The copied job being offered (step 1). */
  offer: ClipOffer | null
  /** The job this window is following, once Yes was chosen. */
  job: Job | null
  stored: boolean
  feedback: boolean
  /** Another job (not this window's) is running. */
  busyElsewhere: boolean
  /** Why Yes could not start, if it could not. */
  problem: string | null
  /** The folder and the AI engine are ready to run. */
  ready: boolean
  /** Not ready yet, but still being checked (the app has just started). */
  preparing: boolean
  onYes: () => void
  onLater: () => void
  onStop: () => void
  /** Send the note; resolves to a problem to show, or null. */
  onSend: (note: string) => Promise<string | null>
  onCancelFeedback: () => void
  onPrepare: () => Promise<string | null>
  onNotNow: () => void
  onClose: () => void
  onOpenApp: () => void
  onStartAgain: () => void
}

/**
 * The compact window: the person's four steps. Progress lines come from the job's real tool events
 * (the same steps the job screen shows), never invented. Everything it shows is read from the job.
 */
export function MiniWindow(p: MiniWindowProps): ReactElement {
  const { t } = useTranslation()
  const screen = miniScreen({ job: p.job, feedback: p.feedback, stored: p.stored, busyElsewhere: p.busyElsewhere })
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const name = APP_NAME
  const job = p.job
  // Stop was pressed but the stopped run has not ended yet: a note sent now would find the engine busy.
  const stopping = screen === 'feedback' && job?.phase === 'running'

  const jobLine = (
    <div className="mini__job">
      <b>{p.offer?.title ?? job?.title ?? ''}</b>
      <span className="sl-t-sm">{[p.offer?.company, p.offer?.location].filter(Boolean).join(' · ')}</span>
    </div>
  )

  const docs = (job?.documents ?? []).filter((d) => d.toLowerCase().endsWith('.pdf'))
  const cv = docs.find((d) => kindOf(d) === 'cv')
  const letter = docs.find((d) => kindOf(d) === 'coverLetter')

  let body: ReactElement
  switch (screen) {
    case 'offer':
    case 'busy':
      body = (
        <>
          <span className="sl-t-label">{t('mini.copiedFrom')}</span>
          {jobLine}
          {screen === 'busy' && <p className="notice">{t('mini.busy', { name })}</p>}
          {screen === 'offer' && !p.ready && !p.preparing && <p className="notice">{t('mini.notReady', { name })}</p>}
          {p.problem && (
            <p role="alert" className="notice">
              {p.problem}
            </p>
          )}
          <h1 className="mini__h">{screen === 'offer' && p.preparing ? t('mini.starting') : t('mini.offer')}</h1>
          {screen === 'offer' && p.preparing && <p className="sl-t-sm">{t('mini.startingNote', { name })}</p>}
          {screen === 'offer' && p.ready && <p className="sl-t-sm">{t('mini.offerNote', { name })}</p>}
          <div className="mini__spacer" />
          <div className="mini__foot">
            <button type="button" className="sl-btn sl-btn--primary mini__grow" disabled={screen === 'busy' || !p.ready} onClick={p.onYes}>
              {t('mini.yes')}
            </button>
            <button type="button" className="sl-btn mini__grow" onClick={p.onLater}>
              {t('mini.later')}
            </button>
          </div>
        </>
      )
      break
    case 'stored':
      body = (
        <>
          <span className="sl-badge sl-badge--muted mini__badge">{t('mini.stored')}</span>
          <h1 className="mini__h">{t('mini.storedTitle')}</h1>
          <p className="sl-t-sm">{t('mini.storedNote')}</p>
          <div className="mini__spacer" />
          <div className="mini__foot">
            <button type="button" className="sl-btn mini__grow" onClick={p.onClose}>
              {t('mini.close')}
            </button>
          </div>
        </>
      )
      break
    case 'checking':
      body = (
        <>
          <span className="sl-t-label">{t('mini.checkingLabel')}</span>
          {jobLine}
          <h1 className="mini__h">{t('mini.processing')}</h1>
          {job?.asks.map((a) => (
            <PermissionCard key={a.requestId} ask={a} />
          ))}
          {job?.questions.map((q) => (
            <QuestionCard key={q.requestId} ask={q} />
          ))}
          <ul className="sl-steps" aria-live="polite">
            {(job?.steps ?? []).map((s, i, all) => {
              const current = i === all.length - 1
              return (
                <li key={i} className={current ? 'is-active' : 'is-done'}>
                  <span className="g" aria-hidden="true">
                    {current ? '●' : '✓'}
                  </span>
                  {t(`step.${s}`)}
                </li>
              )
            })}
          </ul>
          <p className="sl-t-sm">{t('mini.stepsNote')}</p>
          <div className="mini__spacer" />
          <div className="mini__foot">
            <button type="button" className="sl-btn mini__grow" onClick={p.onStop}>
              {t('mini.stop')}
            </button>
          </div>
        </>
      )
      break
    case 'feedback':
      body = (
        <>
          <span className="sl-t-label">{t('mini.stoppedLabel')}</span>
          <h1 className="mini__h">{t('mini.wrong')}</h1>
          <label htmlFor="mini-note" className="sl-t-sm">
            {t('mini.wrongNote', { name })}
          </label>
          <textarea id="mini-note" className="field field--area" rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
          {problem && (
            <p role="alert" className="notice">
              {problem}
            </p>
          )}
          <div className="mini__spacer" />
          <div className="mini__foot">
            <button
              type="button"
              className="sl-btn mini__grow"
              onClick={() => {
                setProblem(null)
                setNote('')
                p.onCancelFeedback()
              }}
            >
              {t('mini.cancel')}
            </button>
            <button
              type="button"
              className="sl-btn sl-btn--primary mini__grow"
              disabled={!note.trim() || working || stopping}
              onClick={() => {
                setWorking(true)
                void p.onSend(note.trim()).then((r) => {
                  setWorking(false)
                  setProblem(r)
                  if (!r) setNote('')
                })
              }}
            >
              {stopping ? t('mini.stopping') : t('mini.send')}
            </button>
          </div>
        </>
      )
      break
    case 'fit':
      body = (
        <>
          <span className="sl-t-label">{t('mini.fitLabel')}</span>
          <div className="mini__fit">
            {job?.score != null && <FitRing score={job.score} />}
            <b>{job?.title}</b>
          </div>
          <div className="mini__result">
            <Markdown text={shortenFit(job?.result ?? '', false)} />
          </div>
          {problem && (
            <p role="alert" className="notice">
              {problem}
            </p>
          )}
          <div className="mini__foot">
            <button
              type="button"
              className="sl-btn sl-btn--primary mini__grow"
              disabled={working}
              onClick={() => {
                setWorking(true)
                void p.onPrepare().then((r) => {
                  setWorking(false)
                  setProblem(r)
                })
              }}
            >
              {t('mini.prepare')}
            </button>
            <button type="button" className="sl-btn mini__grow" onClick={p.onNotNow}>
              {t('mini.notNow')}
            </button>
          </div>
        </>
      )
      break
    case 'done':
      body = (
        <>
          <span className="sl-badge sl-badge--success mini__badge">{t('mini.readyBadge')}</span>
          <h1 className="mini__h">{t('mini.readyTitle')}</h1>
          {[
            { path: cv, label: t('docs.kind.cv'), open: t('mini.openCv') },
            { path: letter, label: t('docs.kind.coverLetter'), open: t('mini.openLetter') }
          ].map((d) =>
            d.path ? (
              <div className="mini__path" key={d.path}>
                <div>
                  <b>{d.label}</b>
                  <code>{d.path}</code>
                </div>
                <button type="button" className="sl-btn sl-btn--quiet" onClick={() => void window.shortlist.openDocument(d.path!, false)}>
                  {d.open}
                </button>
              </div>
            ) : null
          )}
          <p className="sl-t-sm">{t('mini.boardNote')}</p>
          <div className="mini__spacer" />
          <div className="mini__foot">
            <button type="button" className="sl-btn mini__grow" onClick={p.onClose}>
              {t('mini.close')}
            </button>
          </div>
        </>
      )
      break
    case 'failed':
      body = (
        <>
          <h1 className="mini__h">{t('mini.failedTitle')}</h1>
          {job?.error && (
            <p role="alert" className="notice">
              {job.error}
            </p>
          )}
          <p className="sl-t-sm">{t('mini.failedNote', { name })}</p>
          <div className="mini__spacer" />
          <div className="mini__foot">
            <button type="button" className="sl-btn sl-btn--primary mini__grow" onClick={p.onOpenApp}>
              {t('mini.openApp', { name })}
            </button>
            <button type="button" className="sl-btn mini__grow" onClick={p.onStartAgain}>
              {t('mini.startAgain')}
            </button>
          </div>
        </>
      )
      break
  }

  return (
    <div className="mini">
      <div className="mini__bar">
        <span>{t('mini.title', { name })}</span>
        <span className="mini__pin">{t('mini.stays')}</span>
      </div>
      <div key={screen} className="mini__body rise">
        {body}
      </div>
    </div>
  )
}
