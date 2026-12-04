// Jobs that /scrape found and /rank scored, as the Search & rank screen sees them.
// Read from the folder's job_scraper/seen_jobs.json; the app never writes that file.

import type { SourceLabel } from './slots.ts'

export const DETAILS = ['company', 'location', 'description', 'apply_link'] as const
export type Detail = (typeof DETAILS)[number]

/** A found posting that lacks details the person needs to decide (status new, `missing_details` set by /scrape). */
export interface IncompleteJob {
  key: string
  title: string
  company: string
  portal: string
  sourceLabel: SourceLabel
  missing: Detail[]
}

export interface RankedJob {
  /** The framework's own key for the posting (tools/job_key.py). */
  key: string
  title: string
  company: string
  url: string
  location: string
  deadline: string
  firstSeen: string
  score: number | null
  /** The band /rank gave, e.g. "strong" / "moderate" / "weak". */
  verdict: string
  rankedOn: string
  strengths: string[]
  gaps: string[]
  /** PASS / FAIL / FLAG from /rank's location and language gates. */
  locationVerdict: string
  languageGate: string
  /** posting_guard verdict line, when /rank stored one. */
  guard: string
  /** cli / websearch / connector (Indeed connector entries are never fetched). */
  source: string
  portal: string
  /** One of the four sources, or "other" (then `portal` is the tag to show as text). */
  sourceLabel: SourceLabel
}

export interface SearchData {
  /** False when /scrape has never run in this folder. */
  found: boolean
  ranked: RankedJob[]
  /** Found but not ranked yet (status new or unreachable). */
  waiting: number
  /** The keys of those (the same entries, for Start fresh). */
  waitingKeys: string[]
  /** The most recent rank date, YYYY-MM-DD. */
  lastRanked: string | null
  /** Postings per source from the latest search (entries first seen on the most recent date; closed ones left out). */
  perSource: Record<SourceLabel, number>
  /** The date of that search, YYYY-MM-DD. */
  searchedOn: string | null
  /** Postings missing details, least complete first. Only these can be closed. */
  incomplete: IncompleteJob[]
  error?: 'unreadable' | 'tooLarge'
}

/** What closing the waiting jobs did: how many were closed, or why nothing was (no tool, no Python). */
export type DropWaitingResult = { ok: true; dropped: number } | { ok: false; reason: 'unavailable' | 'badInput' }

/** What the person decided about a ranked job, kept by the app (not in the folder). */
/** 'cleared' = removed by Start fresh: gone from the list, not counted as hidden. */
export type Pick = 'board' | 'hidden' | 'cleared'

/**
 * What Start fresh clears among the ranked jobs: every one listed, visible or hidden, and also one
 * that was started (an application started from it lives on the board as its own job, whatever
 * the pick says). Only a job added to the board and not started yet keeps its pick, because that
 * pick is what puts it on the board. Cleared ones are already gone.
 */
export function clearableRanked<T extends { key: string }>(ranked: T[], picks: Record<string, Pick>, started: Set<string>): T[] {
  return ranked.filter((r) => picks[r.key] !== 'cleared' && !(picks[r.key] === 'board' && !started.has(r.key)))
}

/**
 * The finished or failed search runs Start fresh removes (their report and "blocked for your safety"
 * cards), none at all while a search is still running. A finished turn has the phase 'waiting'.
 */
export function staleSearchJobs<T extends { kind: string; phase: string }>(jobs: T[]): T[] {
  const searches = jobs.filter((j) => j.kind === 'search')
  return searches.some((j) => j.phase === 'running') ? [] : searches
}

/** Found-but-unranked jobs still on screen: the ones Start fresh has not cleared. */
export function activeWaiting(waitingKeys: readonly string[], picks: Record<string, Pick>): string[] {
  return waitingKeys.filter((k) => picks[k] !== 'cleared')
}

/** key -> rankedOn of the ranked jobs on screen, taken before a search or Rank run starts. */
export function rankedSnapshot(ranked: readonly { key: string; rankedOn: string }[]): Map<string, string> {
  return new Map(ranked.map((r) => [r.key, r.rankedOn]))
}

/**
 * Jobs a run has just ranked that an earlier Start fresh had cleared: new to the ranked list, or
 * ranked again on a different date. They come back; a cleared job that did not change stays gone,
 * and a board or hidden pick is never touched.
 */
export function revivedRankedKeys(before: ReadonlyMap<string, string>, after: readonly { key: string; rankedOn: string }[], picks: Record<string, Pick>): string[] {
  return after.filter((r) => picks[r.key] === 'cleared' && (!before.has(r.key) || before.get(r.key) !== r.rankedOn)).map((r) => r.key)
}

const VERDICTS = ['strong', 'good', 'moderate', 'weak', 'poor'] as const
export type VerdictKey = (typeof VERDICTS)[number]

/** /rank writes "Good Fit", "Strong Fit" ...: the band's key, or null for any other wording. */
export function verdictKey(raw: string): VerdictKey | null {
  const k = raw.trim().replace(/\s+fit$/i, '').toLowerCase()
  return (VERDICTS as readonly string[]).includes(k) ? (k as VerdictKey) : null
}
