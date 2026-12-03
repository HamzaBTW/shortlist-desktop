import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { APP_NAME } from '../../../shared/app-info'
import type { AppInfo } from '../../../shared/ipc'
import { versionLabel } from '../../../shared/version'
import mark from '../assets/shortlist-mark.svg'
import type { Job } from '../jobs'

export const ROUTES = ['home', 'search', 'profile', 'reports', 'settings'] as const
export type Route = (typeof ROUTES)[number]

const ICONS: Record<Route, string> = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4',
  profile: 'M12 4a4 4 0 100 8 4 4 0 000-8zM4 20c0-4 4-6 8-6s8 2 8 6',
  reports: 'M5 20V10M12 20V4M19 20v-7',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 5v4M6 15v4'
}

function NavIcon({ route }: { route: Route }) {
  return (
    <svg className="app-nav__icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[route]} />
    </svg>
  )
}

/** True below ~960px: the sidebar is then always the icon rail (and a top strip below ~680px, in CSS). */
function useNarrow(): boolean {
  const query = '(max-width: 959px)'
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const m = window.matchMedia(query)
    const on = (): void => setNarrow(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return narrow
}

const COLLAPSE_KEY = 'shortlist.sidebarCollapsed'

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === '1'
  } catch {
    return false
  }
}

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
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const toggle = (): void => {
    const next = !collapsed
    setCollapsed(next)
    try {
      window.localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0')
    } catch {
      // Not saving the choice is fine.
    }
  }
  const narrow = useNarrow()
  const rail = collapsed || narrow
  const toggleLabel = t(collapsed ? 'nav.expand' : 'nav.collapse')

  return (
    <aside className={`sl-side app-side${rail ? ' app-side--rail' : ''}`}>
      <div className="sl-brand app-brand">
        <img src={mark} alt="" className="app-brand__mark" />
        <span className="app-brand__name">{APP_NAME}</span>
        {!narrow && (
        <button
          type="button"
          className="app-side__toggle"
          aria-label={toggleLabel}
          aria-expanded={!collapsed}
          title={toggleLabel}
          onClick={toggle}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="app-side__chevron">
            <path d="M14 6l-6 6 6 6" />
          </svg>
        </button>
        )}
      </div>

      <nav aria-label={t('nav.label')} className="sl-col app-side__nav">
        {ROUTES.map((r) => {
          const active = r === route
          return (
            <button
              key={r}
              type="button"
              className={`sl-nav app-nav${active ? ' sl-nav--active' : ''}`}
              aria-current={active ? 'page' : undefined}
              aria-label={t(`nav.${r}`)}
              title={t(`nav.${r}`)}
              onClick={() => onNavigate(r)}
            >
              <NavIcon route={r} />
              <span className="app-nav__label">{t(`nav.${r}`)}</span>
              {r === 'settings' && settingsAttention && (
                <span className="sl-badge sl-badge--warning sl-nav__count app-nav__badge fade-in" title={t('health.navHint')}>
                  <span aria-hidden="true">▲</span>
                  <span className="visually-hidden">{t('health.navHint')}</span>
                </span>
              )}
            </button>
          )
        })}
      </nav>

      <section className={`sl-well app-tray${activeJob ? '' : ' app-tray--idle'}`} aria-label={t('tray.label')}>
        <span className="sl-t-label app-tray__label">{t('tray.label')}</span>
        {activeJob ? (
          <button type="button" className="tray-job" onClick={() => onOpenJob(activeJob.id)} aria-label={activeJob.title} title={activeJob.title}>
            <span className="app-tray__dot" aria-hidden="true" />
            <span className="tray-job__title">{activeJob.title}</span>
            <span className="sl-t-sm tray-job__step">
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
