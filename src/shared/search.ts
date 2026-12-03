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

/** What the person decided about a ranked job, kept by the app (not in the folder). */
/** 'cleared' = removed by Start fresh: gone from the list, not counted as hidden. */
export type Pick = 'board' | 'hidden' | 'cleared'

/**
 * What Start fresh clears: every listed ranked job, visible or hidden, except those already on
 * the board, already started, or cleared earlier. Unranked "Missing details" are not ranked jobs.
 */
export function clearableRanked<T extends { key: string }>(ranked: T[], picks: Record<string, Pick>, started: Set<string>): T[] {
  return ranked.filter((r) => picks[r.key] !== 'cleared' && picks[r.key] !== 'board' && !started.has(r.key))
}
