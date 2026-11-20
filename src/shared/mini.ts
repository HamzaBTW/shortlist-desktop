// The compact "mini" window: which screen it shows, and the window modes the main process accepts.
// Pure functions; the screens and the main process both use them.

export const WINDOW_MODES = ['mini', 'full'] as const
export type WindowMode = (typeof WINDOW_MODES)[number]

/** Only the two known modes are accepted; anything else is refused. */
export function cleanWindowMode(raw: unknown): WindowMode | null {
  return typeof raw === 'string' && (WINDOW_MODES as readonly string[]).includes(raw) ? (raw as WindowMode) : null
}

/** Size of the compact window, in pixels. */
export const MINI_SIZE = { width: 400, height: 560, minWidth: 360, minHeight: 420 } as const

export type MiniScreen =
  /** Step 1: "Do you want to see if this job is good?" */
  | 'offer'
  /** Step 1 while another job is running: the question, with Yes switched off. */
  | 'busy'
  /** The job was stored, or "Not now" was chosen: nothing runs. */
  | 'stored'
  /** Step 2: a run is going (the fit check, or preparing the application). */
  | 'checking'
  /** Step 3: Stop was pressed; "What's wrong?". */
  | 'feedback'
  /** The fit check finished and asks "Prepare application?". */
  | 'fit'
  /** Step 4: CV and cover letter are ready. */
  | 'done'
  /** The run failed or ended without a result the window can show. */
  | 'failed'

export interface MiniJob {
  phase: 'running' | 'waiting' | 'notNow' | 'failed'
  asksToProceed: boolean
  documents?: string[]
}

export interface MiniState {
  /** The job the window is following, if any. */
  job: MiniJob | null
  /** Stop was pressed and the note box is open. */
  feedback: boolean
  /** The job was stored for later (or "Not now"). */
  stored: boolean
  /** Some other job is running. */
  busyElsewhere: boolean
}

export function miniScreen(s: MiniState): MiniScreen {
  if (s.stored) return 'stored'
  if (!s.job) return s.busyElsewhere ? 'busy' : 'offer'
  if (s.feedback) return 'feedback'
  switch (s.job.phase) {
    case 'running':
      return 'checking'
    case 'failed':
      return 'failed'
    case 'notNow':
      return 'stored'
    case 'waiting':
      if (s.job.asksToProceed) return 'fit'
      return (s.job.documents?.length ?? 0) > 0 ? 'done' : 'failed'
  }
}
