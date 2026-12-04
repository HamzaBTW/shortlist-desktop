import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { MCP_TEMPLATES, splitArgs, type McpServerView, type McpTemplate } from '../../../shared/mcp'

interface Form {
  template: McpTemplate['id']
  name: string
  transport: 'stdio' | 'http'
  command: string
  args: string
  url: string
  secretEnv: string
  secret: string
  webSearch: boolean
}

const toForm = (t: McpTemplate): Form => ({ template: t.id, name: t.name, transport: t.transport, command: t.command, args: t.args, url: t.url, secretEnv: t.secretEnv, secret: '', webSearch: t.webSearch })

/** Optional MCP servers for the built-in engine: off until the person adds one. */
export function McpPanel() {
  const { t } = useTranslation()
  const [servers, setServers] = useState<McpServerView[]>([])
  const [form, setForm] = useState<Form | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [tests, setTests] = useState<Record<string, string>>({})
  const [testing, setTesting] = useState<string | null>(null)

  useEffect(() => {
    void window.shortlist.listMcpServers().then(setServers)
  }, [])

  const set = (patch: Partial<Form>): void => setForm((f) => (f ? { ...f, ...patch } : f))
  const template = form ? MCP_TEMPLATES.find((x) => x.id === form.template) : undefined

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (!form || saving) return
    setSaving(true)
    setProblem(null)
    const r = await window.shortlist.addMcpServer({
      name: form.name.trim(),
      transport: form.transport,
      webSearch: form.webSearch,
      enabled: false,
      ...(form.transport === 'stdio' ? { command: form.command.trim(), args: splitArgs(form.args), ...(form.secretEnv.trim() ? { secretEnv: form.secretEnv.trim() } : {}) } : { url: form.url.trim() }),
      ...(form.secret.trim() ? { secret: form.secret.trim() } : {})
    })
    setSaving(false)
    if (r.ok) {
      setServers(r.servers)
      setForm(null)
    } else setProblem(r.reason)
  }

  const toggle = async (s: McpServerView): Promise<void> => setServers(await window.shortlist.setMcpEnabled(s.id, !s.enabled))
  const remove = async (s: McpServerView): Promise<void> => {
    setServers(await window.shortlist.removeMcpServer(s.id))
    setTests(({ [s.id]: _gone, ...rest }) => rest)
  }
  const test = async (s: McpServerView): Promise<void> => {
    setTesting(s.id)
    const r = await window.shortlist.testMcpServer(s.id)
    setTesting(null)
    setTests((prev) => ({ ...prev, [s.id]: r.ok ? t('mcp.testOk', { count: r.tools.length, tools: r.tools.join(', ') }) : t(`mcp.testFail.${r.reason}`) }))
  }

  return (
    <section className="sl-tile panel" aria-labelledby="mcp-title">
      <h2 id="mcp-title" className="sl-t-title">
        {t('mcp.title')}
      </h2>
      <p className="sl-t-sm">{t('mcp.intro')}</p>
      <p className="sl-t-sm">{t('mcp.privacy')}</p>

      {servers.length === 0 && !form && <p className="sl-t-sm">{t('mcp.none')}</p>}

      {servers.map((s) => (
        <div key={s.id} className="mcp-server">
          <div className="setting-row">
            <span className="sl-col">
              <span id={`mcp-${s.id}`} className="setting-row__label">
                {s.name}
              </span>
              <span className="sl-t-sm">
                {t(`mcp.transport.${s.transport}`)}
                {s.webSearch ? ` · ${t('mcp.webSearchTag')}` : ''}
                {s.hasSecret ? ` · ${t('mcp.secretSaved')}` : ''}
              </span>
              <span className="sl-t-sm mcp-server__where">{s.transport === 'stdio' ? [s.command, ...s.args].join(' ') : s.url}</span>
            </span>
            <button type="button" role="switch" className="sl-switch" aria-checked={s.enabled} aria-labelledby={`mcp-${s.id}`} onClick={() => void toggle(s)} />
          </div>
          <div className="screen__actions">
            <button type="button" className="sl-btn" disabled={testing === s.id} onClick={() => void test(s)}>
              {testing === s.id ? t('mcp.testing') : t('mcp.test')}
            </button>
            <button type="button" className="sl-btn" onClick={() => void remove(s)}>
              {t('mcp.remove')}
            </button>
          </div>
          {tests[s.id] && (
            <p className="sl-t-sm" role="status">
              {tests[s.id]}
            </p>
          )}
        </div>
      ))}

      {!form && (
        <div className="mcp-templates">
          <span className="setting-row__label">{t('mcp.addTitle')}</span>
          <div className="screen__actions">
            {MCP_TEMPLATES.map((x) => (
              <button
                key={x.id}
                type="button"
                className="sl-btn"
                onClick={() => {
                  setProblem(null)
                  setForm(toForm(x))
                }}
              >
                {t(`mcp.template.${x.id}`)}
              </button>
            ))}
          </div>
        </div>
      )}

      {form && (
        <form className="key-form" onSubmit={(e) => void submit(e)}>
          <label className="sl-col">
            <span className="sl-t-sm">{t('mcp.field.name')}</span>
            <input className="field" autoComplete="off" spellCheck={false} value={form.name} onChange={(e) => set({ name: e.target.value })} />
          </label>
          {form.transport === 'stdio' ? (
            <>
              <p className="sl-t-sm">{t('mcp.stdioWarning')}</p>
              <label className="sl-col">
                <span className="sl-t-sm">{t('mcp.field.command')}</span>
                <input className="field" autoComplete="off" spellCheck={false} value={form.command} onChange={(e) => set({ command: e.target.value })} />
              </label>
              <label className="sl-col">
                <span className="sl-t-sm">{t('mcp.field.args')}</span>
                <input className="field" autoComplete="off" spellCheck={false} value={form.args} onChange={(e) => set({ args: e.target.value })} />
              </label>
              <label className="sl-col">
                <span className="sl-t-sm">{t('mcp.field.secretEnv')}</span>
                <input className="field" autoComplete="off" spellCheck={false} placeholder="BRAVE_API_KEY" value={form.secretEnv} onChange={(e) => set({ secretEnv: e.target.value })} />
              </label>
            </>
          ) : (
            <label className="sl-col">
              <span className="sl-t-sm">{t('mcp.field.url')}</span>
              <input className="field" autoComplete="off" spellCheck={false} placeholder="https://example.com/mcp" value={form.url} onChange={(e) => set({ url: e.target.value })} />
            </label>
          )}
          <label className="sl-col">
            <span className="sl-t-sm">{form.transport === 'stdio' ? t('mcp.field.secretValue') : t('mcp.field.token')}</span>
            <input className="field" type="password" autoComplete="off" spellCheck={false} value={form.secret} onChange={(e) => set({ secret: e.target.value })} />
          </label>
          {template?.needsSecret && <p className="sl-t-sm">{t('mcp.needsKey')}</p>}
          <div className="setting-row">
            <span id="mcp-web-label" className="setting-row__label">
              {t('mcp.field.webSearch')}
            </span>
            <button type="button" role="switch" className="sl-switch" aria-checked={form.webSearch} aria-labelledby="mcp-web-label" onClick={() => set({ webSearch: !form.webSearch })} />
          </div>
          <p className="sl-t-sm">{t('mcp.field.webSearchNote')}</p>
          <div className="screen__actions">
            <button type="submit" className="sl-btn sl-btn--primary" disabled={saving}>
              {t('mcp.save')}
            </button>
            <button type="button" className="sl-btn" onClick={() => setForm(null)}>
              {t('mcp.cancel')}
            </button>
          </div>
        </form>
      )}

      {problem && (
        <p className="sl-t-sm" role="alert">
          {t(`mcp.problem.${problem}`)}
        </p>
      )}
    </section>
  )
}
