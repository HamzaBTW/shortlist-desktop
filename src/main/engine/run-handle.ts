// What runs.ts needs from any engine, so it stays engine-neutral: the CLI-based engine and the
// built-in API-key engine both implement this (and later CLIs can too).
export interface RunHandle {
  readonly runId: string
  readonly running: boolean
  /** Starts a turn: `prompt` is "/command input" for a new run, or the person's reply when resuming. */
  start(prompt: string, resumeSessionId?: string): void
  /** The person's answer to a permission card. False when no such card is waiting. */
  answer(requestId: string, allow: boolean): boolean
  /** The person's answers to a question form. False when no such form is waiting. */
  answerQuestion(requestId: string, answers: Record<string, string>): boolean
  cancel(): void
}
