import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppInfo, Settings as SettingsData, ThemeChoice, WorkspaceStatus } from '../../../shared/ipc'
import type { EngineSet } from '../../../shared/engine'
import { EnginePanel } from '../components/EnginePanel'
import { HealthPanel } from '../components/HealthPanel'
import type { ToolCheck } from '../../../shared/health'
import { RELEASES_PAGE, type UpdateStatus } from '../../../shared/updates'
import { SOURCES, MAX_SLOT, type Source } from '../../../shared/slots'
import { WorkspacePanel } from '../components/WorkspacePanel'
import { versionLabel } from '../../../shared/version'
import { ClipperPanel } from '../components/ClipperPanel'

const THEMES: { id: ThemeChoice; key: string }[] = [
  { id: 'midnight', key: 'settings.themeMidnight' },
  { id: 'light-relax', key: 'settings.themeLight' },
  { id: 'system', key: 'settings.themeSystem' }
]

interface SettingsProps {
  settings: SettingsData
  onChange: (patch: Partial<SettingsData>) => void
  workspace: WorkspaceStatus | null
  onWorkspace: (status: WorkspaceStatus) => void
  engines: EngineSet | null
  onRecheckEngine: () => void
  onUseEngine: (id: EngineSet['active']) => void
  health: ToolCheck[] | null
  checkingHealth: boolean
  onRecheckHealth: () => void
  /** Opens the first-run wizard again. */
  onRunSetup: () => void
  update: UpdateStatus | null
}

function SlotField({ source, value, onCommit }: { source: Source; value: number; onCommit: (n: number) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const valid = /^\d{1,3}$/.test(text) && Number(text) <= MAX_SLOT
  return (
    <label className="slot-field">
      <span className="sl-t-label">{t(`source.${source}`)}</span>
      <input
        type="number"
        inputMode="numeric"
        className="field"
        min={0}
        max={MAX_SLOT}
        step={1}
        value={text}
        aria-invalid={!valid}
        onChange={(e) => {
          setText(e.target.value)
          if (/^\d{1,3}$/.test(e.target.value) && Number(e.target.value) <= MAX_SLOT) onCommit(Number(e.target.value))
        }}
        onBlur={() => !valid && setText(String(value))}
      />
      {!valid && <span className="sl-t-sm" role="alert">{t('settings.slotsInvalid')}</span>}
    </label>
  )
}

export function Settings({ settings, onChange, workspace, onWorkspace, engines, onRecheckEngine, onUseEngine, health, checkingHealth, onRecheckHealth, onRunSetup, update }: SettingsProps) {
  const { t } = useTranslation()
  const [info, setInfo] = useState<AppInfo | null>(null)

  useEffect(() => {
    void window.shortlist.appInfo().then(setInfo)
  }, [])

  return (
    <div className="screen">
      <header className="screen__head">
        <h1 className="t-display-lg">{t('settings.title')}</h1>
      </header>

      <WorkspacePanel workspace={workspace} onChosen={onWorkspace} />

      <EnginePanel engines={engines} onRecheck={onRecheckEngine} onUse={onUseEngine} />

      <HealthPanel checks={health} checking={checkingHealth} onRecheck={onRecheckHealth} />

      <section className="sl-tile panel" aria-labelledby="setup-again-title">
        <div className="setting-row">
          <span className="sl-col">
            <span id="setup-again-title" className="setting-row__label">
              {t('settings.runSetup')}
            </span>
            <span className="sl-t-sm">{t('settings.runSetupNote')}</span>
          </span>
          <button type="button" className="sl-btn" onClick={onRunSetup}>
            {t('settings.runSetupButton')}
          </button>
        </div>
      </section>

      <section className="sl-tile panel" aria-labelledby="perm-title">
        <h2 id="perm-title" className="sl-t-title">
          {t('settings.permissions')}
        </h2>
        <div className="setting-row">
          <span className="sl-col">
            <span id="auto-approve-label" className="setting-row__label">
              {t('settings.autoApprove')}
            </span>
            <span className="sl-t-sm">{t(settings.autoApprove ? 'settings.autoApproveOn' : 'settings.autoApproveOff')}</span>
          </span>
          <button
            type="button"
            role="switch"
            className="sl-switch"
            aria-checked={settings.autoApprove}
            aria-labelledby="auto-approve-label"
            onClick={() => onChange({ autoApprove: !settings.autoApprove })}
          />
        </div>
        <div className="setting-row">
          <span className="sl-col">
            <span id="ask-every-label" className="setting-row__label">
              {t('settings.askEveryChange')}
            </span>
            <span className="sl-t-sm">{t(settings.askEveryChange ? 'settings.askEveryOn' : 'settings.askEveryOff')}</span>
          </span>
          <button
            type="button"
            role="switch"
            className="sl-switch"
            aria-checked={settings.askEveryChange}
            aria-labelledby="ask-every-label"
            disabled={settings.autoApprove}
            onClick={() => onChange({ askEveryChange: !settings.askEveryChange })}
          />
        </div>
        <div className="setting-row">
          <span className="sl-col">
            <span id="ask-web-label" className="setting-row__label">
              {t('settings.askWeb')}
            </span>
            <span className="sl-t-sm">{t(settings.askWeb ? 'settings.askWebOn' : 'settings.askWebOff')}</span>
          </span>
          <button
            type="button"
            role="switch"
            className="sl-switch"
            aria-checked={settings.askWeb}
            aria-labelledby="ask-web-label"
            disabled={settings.autoApprove}
            onClick={() => onChange({ askWeb: !settings.askWeb })}
          />
        </div>
        <p className="sl-t-sm">{t('settings.alwaysRefused')}</p>
      </section>

      <section className="sl-tile panel" aria-labelledby="slots-title">
        <h2 id="slots-title" className="sl-t-title">
          {t('settings.slots')}
        </h2>
        <p className="sl-t-sm">{t('settings.slotsHint')}</p>
        <div className="slot-grid">
          {SOURCES.map((source) => (
            <SlotField
              key={source}
              source={source}
              value={settings.slots[source]}
              onCommit={(n) => onChange({ slots: { ...settings.slots, [source]: n } })}
            />
          ))}
        </div>
      </section>

      <ClipperPanel settings={settings} onChange={onChange} />

      <section className="sl-tile panel" aria-labelledby="background-title">
        <h2 id="background-title" className="sl-t-title">
          {t('settings.backgroundTitle')}
        </h2>
        <div className="setting-row">
          <span className="sl-col">
            <span id="background-label" className="setting-row__label">
              {t('settings.background', { name: info?.name ?? '' })}
            </span>
            <span className="sl-t-sm">
              {info && info.platform !== 'win32'
                ? t('settings.backgroundUnavailable')
                : t(settings.runInBackground ? 'settings.backgroundOn' : 'settings.backgroundOff', { name: info?.name ?? '' })}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            className="sl-switch"
            aria-checked={info?.platform === 'win32' && settings.runInBackground}
            aria-labelledby="background-label"
            disabled={!info || info.platform !== 'win32'}
            onClick={() => onChange({ runInBackground: !settings.runInBackground })}
          />
        </div>
      </section>

      <section className="sl-tile panel">
        <h2 className="sl-t-title">{t('settings.appearance')}</h2>
        <fieldset className="choices">
          <legend className="sl-t-label">{t('settings.theme')}</legend>
          {THEMES.map((theme) => (
            <label key={theme.id} className="choice">
              <input
                type="radio"
                name="theme"
                value={theme.id}
                checked={settings.theme === theme.id}
                onChange={() => onChange({ theme: theme.id })}
              />
              {t(theme.key)}
            </label>
          ))}
        </fieldset>
      </section>


      <section className="sl-tile panel" aria-labelledby="updates-title">
        <h2 id="updates-title" className="sl-t-title">
          {t('updates.title')}
        </h2>
        <div className="setting-row">
          <span className="sl-col">
            <span id="update-check-label" className="setting-row__label">
              {t('updates.switch')}
            </span>
            <span className="sl-t-sm">
              {settings.updateCheck ? t('updates.on') : t('updates.off')}{' '}
              {settings.updateCheck && update?.lastChecked
                ? t('updates.lastChecked', { when: new Date(update.lastChecked).toLocaleString() })
                : ''}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            className="sl-switch"
            aria-checked={settings.updateCheck}
            aria-labelledby="update-check-label"
            onClick={() => onChange({ updateCheck: !settings.updateCheck })}
          />
        </div>
        <div className="setting-row">
          <span className="sl-col">
            {info && <span className="setting-row__label">{t('settings.version', { name: info.name, version: versionLabel(info) })}</span>}
            {update?.latest && <span className="sl-t-sm">{t('updates.banner', { version: update.latest.version })}</span>}
          </span>
          <button type="button" className="sl-btn" onClick={() => void window.shortlist.openLink(update?.latest?.url ?? RELEASES_PAGE)}>
            {t('updates.releasePage')}
          </button>
        </div>
      </section>
    </div>
  )
}
