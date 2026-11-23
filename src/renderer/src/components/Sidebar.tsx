import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { APP_NAME } from '../../../shared/app-info'
import type { AppInfo } from '../../../shared/ipc'
import { versionLabel } from '../../../shared/version'
import mark from '../assets/shortlist-mark.svg'
import type { Job } from '../jobs'

export const ROUTES = ['home', 'search', 'profile', 'reports', 'settings'] as const
export type Route = (typeof ROUTES)[number]

interface SidebarProps {
  route: Route
  onNavigate: (route: Route) => void
  guide: boolean
  onGuideChange: (on: boolean) => void
  activeJob: Job | null
  onOpenJob: (id: string) => void
  /** Something in Settings needs fixing: shows a ▲ beside Settings. */
  settingsAttention: boolean
}

export function Sidebar({ route, onNavigate, guide, onGuideChange, activeJob, onOpenJob, settingsAttention }: SidebarProps) {
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(() => {
    void window.shortlist.appInfo().then(setInfo)
  }, [])
  const { t } = useTranslation()

  return (
    <aside className="sl-side app-side">
      <div className="sl-brand app-brand">
        <img src={mark} alt="" className="app-brand__mark" />
        {APP_NAME}
      </div>

      <nav aria-label={t('nav.label')} className="sl-col">
        {ROUTES.map((r) => {
          const active = r === route
          return (
            <button
              key={r}
              type="button"
              className={`sl-nav app-nav${active ? ' sl-nav--active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => onNavigate(r)}
            >
              <span aria-hidden="true">{active ? '●' : '○'}</span>
              {t(`nav.${r}`)}
              {r === 'settings' && settingsAttention && (
                <span className="sl-badge sl-badge--warning sl-nav__count fade-in" title={t('health.navHint')}>
                  <span aria-hidden="true">▲</span>
                  <span className="visually-hidden">{t('health.navHint')}</span>
                </span>
              )}
            </button>
          )
        })}
      </nav>

      <section className="sl-well app-tray" aria-label={t('tray.label')}>
        <span className="sl-t-label">{t('tray.label')}</span>
        {activeJob ? (
          <button type="button" className="tray-job" onClick={() => onOpenJob(activeJob.id)}>
            <span className="tray-job__title">{activeJob.title}</span>
            <span className="sl-t-sm">
              {activeJob.asks.length + activeJob.questions.length > 0
                ? `▲ ${t('job.needsYou')}`
                : t(`step.${activeJob.steps[activeJob.steps.length - 1] ?? 'start'}`)}
            </span>
          </button>
        ) : (
          <span className="sl-t-sm">{t('tray.empty')}</span>
        )}
      </section>

      <div className="app-guide">
        <div className="sl-col app-guide__text">
          <span id="guide-label" className="app-guide__title">
            {t('guide.label')}
          </span>
          {guide && <span className="sl-t-sm">{t('guide.hint')}</span>}
        </div>
        <button
          type="button"
          role="switch"
          className="sl-switch"
          aria-checked={guide}
          aria-labelledby="guide-label"
          onClick={() => onGuideChange(!guide)}
        />
      </div>
      {info && (
        <span className="app-version sl-t-sm" title={`${info.name} ${versionLabel(info)}`}>
          {versionLabel(info)}
        </span>
      )}
    </aside>
  )
}
