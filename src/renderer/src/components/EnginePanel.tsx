import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ENGINE_ONE_ENABLED, PROVIDER_META, PROVIDERS, type ProviderId } from '../../../shared/api-key'
import type { CliConfig, CliPreference, EngineSet, EngineStatus, SignInEngine } from '../../../shared/engine'
import { CliPreferences } from './CliPreferences'
import { CLAUDE_CODE_SETUP, ANTIGRAVITY_CLI_SETUP, CODEX_CLI_SETUP } from '../../../shared/health'

interface EnginePanelProps {
  engines: EngineSet | null
  onRecheck: () => void
  /** "Use this engine". Only the person switches engines; the app never does it by itself. */
  onUse: (id: EngineSet['active']) => void
  cliConfig?: CliConfig
  cliBusy?: boolean
  onCliChange?: (engine: SignInEngine, preference: CliPreference) => void
}

const GLYPH: Record<string, string> = { ready: '✓', checking: '●', signedOut: '▲', noKey: '▲', outdated: '▲', notFound: '✕', error: '✕' }
const TONE: Record<string, string> = { ready: 'done', checking: 'active', signedOut: '', noKey: '', outdated: '', notFound: 'failed', error: 'failed' }

function StateLine({ status, name }: { status: EngineStatus | null; name?: string }) {
  const { t } = useTranslation()
  const state = status?.state ?? 'checking'
  return (
    <div className="engine-state" role="status">
      <span className={`sl-glyph${TONE[state] ? ` sl-glyph--${TONE[state]}` : ''}`} aria-hidden="true">
        {GLYPH[state]}
      </span>
      <span>{t(`engine.state.${state}`, { version: status?.version, min: status?.minVersion, name: name ?? t('engine.names.claude-code') })}</span>
    </div>
  )
}

/** The Claude Code program itself is missing or too old: both engines need it. */
function ProgramHelp({ status }: { status: EngineStatus | null }) {
  const { t } = useTranslation()
  const state = status?.state
  if (state !== 'notFound' && state !== 'outdated') return null
  return (
    <>
      <div className="screen__actions">
        <button type="button" className="sl-btn sl-btn--primary" onClick={() => void window.shortlist.openLink(CLAUDE_CODE_SETUP)}>
          {t('health.showMe')}
        </button>
      </div>
      <p className="sl-t-sm">{t(`engine.help.${state}`)}</p>
    </>
  )
}

const CLI_PAGES = { codex: CODEX_CLI_SETUP, antigravity: ANTIGRAVITY_CLI_SETUP } as const

/** Codex CLI and Antigravity CLI: the person's own program, signed in with their own plan or Google account. */
function CliCard({ id, status, active, onUse, preferences }: { id: 'codex' | 'antigravity'; status: EngineStatus | null; active: boolean; onUse: () => void; preferences: ReactNode }) {
  const { t } = useTranslation()
  const state = status?.state ?? 'checking'
  const name = t(`engine.cli.${id}.name`)
  const missing = state === 'notFound' || state === 'outdated'
  return (
    <article className={`sl-engine${active ? ' sl-engine--selected' : ''}`} aria-labelledby={`engine-${id}`}>
      <div className="sl-tile__head">
        <h3 id={`engine-${id}`} className="sl-engine__name">
          {name}
        </h3>
        <span className="sl-badge sl-badge--info">{active ? t('engine.inUse') : t('engine.optional')}</span>
      </div>
      <p className="sl-t-sm">{t(`engine.cli.${id}.privacy`)}</p>
      <StateLine status={status} name={name} />
      {preferences}
      <div className="screen__actions">
        {state === 'signedOut' && (
          <button type="button" className="sl-btn sl-btn--primary" onClick={() => void window.shortlist.signInEngine(id)}>
            {t('engine.signIn')}
          </button>
        )}
        {missing && (
          <button type="button" className="sl-btn sl-btn--primary" onClick={() => void window.shortlist.openLink(CLI_PAGES[id])}>
            {t('health.showMe')}
          </button>
        )}
        {!active && state === 'ready' && (
          <button type="button" className="sl-btn sl-btn--primary" onClick={onUse}>
            {t('engine.use')}
          </button>
        )}
      </div>
      {(state === 'signedOut' || missing) && <p className="sl-t-sm">{t(`engine.cli.${id}.help.${state}`)}</p>}
      <p className="sl-t-sm">{t(`engine.cli.${id}.caveat`)}</p>
    </article>
  )
}

const KEY_PAGES: Record<ProviderId, string | null> = {
  anthropic: 'https://console.anthropic.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  gemini: 'https://aistudio.google.com/apikey',
  openrouter: 'https://openrouter.ai/keys',
  custom: null
}

const KEY_HINTS: Record<ProviderId, string> = {
  anthropic: 'sk-ant-…',
  openai: 'sk-…',
  gemini: 'AIza…',
  openrouter: 'sk-or-…',
  custom: ''
}

function KeyCard({ status, active, onRecheck, onUse }: { status: EngineStatus | null; active: boolean; onRecheck: () => void; onUse: () => void }) {
  const { t, i18n } = useTranslation()
  const key = status?.key
  const [provider, setProvider] = useState<ProviderId>(key?.provider ?? 'anthropic')
  const [draft, setDraft] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  // The provider list follows the engine's own choice until the person picks another one.
  const picked = useRef(false)
  const urlTouched = useRef(false)
  const [model, setModel] = useState('')
  const [fetched, setFetched] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const state = status?.state ?? 'checking'
  const money = (usd: number): string => new Intl.NumberFormat(i18n.language, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(usd)
  const entry = key?.providers?.find((p) => p.provider === provider)
  const isActiveProvider = key?.provider === provider
  const models = [...new Set([...PROVIDER_META[provider].curated, ...fetched])]
  const pageUrl = KEY_PAGES[provider]
  const keyOptional = provider === 'custom'

  useEffect(() => {
    if (!picked.current && key?.provider) setProvider(key.provider)
  }, [key?.provider])

  // A saved custom address is shown, and pre-filled when the key is replaced.
  useEffect(() => {
    if (provider === 'custom' && !urlTouched.current) setBaseUrl(entry?.baseUrl ?? '')
  }, [provider, entry?.baseUrl])

  const pick = (next: ProviderId): void => {
    picked.current = true
    urlTouched.current = false
    setProvider(next)
    setDraft('')
    setBaseUrl('')
    setModel('')
    setFetched([])
    setProblem(null)
  }

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (saving || (!draft.trim() && !keyOptional)) return
    setSaving(true)
    setProblem(null)
    const r = await window.shortlist.saveApiKey({
      provider,
      key: draft.trim(),
      ...(provider === 'custom' ? { baseUrl: baseUrl.trim() } : {}),
      ...(model.trim() ? { model: model.trim() } : {})
    })
    setSaving(false)
    if (r.ok) {
      setDraft('')
      setModel('')
      if (r.models) setFetched(r.models)
      onRecheck()
    } else setProblem(r.reason)
  }

  const remove = async (): Promise<void> => {
    await window.shortlist.removeApiKey(provider)
    onRecheck()
  }

  const loadModels = async (): Promise<void> => {
    const r = await window.shortlist.listApiKeyModels(provider)
    if (r.ok) setFetched(r.models)
    else setProblem(`models.${r.reason}`)
  }

  const useThis = async (): Promise<void> => {
    await window.shortlist.useApiKeyProvider(provider, model.trim() || undefined)
    setModel('')
    onRecheck()
    onUse()
  }

  return (
    <article className={`sl-engine${active ? ' sl-engine--selected' : ''}`} aria-labelledby="engine-key">
      <div className="sl-tile__head">
        <h3 id="engine-key" className="sl-engine__name">
          {t('engine.key.name')}
        </h3>
        {active && <span className="sl-badge sl-badge--info">{t('engine.inUse')}</span>}
      </div>
      <p className="sl-t-sm">{t('engine.key.privacy')}</p>

      <label className="sl-col">
        <span className="sl-t-label">{t('engine.key.provider')}</span>
        <select className="field" value={provider} onChange={(e) => pick(e.target.value as ProviderId)}>
          {PROVIDERS.map((p) => (
            <option key={p} value={p}>
              {t(`engine.key.providers.${p}`)}
              {key?.providers?.find((x) => x.provider === p)?.saved ? ` · ${t('engine.key.savedMark')}` : ''}
            </option>
          ))}
        </select>
      </label>

      {entry?.saved && (
        <>
          <div className="engine-state" role="status">
            <span className={`sl-glyph${entry.ready ? ' sl-glyph--done' : ''}`} aria-hidden="true">
              {entry.ready ? '✓' : '▲'}
            </span>
            <span>
              {entry.last4 ? t('engine.key.saved', { last4: entry.last4 }) : t('engine.key.savedNoKey')}
              {entry.model ? ` · ${entry.model}` : ''}
            </span>
          </div>
          {provider === 'custom' && entry.baseUrl && <p className="sl-t-sm">{t('engine.key.savedUrl', { url: entry.baseUrl })}</p>}
          {entry.spentUsd > 0 && <p className="sl-t-sm">{t('engine.key.spent', { amount: money(entry.spentUsd), date: entry.addedAt })}</p>}
          {!entry.ready && <p className="sl-t-sm">{t('engine.key.needsModel')}</p>}
          <div className="key-form">
            <label className="sl-col">
              <span className="sl-t-label">{t('engine.key.model')}</span>
              <input
                className="field"
                list="engine-models"
                autoComplete="off"
                spellCheck={false}
                placeholder={entry.model ?? t('engine.key.modelPlaceholder')}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
              <datalist id="engine-models">
                {models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </label>
            <div className="screen__actions">
              <button type="button" className="sl-btn" onClick={() => void loadModels()}>
                {t('engine.key.loadModels')}
              </button>
              {(!isActiveProvider || !active || model.trim() !== '') && (
                <button type="button" className="sl-btn sl-btn--primary" disabled={!entry.ready && !model.trim()} onClick={() => void useThis()}>
                  {t('engine.use')}
                </button>
              )}
              <button type="button" className="sl-btn" onClick={() => void remove()}>
                {t('engine.key.remove')}
              </button>
            </div>
          </div>
        </>
      )}

      {key?.storage === 'weak' && !keyOptional ? (
        <p className="sl-t-sm" role="note">
          {t('engine.key.weakStorage')}
        </p>
      ) : (
        <form className="key-form" onSubmit={(e) => void submit(e)}>
          {provider === 'custom' && (
            <label className="sl-col">
              <span className="sl-t-label">{t('engine.key.baseUrl')}</span>
              <input
                className="field"
                autoComplete="off"
                spellCheck={false}
                placeholder="http://localhost:11434/v1"
                value={baseUrl}
                onChange={(e) => {
                  urlTouched.current = true
                  setBaseUrl(e.target.value)
                }}
              />
            </label>
          )}
          <label className="sl-col">
            <span className="sl-t-label">{entry?.saved ? t('engine.key.replace') : t('engine.key.label')}{keyOptional ? ` (${t('engine.key.optionalLocal')})` : ''}</span>
            <input
              type="password"
              className="field"
              autoComplete="off"
              spellCheck={false}
              placeholder={KEY_HINTS[provider]}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              aria-invalid={problem !== null}
            />
          </label>
          {!entry?.saved && (
            <label className="sl-col">
              <span className="sl-t-label">{t('engine.key.model')}</span>
              <input className="field" list="engine-models" autoComplete="off" spellCheck={false} placeholder={PROVIDER_META[provider].defaultModel ?? t('engine.key.modelPlaceholder')} value={model} onChange={(e) => setModel(e.target.value)} />
              <datalist id="engine-models">
                {models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </label>
          )}
          <div className="screen__actions">
            <button type="submit" className="sl-btn sl-btn--primary" disabled={(!draft.trim() && !keyOptional) || saving}>
              {saving ? t('engine.key.checking') : t('engine.key.save')}
            </button>
            {pageUrl && (
              <button type="button" className="sl-btn" onClick={() => void window.shortlist.openLink(pageUrl)}>
                {t('engine.key.getOne')}
              </button>
            )}
          </div>
          <p className="sl-t-sm">{t(`engine.key.how.${provider}`)}</p>
        </form>
      )}
      {problem && (
        <p className="sl-t-sm" role="alert">
          {t(`engine.key.problem.${problem}`)}
        </p>
      )}
      <p className="sl-t-sm">{t('engine.key.billing')}</p>
      {state === 'noKey' && <span className="visually-hidden">{t('engine.state.noKey')}</span>}
    </article>
  )
}

export function EnginePanel({ engines, onRecheck, onUse, cliConfig, cliBusy = false, onCliChange }: EnginePanelProps) {
  const { t } = useTranslation()
  const cc = engines?.claudeCode ?? null
  const ccState = cc?.state ?? 'checking'
  const active = engines?.active ?? 'claude-code'
  const checking = ccState === 'checking'
  const preferences = (engine: SignInEngine, status?: EngineStatus | null) => onCliChange && (
    <CliPreferences engine={engine} models={status?.availableModels} preference={cliConfig?.[engine]} disabled={cliBusy} onChange={(value) => onCliChange(engine, value)} />
  )

  return (
    <section className="sl-tile panel" aria-labelledby="engine-title">
      <div className="sl-tile__head">
        <h2 id="engine-title" className="sl-t-title">
          {t('engine.title')}
        </h2>
        <button type="button" className="sl-btn" onClick={onRecheck} disabled={checking}>
          {t('engine.checkAgain')}
        </button>
      </div>

      <div className="engines">
        {ENGINE_ONE_ENABLED && (
          <article className={`sl-engine${active === 'claude-code' ? ' sl-engine--selected' : ''}`} aria-labelledby="engine-cc">
            <div className="sl-tile__head">
              <h3 id="engine-cc" className="sl-engine__name">
                {t('engine.cc.name')}
              </h3>
              <span className="sl-badge sl-badge--info">{active === 'claude-code' ? t('engine.inUse') : t('engine.recommended')}</span>
            </div>
            <p className="sl-t-sm">{t('engine.cc.privacy')}</p>
            <StateLine status={cc} />
            {preferences('claude-code', cc)}
            <div className="screen__actions">
              {ccState === 'signedOut' && (
                <button type="button" className="sl-btn sl-btn--primary" onClick={() => void window.shortlist.signInEngine('claude-code')}>
                  {t('engine.signIn')}
                </button>
              )}
              {active !== 'claude-code' && ccState === 'ready' && (
                <button type="button" className="sl-btn sl-btn--primary" onClick={() => onUse('claude-code')}>
                  {t('engine.use')}
                </button>
              )}
            </div>
            {ccState === 'signedOut' && <p className="sl-t-sm">{t('engine.help.signedOut')}</p>}
            <ProgramHelp status={cc} />
          </article>
        )}

        <KeyCard status={engines?.apiKey ?? null} active={active === 'api-key'} onRecheck={onRecheck} onUse={() => onUse('api-key')} />

        <CliCard id="codex" status={engines?.codex ?? null} active={active === 'codex'} onUse={() => onUse('codex')} preferences={preferences('codex', engines?.codex)} />
        <CliCard id="antigravity" status={engines?.antigravity ?? null} active={active === 'antigravity'} onUse={() => onUse('antigravity')} preferences={preferences('antigravity', engines?.antigravity)} />
      </div>
    </section>
  )
}
