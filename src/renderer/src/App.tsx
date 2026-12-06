import type { ReactElement } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { activeEngine, isSignInEngine, type EngineSet } from '../../shared/engine'
import { needsAttention, type ToolCheck } from '../../shared/health'
import type { UpdateStatus } from '../../shared/updates'
import { cleanSettings, DEFAULT_SETTINGS, type RunStartResult, type Settings as SettingsData, type WorkspaceStatus } from '../../shared/ipc'
import { rankedSnapshot, revivedRankedKeys, staleSearchJobs, type IncompleteJob, type Pick, type RankedJob, type SearchData } from '../../shared/search'
import { columnFor, type TrackerData, type TrackerRow } from '../../shared/tracker'
import { readyToStart, shouldAutoStart, type ClipOffer } from '../../shared/clip'
import { AddJobDialog } from './components/AddJobDialog'
import { CliQuickSwitch } from './components/CliPreferences'
import { Launch } from './components/Launch'
import { MiniHost } from './components/MiniHost'
import { MiniWindow } from './components/MiniWindow'
import { StatusDialog, type StatusTarget } from './components/StatusDialog'
import { outcomeRequest, type OutcomeChoice } from './outcome'
import { Sidebar, type Route } from './components/Sidebar'
import { applyEvent, changedRow, continued, named, newJob, restore, rowFor, type Job } from './jobs'
import { Home } from './screens/Home'
import { JobDetail } from './screens/JobDetail'
import { Placeholder } from './screens/Placeholder'
import { RowDetail } from './screens/RowDetail'
import { Search } from './screens/Search'
import { Settings } from './screens/Settings'
import { Wizard } from './screens/Wizard'
import { Profile } from './screens/Profile'
import { Reports } from './screens/Reports'
import { slotsArg, topUpSlots, type Freed, type Source, type SourceLabel } from '../../shared/slots'
import { useTheme } from './useTheme'

export type View = Route | { job: string } | { row: string }

/** The compact window: a copied job being offered, and the job it follows once Yes is chosen. */
interface MiniData {
  offer: ClipOffer
  jobId: string | null
  /** Stop was pressed and the note box is open. */
  feedback: boolean
  /** The job was stored for later (or "Not now"). */
  stored: boolean
  problem: string | null
}

export function App() {
  const { t } = useTranslation()
  const [view, setView] = useState<View>('home')
  const [settings, setSettings] = useState<SettingsData>(DEFAULT_SETTINGS)
  const [workspace, setWorkspace] = useState<WorkspaceStatus | null>(null)
  /** getWorkspace() answered (null then means "no folder saved yet", not "still loading"). */
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  /** The first-run wizard is open. null until settings and folder are known. */
  const [wizard, setWizard] = useState<boolean | null>(null)
  const [setupJobId, setSetupJobId] = useState<string | null>(null)
  const [updateNotice, setUpdateNotice] = useState<UpdateStatus | null>(null)
  /** Bumped when a run ends, so the Profile screen reads its files again. */
  const [runsEnded, setRunsEnded] = useState(0)
  const [engines, setEngines] = useState<EngineSet | null>(null)
  /** The engine that runs the commands (Settings › AI engine). */
  const engine = engines ? activeEngine(engines) : null
  const [health, setHealth] = useState<ToolCheck[] | null>(null)
  const [checkingHealth, setCheckingHealth] = useState(false)
  const [jobs, setJobs] = useState<Job[]>([])
  const [tracker, setTracker] = useState<TrackerData | null>(null)
  const [adding, setAdding] = useState(false)
  const [mini, setMini] = useState<MiniData | null>(null)
  const [updating, setUpdating] = useState<StatusTarget | null>(null)
  const [search, setSearch] = useState<SearchData | null>(null)
  const [picks, setPicks] = useState<Record<string, Pick>>({})
  // Find new jobs: /scrape runs first; when it finishes, /rank starts for the same job.
  // What was ranked before a search or Rank run began, and the latest picks and search data
  // (the run-event handler below is set up once, so it reads these).
  const rankBefore = useRef(new Map<string, Map<string, string>>())
  const searchRef = useRef<SearchData | null>(null)
  const picksRef = useRef<Record<string, Pick>>({})
  const scrapeRuns = useRef(new Map<string, string>())
  // Closing postings: which keys each /scrape drop run was asked to close, and what that frees.
  const closeRuns = useRef(new Map<string, { keys: string[]; sources: Map<string, SourceLabel> }>())
  const [closing, setClosing] = useState<string[]>([])
  const [freed, setFreed] = useState<Freed>({})

  // Tracker rows as they were when each run started, and which job each run belongs to.
  const before = useRef(new Map<string, { jobId: string; rows: TrackerRow[]; linkJobId?: string }>())
  // Last saved version of each job, so only changed jobs are written.
  const saved = useRef(new Map<string, Job>())
  const trackerRef = useRef<TrackerData | null>(null)
  trackerRef.current = tracker

  const recheckEngine = useCallback(() => {
    setEngines((e) => (e ? { ...e, claudeCode: { ...e.claudeCode, state: 'checking' }, apiKey: { ...e.apiKey, state: 'checking' }, codex: { ...e.codex, state: 'checking' }, antigravity: { ...e.antigravity, state: 'checking' } } : e))
    void window.shortlist.detectEngine().then(setEngines)
  }, [])

  /** "Use this engine": the person's choice only; the app never switches by itself. */
  const useEngine = useCallback(
    (id: EngineSet['active']) => {
      void window.shortlist.setSettings({ engine: id }).then((s) => {
        setSettings(s)
        recheckEngine()
      })
    },
    [recheckEngine]
  )

  /** "This computer": at startup and on Check again (not on every focus: it starts several programs). */
  const recheckComputer = useCallback(() => {
    setCheckingHealth(true)
    void window.shortlist
      .checkComputer()
      .then(setHealth)
      .finally(() => setCheckingHealth(false))
  }, [])

  const reloadTracker = useCallback(async (): Promise<TrackerData> => {
    const data = await window.shortlist.readTracker()
    setTracker(data)
    return data
  }, [])

  useEffect(() => {
    searchRef.current = search
  }, [search])
  useEffect(() => {
    picksRef.current = picks
  }, [picks])

  const reloadSearch = useCallback(async (): Promise<SearchData> => {
    const data = await window.shortlist.readSearch()
    setSearch(data)
    return data
  }, [])

  // Settings, engine and run events: once.
  useEffect(() => {
    void window.shortlist.getSettings().then((s) => {
      setSettings(s)
      setSettingsLoaded(true)
    })
    void window.shortlist.getWorkspace().then((w) => {
      setWorkspace(w)
      setWorkspaceLoaded(true)
    })
    recheckEngine()
    recheckComputer()
    const onFocus = (): void => {
      recheckEngine()
      void reloadTracker()
      void reloadSearch()
    }
    window.addEventListener('focus', onFocus)
    const off = window.shortlist.onRunEvent((event) => {
      setJobs((all) => all.map((j) => applyEvent(j, event)))
      if (event.type !== 'finished' && event.type !== 'failed') return
      setRunsEnded((n) => n + 1)
      const closed = closeRuns.current.get(event.runId)
      closeRuns.current.delete(event.runId)
      const snap = rankBefore.current.get(event.runId)
      rankBefore.current.delete(event.runId)
      void reloadSearch().then((data) => {
        // A job Start fresh cleared that this run has now ranked comes back on screen.
        if (snap) {
          const revived = revivedRankedKeys(snap, data.ranked, picksRef.current)
          if (revived.length > 0) {
            setPicks((all) => {
              const next = { ...all }
              for (const k of revived) delete next[k]
              return next
            })
            void window.shortlist.setPicks(revived, null)
          }
        }
        if (!closed) return
        setClosing((c) => c.filter((k) => !closed.keys.includes(k)))
        // Only postings that really left the list free a slot.
        const gone = closed.keys.filter((k) => !data.incomplete.some((i) => i.key === k))
        setFreed((f) => {
          const next = { ...f }
          for (const k of gone) {
            const source = closed.sources.get(k)
            if (source && source !== 'other') next[source as Source] = (next[source as Source] ?? 0) + 1
          }
          return next
        })
      })
      const searchJob = scrapeRuns.current.get(event.runId)
      scrapeRuns.current.delete(event.runId)
      if (searchJob && event.type === 'finished' && !event.isError) {
        // The search found what it could; rank it now.
        const snapshot = rankedSnapshot(searchRef.current?.ranked ?? [])
        void window.shortlist.startRun({ command: 'rank', input: '' }).then((r) => {
          if (r.ok) rankBefore.current.set(r.runId, snapshot)
          if (r.ok) setJobs((all) => all.map((j) => (j.id === searchJob ? { ...continued(j, r.runId), stage: 'rank' } : j)))
        })
      }
      const start = before.current.get(event.runId)
      before.current.delete(event.runId)
      void reloadTracker().then((data) => {
        if (!start) return
        const key = changedRow(start.rows, data.rows)
        const linkId = start.linkJobId
        if (key)
          setJobs((all) =>
            all.map((j) =>
              (j.id === start.jobId && j.kind !== 'outcome') || (linkId && j.id === linkId) ? { ...j, trackerKey: key } : j
            )
          )
      })
    })
    return () => {
      window.removeEventListener('focus', onFocus)
      off()
    }
  }, [recheckEngine, reloadTracker, reloadSearch])

  // Saved jobs and the tracker: whenever the folder changes.
  const wsPath = workspace?.ok ? workspace.path : null
  useEffect(() => {
    saved.current.clear()
    if (!wsPath) {
      setJobs([])
      setTracker(null)
      setSearch(null)
      setPicks({})
      return
    }
    void window.shortlist.listPicks().then(setPicks)
    void reloadSearch()
    void window.shortlist.listJobs().then((raw) => {
      const restored = raw.map((r) => restore(r, t('job.stoppedOnClose'))).filter((j): j is Job => j !== null)
      setJobs(restored)
    })
    void reloadTracker()
  }, [wsPath, reloadTracker, reloadSearch, t])

  // Save jobs that changed.
  useEffect(() => {
    if (!wsPath) return
    for (const job of jobs) {
      if (saved.current.get(job.id) === job) continue
      saved.current.set(job.id, job)
      void window.shortlist.saveJob(job)
    }
  }, [jobs, wsPath])

  useTheme(settings.theme)

  const update = useCallback((patch: Partial<SettingsData>) => {
    setSettings((current) => cleanSettings(patch, current))
    void window.shortlist.setSettings(patch).then(setSettings)
  }, [])

  // First run: open the wizard once settings and the saved folder are known. An install that
  // already has a working folder counts as set up, so the wizard doesn't appear by itself there.
  useEffect(() => {
    if (!settingsLoaded || !workspaceLoaded || wizard !== null) return
    if (!settings.setupDone && workspace?.ok) {
      update({ setupDone: true })
      setWizard(false)
      return
    }
    setWizard(!settings.setupDone)
  }, [settingsLoaded, workspaceLoaded, wizard, settings.setupDone, workspace, update])

  // Update notice: once settings are known, and again when the switch changes. The main process
  // asks GitHub at most once a day and never while the switch is off.
  useEffect(() => {
    if (!settingsLoaded) return
    void window.shortlist.updateStatus().then(setUpdateNotice)
  }, [settingsLoaded, settings.updateCheck])

  const dismissUpdate = (version: string): void => {
    setUpdateNotice((u) => (u ? { ...u, available: null } : u))
    void window.shortlist.dismissUpdate(version)
  }

  const onWizardWorkspace = useCallback((status: WorkspaceStatus | null) => setWorkspace(status), [])

  const runProblem = (r: RunStartResult): string | null => (r.ok ? null : t(`run.refused.${r.reason}`))
  const running = jobs.some((j) => j.phase === 'running')
  const ready = Boolean(workspace?.ok) && engine?.state === 'ready'

  /** link: the posting's own address when the job came from the browser button; it never goes to the command. */
  const addJob = async (input: string, link?: string | null): Promise<string | null> => {
    const rows = (await reloadTracker()).rows
    const r = await window.shortlist.startRun({ command: 'apply', input })
    if (!r.ok) return runProblem(r)
    const id = crypto.randomUUID()
    before.current.set(r.runId, { jobId: id, rows })
    setJobs((all) => [newJob(id, input, r.runId, Date.now(), 'apply', link), ...all])
    setAdding(false)
    setView({ job: id })
    return null
  }

  // A job copied with the browser button while the app was in the background opens the compact window
  // (Settings, on by default) and asks whether to check it. The rules are in shouldAutoStart; whatever
  // it declines is offered in Add a job instead.
  const handledClip = useRef('')
  const clipAtBlur = useRef<string | null>(null)
  const clipNow = useRef({ auto: false, ready: false, miniBusy: false, showOffer: (_offer: ClipOffer): void => {} })
  // The engine is re-checked every time the window gets focus, and while it is "checking" it is not
  // "ready": coming back to the app is exactly when auto-start has to decide. A check that follows a
  // ready state counts as ready; if the engine is really gone the start fails and Add a job opens.
  const wasReady = useRef(false)
  if (engine && engine.state !== 'checking') wasReady.current = ready
  const readyForClip = readyToStart({ ready, workspaceOk: Boolean(workspace?.ok), engineState: engine?.state, wasReady: wasReady.current })
  // The compact window is following a job that is still running (or whose note box is open): a new copy waits.
  const miniJobNow = mini?.jobId ? jobs.find((j) => j.id === mini.jobId) ?? null : null
  const miniBusy = Boolean(mini && (mini.feedback || miniJobNow?.phase === 'running'))
  clipNow.current = {
    auto: settings.autoStartClip,
    ready: readyForClip && wizard === false,
    miniBusy,
    showOffer: (offer) => setMini({ offer, jobId: null, feedback: false, stored: false, problem: null })
  }

  useEffect(() => {
    // A block already on the clipboard at launch is old news.
    void window.shortlist.readClip().then((o) => {
      if (o) handledClip.current = o.input
    })
    const onBlur = (): void => {
      void window.shortlist.readClip().then((o) => {
        clipAtBlur.current = o?.input ?? ''
      })
    }
    const onFocus = (): void => {
      const atBlur = clipAtBlur.current
      clipAtBlur.current = null
      void window.shortlist.readClip().then((offer) => {
        const now = clipNow.current
        // Whether another job is running is not asked here: the compact window says so itself.
        if (!offer || !shouldAutoStart({ auto: now.auto, ready: now.ready, running: false, atBlur, current: offer.input, handled: handledClip.current })) return
        if (now.miniBusy) return
        handledClip.current = offer.input
        now.showOffer(offer)
      })
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  // The compact window is a second window; the main window stays as it is, free to use.
  const miniOpen = mini !== null

  // A job handed over by the browser button's helper (even while the app was closed). It waits until the
  // first-run state is known; then it opens the small window, like a copied job does. If it cannot (the
  // setup wizard is open, the small window is off in Settings, or the small window is busy with another
  // job) the main window is brought forward; the job is still on the clipboard for Add a job.
  const [handoff, setHandoff] = useState<ClipOffer | null>(null)
  useEffect(() => {
    const take = (): void => {
      void window.shortlist.takeHandoff().then((o) => {
        if (o) setHandoff(o)
      })
    }
    take()
    return window.shortlist.onHandoff(take)
  }, [])
  useEffect(() => {
    if (!handoff || wizard === null) return
    setHandoff(null)
    if (wizard || !settings.autoStartClip || miniBusy) {
      if (!miniOpen) void window.shortlist.showMainWindow()
      return
    }
    handledClip.current = handoff.input
    setMini({ offer: handoff, jobId: null, feedback: false, stored: false, problem: null })
  }, [handoff, wizard, settings.autoStartClip, miniBusy, miniOpen])

  const reply = async (job: Job, text: string): Promise<string | null> => {
    if (!job.sessionId) return t('run.refused.badInput')
    const rows = (await reloadTracker()).rows
    const r = await window.shortlist.continueRun({ sessionId: job.sessionId, reply: text })
    if (!r.ok) return runProblem(r)
    before.current.set(r.runId, { jobId: job.id, rows })
    setJobs((all) => all.map((j) => (j.id === job.id ? continued(j, r.runId) : j)))
    return null
  }

  /** Compact window, step 1 -> 2: "Yes, check it" runs /apply on the copied text (a fit check only). */
  const miniYes = async (): Promise<void> => {
    if (!mini) return
    const offer = mini.offer
    const rows = (await reloadTracker()).rows
    const r = await window.shortlist.startRun({ command: 'apply', input: offer.input })
    if (!r.ok) {
      setMini((m) => (m ? { ...m, problem: runProblem(r) } : m))
      return
    }
    const id = crypto.randomUUID()
    before.current.set(r.runId, { jobId: id, rows })
    setJobs((all) => [newJob(id, offer.input, r.runId, Date.now(), 'apply', offer.link), ...all])
    setMini({ offer, jobId: id, feedback: false, stored: false, problem: null })
  }

  /** "Store it for later": a saved job with no run. */
  const miniStore = (): void => {
    if (!mini) return
    const id = crypto.randomUUID()
    const job: Job = { ...newJob(id, mini.offer.input, '', Date.now(), 'apply', mini.offer.link), runId: null, phase: 'notNow', steps: [] }
    setJobs((all) => [job, ...all])
    setMini({ ...mini, jobId: id, stored: true })
  }

  /** Cancel / Start again: the stopped job is removed from the app's own list and the offer comes back. */
  const miniReset = (): void => {
    if (!mini) return
    if (mini.jobId) {
      const id = mini.jobId
      void window.shortlist.deleteJob(id)
      saved.current.delete(id)
      setJobs((all) => all.filter((j) => j.id !== id))
    }
    setMini({ offer: mini.offer, jobId: null, feedback: false, stored: false, problem: null })
  }

  const miniSend = async (note: string): Promise<string | null> => {
    if (!miniJobNow) return null
    if (!miniJobNow.sessionId) return t('mini.noSession')
    const problem = await reply(miniJobNow, note)
    if (!problem) setMini((m) => (m ? { ...m, feedback: false } : m))
    return problem
  }

  /** Wizard step 5: the framework's own /setup, as a job the wizard follows. */
  const startSetup = async (): Promise<string | null> => {
    const r = await window.shortlist.startRun({ command: 'setup', input: '' })
    if (!r.ok) return runProblem(r)
    const id = crypto.randomUUID()
    const job = newJob(id, '/setup', r.runId, Date.now(), 'setup')
    job.title = t('wizard.profile.jobTitle')
    setJobs((all) => [job, ...all])
    setSetupJobId(id)
    return null
  }

  /** Profile screen: /setup (all or one section) or /expand, followed as a job. */
  const runProfile = async (command: 'setup' | 'expand', input: string, title: string): Promise<string | null> => {
    const r = await window.shortlist.startRun({ command, input })
    if (!r.ok) return runProblem(r)
    const id = crypto.randomUUID()
    const job = newJob(id, input ? `/${command} ${input}` : `/${command}`, r.runId, Date.now(), 'setup')
    job.title = title
    setJobs((all) => [job, ...all])
    setView({ job: id })
    return null
  }

  /** Reports: "Refresh skill gaps" runs the framework's upskill skill, followed as a job. */
  const runSkills = async (): Promise<string | null> => {
    const r = await window.shortlist.startRun({ command: 'upskill', input: '' })
    if (!r.ok) return runProblem(r)
    const job = newJob(crypto.randomUUID(), '/upskill', r.runId, Date.now(), 'report')
    job.title = t('reports.jobSkills')
    setJobs((all) => [job, ...all])
    return null
  }

  const recordStatus = async (target: StatusTarget, choice: OutcomeChoice, date: string, note: string): Promise<string | null> => {
    // A job card with no linked tracker row: find its row by company name, so the update changes
    // that row instead of /outcome adding a second one named after the job title.
    if (target.jobId) {
      const title = target.company.toLowerCase()
      const hits = (await reloadTracker()).rows.filter(
        (r) => r.company.trim().length > 1 && title.includes(r.company.trim().toLowerCase()) && columnFor(r.status) !== 'closed'
      )
      if (hits.length === 1) {
        const row = hits[0]!
        const linkId = target.jobId
        setJobs((all) => all.map((j) => (j.id === linkId ? { ...j, trackerKey: row.matchKey } : j)))
        target = { ...target, company: row.company, role: row.role, matchKey: row.matchKey }
      }
    }
    // The quick way first: the framework's own tool records it (no AI, a moment's work).
    const direct = await window.shortlist.recordOutcome({ company: target.company, role: target.role, status: choice, date, note })
    if (direct.ok) {
      await reloadTracker()
      setUpdating(null)
      return null
    }
    // Otherwise (tool or Python missing, no matching row, several rows) /outcome sorts it out.
    const rows = (await reloadTracker()).rows
    const input = outcomeRequest(target.company, target.role, choice, date, note)
    const r = await window.shortlist.startRun({ command: 'outcome', input })
    if (!r.ok) return runProblem(r)
    const id = crypto.randomUUID()
    before.current.set(r.runId, { jobId: id, rows, linkJobId: target.jobId })
    const job = newJob(id, input, r.runId, Date.now(), 'outcome')
    job.title = t('outcome.jobTitle', { company: target.company, status: t(`outcome.choice.${choice}`) })
    job.target = target.matchKey
    setJobs((all) => [job, ...all])
    setUpdating(null)
    return null
  }

  const findJobs = async (input = slotsArg(settings.slots)): Promise<void> => {
    setView('search')
    setFreed({})
    const r = await window.shortlist.startRun({ command: 'scrape', input })
    if (!r.ok) return
    const id = crypto.randomUUID()
    scrapeRuns.current.set(r.runId, id)
    const job = { ...newJob(id, '/scrape', r.runId, Date.now(), 'search'), stage: 'scrape' as const }
    job.title = t('search.jobTitle')
    setJobs((all) => [job, ...all])
  }

  /** The X on a posting with missing details: /scrape drop <key>, run through the engine. */
  const closePosting = async (item: IncompleteJob): Promise<void> => {
    const r = await window.shortlist.startRun({ command: 'scrape', input: `drop ${item.key}` })
    if (!r.ok) return
    closeRuns.current.set(r.runId, { keys: [item.key], sources: new Map([[item.key, item.sourceLabel]]) })
    setClosing((c) => [...c, item.key])
    const job = { ...newJob(crypto.randomUUID(), `/scrape drop ${item.key}`, r.runId, Date.now(), 'search'), stage: 'close' as const }
    job.title = t('search.missing.jobTitle')
    setJobs((all) => [job, ...all])
  }

  /** After closing: search again with the freed slots, either given to other sources or kept on the same ones. */
  const refill = (mode: 'share' | 'keep'): void => {
    const slots = topUpSlots(freed, settings.slots, mode)
    if (slots) void findJobs(slotsArg(slots))
  }

  const rankRest = async (): Promise<void> => {
    const snapshot = rankedSnapshot(searchRef.current?.ranked ?? [])
    const r = await window.shortlist.startRun({ command: 'rank', input: '' })
    if (!r.ok) return
    rankBefore.current.set(r.runId, snapshot)
    const id = crypto.randomUUID()
    const job = { ...newJob(id, '/rank', r.runId, Date.now(), 'search'), stage: 'rank' as const }
    job.title = t('search.jobTitle')
    setJobs((all) => [job, ...all])
  }

  /** "Check my fit" on a ranked job: /apply with its link (and key, for stored Indeed text). */
  const checkRanked = async (r: RankedJob): Promise<void> => {
    const input = r.url
      ? `${r.url} (ranked by /rank; job key: ${r.key})`
      : `${r.title} at ${r.company} (ranked by /rank; job key: ${r.key})`
    const rows = (await reloadTracker()).rows
    const res = await window.shortlist.startRun({ command: 'apply', input })
    if (!res.ok) return
    const id = crypto.randomUUID()
    before.current.set(res.runId, { jobId: id, rows })
    const job = { ...newJob(id, input, res.runId), rankedKey: r.key }
    job.title = r.company ? `${r.title} - ${r.company}` : r.title
    setJobs((all) => [job, ...all])
    setView({ job: id })
  }

  const pick = (key: string, value: Pick | null): void => {
    setPicks((all) => {
      const next = { ...all }
      if (value) next[key] = value
      else delete next[key]
      return next
    })
    void window.shortlist.setPick(key, value)
  }

  /**
   * Start fresh. Everything cleared goes to 'cleared' in the app at once, so the screen drops to zero
   * even if the folder's tool isn't there. The found-but-unranked jobs are also closed in the folder
   * by the framework's own tool, so the next search or Rank doesn't spend time on them again. A
   * finished or failed search's report and blocked-for-safety card go too (never a running one).
   */
  const clearPicks = (rankedKeys: string[], waitingKeys: string[]): void => {
    const keys = [...new Set([...rankedKeys, ...waitingKeys])]
    setPicks((all) => {
      const next = { ...all }
      for (const k of keys) next[k] = 'cleared'
      return next
    })
    void window.shortlist.setPicks(keys, 'cleared')
    if (waitingKeys.length > 0) void window.shortlist.dropWaiting(waitingKeys).then(() => reloadSearch())
    // 'waiting' is a finished turn here (its report is what is on screen); only a running one stays.
    const stale = staleSearchJobs(jobs)
    if (stale.length > 0) {
      for (const j of stale) {
        void window.shortlist.deleteJob(j.id)
        saved.current.delete(j.id)
      }
      setJobs((all) => all.filter((j) => !stale.some((s) => s.id === j.id)))
    }
  }

  const openJob = (id: string): void => {
    const job = jobs.find((j) => j.id === id)
    setView(job?.kind === 'search' ? 'search' : { job: id })
  }

  const notNow = (job: Job): void =>
    setJobs((all) => all.map((j) => (j.id === job.id ? { ...j, phase: 'notNow' } : j)))

  const remove = (job: Job): void => {
    void window.shortlist.deleteJob(job.id)
    saved.current.delete(job.id)
    setJobs((all) => all.filter((j) => j.id !== job.id))
    setView('home')
  }

  // What the screens show; changes are always made to `jobs`, by id.
  const shownJobs = jobs.map((j) => named(j, tracker?.rows ?? []))

  let screen: ReactElement
  const route: Route = typeof view === 'string' ? view : 'home'
  if (typeof view !== 'string' && 'job' in view) {
    const job = shownJobs.find((j) => j.id === view.job)
    const row = job ? rowFor(job, tracker?.rows ?? []) : undefined
    screen = job ? (
      <JobDetail
        job={job}
        row={row ?? null}
        busy={running}
        fitView={settings.fitView}
        onFitView={(fitView) => update({ fitView })}
        onChecklistCheck={(id, value) => setJobs((all) => all.map((current) => current.id === job.id
          ? { ...current, checklistChecked: { ...current.checklistChecked, [id]: value } }
          : current))}
        onReply={reply}
        onNotNow={notNow}
        onRemove={remove}
        onBack={() => setView('home')}
      />
    ) : (
      <Placeholder titleKey="nav.home" />
    )
  } else if (typeof view !== 'string') {
    const row = tracker?.rows.find((r) => r.id === view.row)
    screen = row ? <RowDetail row={row} onBack={() => setView('home')} /> : <Placeholder titleKey="nav.home" />
  } else if (view === 'home') {
    screen = (
      <Home
        workspace={workspace}
        engineReady={engine?.state === 'ready'}
        canAdd={ready && !running}
        jobs={shownJobs}
        tracker={tracker}
        onAddJob={() => setAdding(true)}
        onOpenJob={(id) => setView({ job: id })}
        onOpenRow={(id) => setView({ row: id })}
        ranked={search?.ranked ?? []}
        picks={picks}
        onFindJobs={() => void findJobs()}
        onCheckRanked={(r) => void checkRanked(r)}
        canUpdate={ready && !running}
        onUpdateStatus={setUpdating}
        onNavigate={setView}
        update={updateNotice?.available ?? null}
        onDismissUpdate={dismissUpdate}
      />
    )
  } else if (view === 'search') {
    screen = (
      <Search
        canRun={ready && !running}
        search={search}
        slots={settings.slots}
        closing={closing}
        freed={freed}
        onClose={(i) => void closePosting(i)}
        onRefill={refill}
        onDismissFreed={() => setFreed({})}
        picks={picks}
        job={jobs.filter((j) => j.kind === 'search').sort((a, b) => b.createdAt - a.createdAt)[0] ?? null}
        started={new Set(jobs.map((j) => j.rankedKey).filter((k): k is string => Boolean(k)))}
        onFind={() => void findJobs()}
        onRankRest={() => void rankRest()}
        onCheck={(r) => void checkRanked(r)}
        onPick={pick}
        onClear={clearPicks}
        onSlotsChange={(next) => update({ slots: next })}
      />
    )
  } else if (view === 'settings') {
    screen = (
      <Settings
        settings={settings}
        onChange={update}
        workspace={workspace}
        onWorkspace={setWorkspace}
        engines={engines}
        onRecheckEngine={recheckEngine}
        onUseEngine={useEngine}
        busy={running}
        health={health}
        checkingHealth={checkingHealth}
        onRecheckHealth={recheckComputer}
        onRunSetup={() => setWizard(true)}
        update={updateNotice}
      />
    )
  } else {
    screen =
      view === 'reports' ? (
        <Reports
          workspace={workspace}
          tracker={tracker}
          ready={ready}
          busy={running}
          refreshKey={runsEnded}
          skillsJob={jobs.filter((j) => j.kind === 'report' && j.input === '/upskill').sort((a, b) => b.createdAt - a.createdAt)[0] ?? null}
          onRefreshSkills={runSkills}
          onOpenJob={(id) => setView({ job: id })}
          onFindJobs={() => void findJobs()}
          onNavigate={setView}
        />
      ) : view === 'profile' ? (
        <Profile
          workspace={workspace}
          ready={ready}
          busy={running}
          conversations={jobs.filter((j) => j.kind === 'setup').sort((a, b) => b.createdAt - a.createdAt)}
          refreshKey={runsEnded}
          onRun={runProfile}
          onOpenJob={(id) => setView({ job: id })}
          onNavigate={setView}
        />
      ) : (
        <Placeholder titleKey={`nav.${view}`} />
      )
  }

  const finishWizard = (then?: 'find' | 'add' | 'settings'): void => {
    update({ setupDone: true })
    setWizard(false)
    if (then === 'find') void findJobs()
    else if (then === 'add') {
      setView('home')
      setAdding(true)
    } else setView(then === 'settings' ? 'settings' : 'home')
  }

  // The compact window's content, drawn into its own window (see MiniHost).
  const miniWindow = mini ? (
    <div className="app app--mini">
      <MiniWindow
          offer={mini.offer}
          job={miniJobNow && named(miniJobNow, tracker?.rows ?? [])}
          stored={mini.stored}
          feedback={mini.feedback}
          problem={mini.problem}
          busyElsewhere={jobs.some((j) => j.phase === 'running' && j.id !== mini.jobId)}
          ready={readyForClip}
          preparing={!readyForClip && (!workspaceLoaded || !engine || engine.state === 'checking')}
          onYes={() => void miniYes()}
          onLater={miniStore}
          onStop={() => {
            void window.shortlist.cancelRun()
            setMini({ ...mini, feedback: true })
          }}
          onSend={miniSend}
          onCancelFeedback={miniReset}
          onPrepare={() => (miniJobNow ? reply(miniJobNow, 'Yes, proceed with drafting the CV and cover letter for this role.') : Promise.resolve(null))}
          onNotNow={() => {
            if (miniJobNow) notNow(miniJobNow)
            setMini({ ...mini, stored: true })
          }}
          onClose={() => setMini(null)}
          onOpenApp={() => {
            if (mini.jobId) setView({ job: mini.jobId })
            void window.shortlist.showMainWindow()
            setMini(null)
          }}
          onStartAgain={miniReset}
        />
    </div>
  ) : null
  const miniHost = (
    <MiniHost open={miniOpen} onClosed={() => setMini(null)}>
      {miniWindow}
    </MiniHost>
  )

  if (wizard) {
    return (
      <div className="app app--wizard">
        <Wizard
          engine={engine}
          engines={engines}
          onRecheckEngine={recheckEngine}
          onUseEngine={useEngine}
          health={health}
          checkingHealth={checkingHealth}
          onRecheckHealth={recheckComputer}
          workspace={workspace}
          onWorkspace={onWizardWorkspace}
          setupJob={jobs.find((j) => j.id === setupJobId) ?? null}
          busy={running}
          onStartSetup={startSetup}
          onReply={reply}
          onFinish={finishWizard}
        />
        <Launch ready={workspaceLoaded} />
        {miniHost}
      </div>
    )
  }

  return (
    <div className="app">
      <Sidebar
        route={route}
        onNavigate={setView}
        guide={settings.guide}
        onGuideChange={(guide) => update({ guide })}
        activeJob={shownJobs.find((j) => j.phase === 'running') ?? null}
        onOpenJob={openJob}
        settingsAttention={
          needsAttention(health) ||
          (workspace !== null && !workspace.ok) ||
          (engine !== null && engine.state !== 'ready' && engine.state !== 'checking')
        }
      />
      <main className="app-main">
        {engine && isSignInEngine(engine.engine) && (
          <CliQuickSwitch key={engine.engine} engine={engine.engine} models={engine.availableModels} preference={settings.cliConfig[engine.engine]} disabled={running}
            onChange={(preference) => update({ cliConfig: { [engine.engine]: preference } })} />
        )}
        <div key={typeof view === 'string' ? view : 'job' in view ? `job:${view.job}` : `row:${view.row}`} className="screen-fade">
          {screen}
        </div>
      </main>
      <Launch ready={workspaceLoaded} />
      <AddJobDialog open={adding} onClose={() => setAdding(false)} onSubmit={addJob} handled={handledClip} />
      <StatusDialog target={updating} onClose={() => setUpdating(null)} onSubmit={recordStatus} />
      {miniHost}
    </div>
  )
}
