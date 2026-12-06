// "Set up a new folder": which copy of the job-search framework to make, pinned to a commit
// tested with this Shortlist release. Re-pin both right before tagging a release.
// The addresses are fixed here; the screens only ever pass a region.

export const REGIONS = ['uae', 'elsewhere'] as const
export type Region = (typeof REGIONS)[number]

export interface FrameworkPin {
  url: string
  /** Full commit hash the new folder is set to. */
  commit: string
}

export const FRAMEWORKS: Record<Region, FrameworkPin> = {
  // The UAE edition (fork), master as of 2026-12-06 (upstream 3de6040 merge plus the fork's UAE adaptations).
  uae: { url: 'https://github.com/HamzaBTW/ai-job-search.git', commit: '7ca2b7983001062b35f21ff51dae74a7805f6117' },
  // Upstream master as of 2026-12-06 (post-v2.2.0 posting-guard, rank, upskill and template fixes).
  elsewhere: { url: 'https://github.com/ai-job-search-dev/ai-job-search.git', commit: '3de60409b24e11a2153086a5a626030ca96ceb2e' }
}

export function isRegion(value: unknown): value is Region {
  return typeof value === 'string' && (REGIONS as readonly string[]).includes(value)
}

/** Why setting up a new folder stopped. 'partial' means files were copied before it stopped. */
export type SetupProblem = 'noFolder' | 'notEmpty' | 'noGit' | 'oldGit' | 'cloneFailed' | 'pinFailed' | 'checkFailed' | 'busy'

export type NewFolderResult =
  | { ok: true; path: string }
  | { ok: false; problem: SetupProblem; partial: boolean }
