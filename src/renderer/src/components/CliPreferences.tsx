import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CLI_EFFORTS, isCliEffort, isCliModel, type CliPreference, type EngineStatus, type SignInEngine } from '../../../shared/engine'

const PRESETS: Record<SignInEngine, NonNullable<EngineStatus['availableModels']>> = {
  'claude-code': [{ id: 'sonnet', label: 'Sonnet' }, { id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }],
  codex: [{ id: 'gpt-5.4', label: 'GPT-5.4' }, { id: 'gpt-5.4-mini', label: 'GPT-5.4 mini' }],
  antigravity: []
}
const CUSTOM_MODEL = '*custom*'

function modelChoices(engine: SignInEngine, models: Props['models']) {
  return models?.length ? models : PRESETS[engine]
}

interface Props {
  engine: SignInEngine
  models?: EngineStatus['availableModels']
  preference?: CliPreference
  disabled: boolean
  onChange: (preference: CliPreference) => void
}

export function CliPreferences({ engine, models, preference, disabled, onChange }: Props) {
  const { t } = useTranslation()
  const [custom, setCustom] = useState<string | null>(null)
  const current = preference?.model ?? ''
  const available = modelChoices(engine, models)
  const isCustomModel = current !== '' && !available.some((model) => model.id === current)
  const validCustom = isCliModel(custom?.trim())
  return (
    <fieldset className="cli-preferences" disabled={disabled}>
      <label>
        <span className="sl-t-label">{t('engine.preferences.model')}</span>
        <select className="field" value={custom !== null ? CUSTOM_MODEL : current} onChange={(event) => {
          const model = event.target.value
          if (model === CUSTOM_MODEL) setCustom(current)
          else {
            setCustom(null)
            onChange({ ...preference, model: model || undefined })
          }
        }}>
          <option value="">{t('engine.preferences.default')}</option>
          {available.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          {isCustomModel && <option value={current}>{current}</option>}
          <option value={CUSTOM_MODEL}>{t('engine.preferences.custom')}</option>
        </select>
      </label>
      <label>
        <span className="sl-t-label">{t('engine.preferences.effort')}</span>
        <select className="field" value={preference?.effort ?? ''} onChange={(event) => {
          const value = event.target.value
          onChange({ ...preference, effort: isCliEffort(engine, value) ? value : undefined })
        }}>
          <option value="">{t('engine.preferences.default')}</option>
          {CLI_EFFORTS[engine].map((effort) => <option key={effort} value={effort}>{t(`engine.preferences.level.${effort}`)}</option>)}
        </select>
      </label>
      {custom !== null && (
        <form className="cli-preferences__custom" onSubmit={(event) => {
          event.preventDefault()
          if (!validCustom) return
          onChange({ ...preference, model: custom.trim() })
          setCustom(null)
        }}>
          <label>
            <span className="sl-t-label">{t('engine.preferences.customLabel')}</span>
            <input className="field" autoComplete="off" spellCheck={false} maxLength={120} value={custom} onChange={(event) => setCustom(event.target.value)} />
          </label>
          <div className="screen__actions">
            <button className="sl-btn sl-btn--sm" type="submit" disabled={!validCustom}>{t('engine.preferences.save')}</button>
            <button className="sl-btn sl-btn--sm sl-btn--quiet" type="button" onClick={() => setCustom(null)}>{t('engine.preferences.cancel')}</button>
          </div>
        </form>
      )}
    </fieldset>
  )
}

export function CliQuickSwitch(props: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const id = useId()
  const expanded = open && !props.disabled
  const fallback = t('engine.preferences.default')
  const model = modelChoices(props.engine, props.models).find(({ id }) => id === props.preference?.model)?.label ?? props.preference?.model ?? fallback
  const effort = props.preference?.effort ? t(`engine.preferences.level.${props.preference.effort}`) : fallback
  return (
    <div className="cli-quick-switch">
      <button className="sl-btn sl-btn--sm" type="button" disabled={props.disabled} aria-expanded={expanded} aria-controls={id} onClick={() => setOpen(!open)}>
        {t('engine.preferences.quick', { model, effort })}
      </button>
      <div id={id} hidden={!expanded}>
        {expanded && <CliPreferences {...props} />}
      </div>
    </div>
  )
}
