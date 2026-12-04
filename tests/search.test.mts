import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { judge } from '../src/main/engine/policy.ts'
import { safeWebLink } from '../src/main/links.ts'
import { parseSeen } from '../src/main/seen.ts'
import { activeWaiting, clearableRanked, rankedSnapshot, revivedRankedKeys, staleSearchJobs, verdictKey } from '../src/shared/search.ts'
import { batchKeys, cleanDropKeys, dropArgs, dropWaiting, type DropDeps } from '../src/main/scrape-drop.ts'
import { buildBoard } from '../src/renderer/src/board.ts'
import { newJob } from '../src/renderer/src/jobs.ts'

const SEEN = JSON.stringify({
  seen: {
    'acme--analyst': {
      title: 'Analyst', company: 'Acme', url: 'https://acme.example/1', status: 'ranked',
      rank_score: 82, rank_verdict: 'strong', rank_date: '2026-10-30', strengths: ['SQL'], gaps: ['Power BI'],
      location_verdict: 'PASS', language_gate: 'FLAG', deadline: '2026-11-15', description: 'x'.repeat(5000)
    },
    'beta--dev': { title: 'Dev', company: 'Beta', url: 'https://beta.example/2', status: 'ranked', rank_score: 61, rank_date: '2026-10-31' },
    'gamma--pm': { title: 'PM', company: 'Gamma', status: 'ranked', rank_score: 90, rank_date: '2026-10-29' },
    'delta--x': { title: 'X', company: 'Delta', status: 'new' },
    'eps--y': { title: 'Y', company: 'Eps', status: 'unreachable' },
    'zeta--z': { title: 'Z', company: 'Zeta', status: 'skipped' },
    'eta--w': { title: 'W', company: 'Eta', status: 'expired', rank_score: 99 },
    broken: 'not an object'
  }
})

test('found jobs: only ranked ones, best first, tracker rows left out, big text not carried', () => {
  const data = parseSeen(SEEN, new Set(['gamma|pm']))
  assert.deepEqual(data.ranked.map((r) => r.company), ['Acme', 'Beta'])
  assert.equal(data.waiting, 2)
  assert.deepEqual(data.waitingKeys, ['delta--x', 'eps--y'])
  assert.equal(data.lastRanked, '2026-10-31')
  const acme = data.ranked[0]!
  assert.equal(acme.score, 82)
  assert.equal(acme.languageGate, 'FLAG')
  assert.deepEqual(acme.gaps, ['Power BI'])
  assert.ok(!('description' in acme))
})

test('reading the web: allowed only when the setting says so', () => {
  assert.deepEqual(judge('WebFetch', { url: 'https://x.example' }, '/ws', { allowWeb: true }), { decision: 'allow' })
  assert.deepEqual(judge('WebSearch', { query: 'jobs' }, '/ws', { allowWeb: true }), { decision: 'allow' })
  assert.deepEqual(judge('WebFetch', { url: 'https://x.example' }, '/ws'), { decision: 'ask' })
  // Never widens anything else.
  assert.equal(judge('Bash', { command: 'git push' }, '/ws', { allowWeb: true }).decision, 'deny')
})

test('board: a ranked job shows in Shortlisted once added, and goes when its application starts', () => {
  const ranked = parseSeen(SEEN, new Set()).ranked
  const picks = { 'acme--analyst': 'board', 'beta--dev': 'hidden' } as const
  let cards = buildBoard([], [], ranked, picks)
  assert.deepEqual(cards.map((c) => c.key), ['ranked-acme--analyst'])
  const started = { ...newJob('j1', 'https://acme.example/1', 'r1'), rankedKey: 'acme--analyst' }
  cards = buildBoard([], [started], ranked, picks)
  assert.deepEqual(cards.map((c) => c.key), ['j1'])
  // Search and status-update jobs never become cards.
  const search = newJob('s1', '/scrape', 'r2', 1, 'search')
  assert.deepEqual(buildBoard([], [search], ranked, {}).length, 0)
})

test('only plain web links reach the browser', () => {
  assert.equal(safeWebLink('https://jobs.example/1?a=b'), 'https://jobs.example/1?a=b')
  assert.equal(safeWebLink('http://jobs.example'), 'http://jobs.example/')
  for (const bad of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'ms-settings:', 'https://user:pw@x.example', '', 42, 'x'.repeat(3000)]) {
    assert.equal(safeWebLink(bad), null, String(bad).slice(0, 30))
  }
})

const MIX = JSON.stringify({
  seen: {
    a: { title: 'A', company: 'A', portal: 'linkedin', status: 'ranked', rank_score: 70, first_seen: '2026-11-06' },
    b: { title: 'B', company: 'B', portal: 'LinkedIn', status: 'new', first_seen: '2026-11-06' },
    c: { title: 'C', company: 'C', portal: 'freehire-search', status: 'new', first_seen: '2026-11-06' },
    d: { title: 'D', company: 'D', portal: 'whatjobs', status: 'ranked', rank_score: 50, first_seen: '2026-11-06' },
    e: { title: 'E', company: 'E', portal: 'indeed', status: 'skipped', dropped: true, first_seen: '2026-11-06' },
    f: { title: 'F', company: 'F', portal: 'careers: f.example', status: 'new', first_seen: '2026-11-01' },
    g: { title: 'G', company: 'G', status: 'new', first_seen: '2026-11-06' }
  }
})

test('source mix: counts the latest search per source; closed ones and older searches are left out', () => {
  const data = parseSeen(MIX, new Set())
  assert.equal(data.searchedOn, '2026-11-06')
  assert.deepEqual(data.perSource, { linkedin: 2, freehire: 1, indeed: 0, careers: 0, other: 2 })
})

test('source mix: each ranked job carries its source; unknown tags stay as their own text', () => {
  const data = parseSeen(MIX, new Set())
  const by = Object.fromEntries(data.ranked.map((r) => [r.company, r]))
  assert.equal(by['A']!.sourceLabel, 'linkedin')
  assert.equal(by['D']!.sourceLabel, 'other')
  assert.equal(by['D']!.portal, 'whatjobs')
})

test('source mix: no search yet means no counts', () => {
  const data = parseSeen(JSON.stringify({ seen: {} }), new Set())
  assert.equal(data.searchedOn, null)
  assert.deepEqual(data.perSource, { linkedin: 0, freehire: 0, indeed: 0, careers: 0, other: 0 })
})

import { topUpSlots } from '../src/shared/slots.ts'

const GAPS = JSON.stringify({
  seen: {
    one: { title: 'Planner', company: 'Lambda', portal: 'freehire', status: 'new', missing_details: ['location'] },
    three: { title: 'Junior', company: '', portal: 'linkedin', status: 'new', missing_details: ['company', 'location', 'description'] },
    two: { title: 'Clerk', company: 'Mu', portal: 'careers: mu.example', status: 'new', missing_details: ['description', 'location'] },
    twoIndeed: { title: 'Analyst', company: 'Kappa', portal: 'indeed', status: 'new', missing_details: ['apply_link', 'description'] },
    closed: { title: 'Old', company: 'Z', portal: 'linkedin', status: 'skipped', dropped: true, missing_details: ['company'] },
    ranked: { title: 'R', company: 'R', portal: 'linkedin', status: 'ranked', rank_score: 60, missing_details: ['location'] },
    clean: { title: 'Fine', company: 'F', portal: 'linkedin', status: 'new' },
    junk: { title: 'J', company: 'J', portal: 'linkedin', status: 'new', missing_details: ['colour', 7] }
  }
})

test('missing details: least complete first, only open new postings, unknown values ignored', () => {
  const data = parseSeen(GAPS, new Set())
  assert.deepEqual(data.incomplete.map((i) => i.key), ['three', 'twoIndeed', 'two', 'one'])
  assert.deepEqual(data.incomplete[0]!.missing, ['company', 'location', 'description'])
  assert.equal(data.incomplete[0]!.sourceLabel, 'linkedin')
  assert.equal(data.incomplete[1]!.sourceLabel, 'indeed')
})

test('a closed posting (skipped by /scrape drop) is gone from the list', () => {
  const after = JSON.parse(GAPS) as { seen: Record<string, Record<string, unknown>> }
  Object.assign(after.seen['three']!, { status: 'skipped', dropped: true })
  assert.ok(!parseSeen(JSON.stringify(after), new Set()).incomplete.some((i) => i.key === 'three'))
})

const S = { linkedin: 5, freehire: 5, indeed: 5, careers: 5 }

test('top-up: freed slots go to the sources that lost none, evenly', () => {
  assert.deepEqual(topUpSlots({ linkedin: 3 }, S, 'share'), { linkedin: 0, freehire: 1, indeed: 1, careers: 1 })
  assert.deepEqual(topUpSlots({ indeed: 1 }, S, 'share'), { linkedin: 1, freehire: 0, indeed: 0, careers: 0 })
  assert.deepEqual(topUpSlots({ linkedin: 2 }, { ...S, careers: 0 }, 'share'), { linkedin: 0, freehire: 1, indeed: 1, careers: 0 })
})

test('top-up: nobody to give to, or nothing freed, means no search', () => {
  assert.equal(topUpSlots({ linkedin: 1 }, { linkedin: 5, freehire: 0, indeed: 0, careers: 0 }, 'share'), null)
  assert.equal(topUpSlots({}, S, 'share'), null)
  assert.equal(topUpSlots({}, S, 'keep'), null)
})

test('top-up: keep fills the same source again, as many as were closed', () => {
  assert.deepEqual(topUpSlots({ indeed: 2, careers: 1 }, S, 'keep'), { linkedin: 0, freehire: 0, indeed: 2, careers: 1 })
})

import { indeedTool } from '../src/main/engine/policy.ts'

const IND = (n: string): string => `mcp__claude_ai_Indeed__${n}`

test('Indeed: searching and reading a posting run without asking', () => {
  for (const command of ['scrape', 'apply', 'rank', undefined]) {
    assert.deepEqual(judge(IND('search_jobs'), { query: 'analyst' }, '/ws', { command }), { decision: 'allow' })
    assert.deepEqual(judge(IND('get_job_details'), { job_id: 'x' }, '/ws', { command }), { decision: 'allow' })
  }
})

test('Indeed: the resume is always refused, in every command', () => {
  for (const command of ['scrape', 'apply', 'rank', 'outcome', undefined]) {
    assert.deepEqual(judge(IND('get_resume'), {}, '/ws', { command, allowWeb: true }), { decision: 'deny', reason: 'indeedResume' })
  }
})

test('Indeed: company details are refused unless the command is /apply, where they ask', () => {
  assert.deepEqual(judge(IND('get_company_data'), { company: 'Acme' }, '/ws', { command: 'apply' }), { decision: 'ask' })
  for (const command of ['scrape', 'rank', 'outcome', undefined]) {
    assert.deepEqual(judge(IND('get_company_data'), { company: 'Acme' }, '/ws', { command }), { decision: 'deny', reason: 'indeedCompany' })
  }
})

test('Indeed: other tools of the connector still ask; look-alike names are not treated as Indeed', () => {
  assert.deepEqual(judge(IND('something_new'), {}, '/ws', { command: 'scrape' }), { decision: 'ask' })
  assert.equal(indeedTool('mcp__claude_ai_Indeed__get_resume'), 'get_resume')
  assert.equal(indeedTool('mcp__indeed__search_jobs'), 'search_jobs')
  assert.equal(indeedTool('mcp__other__search_jobs'), null)
  assert.equal(indeedTool('Bash'), null)
  assert.equal(indeedTool('mcp__other__indeed__x'), null)
  assert.deepEqual(judge('mcp__other__get_resume', {}, '/ws', { command: 'scrape' }), { decision: 'ask' })
})

import { SessionCommands } from '../src/main/session-commands.ts'

test('a resumed turn keeps its command, so /apply can still be asked about Indeed company data', () => {
  const s = new SessionCommands()
  s.remember('sess-apply', 'apply')
  s.remember('sess-scrape', 'scrape')
  const resumed = s.commandFor('sess-apply')
  assert.equal(resumed, 'apply')
  assert.deepEqual(judge('mcp__claude_ai_Indeed__get_company_data', {}, '/ws', { command: resumed }), { decision: 'ask' })
  assert.deepEqual(judge('mcp__claude_ai_Indeed__get_company_data', {}, '/ws', { command: s.commandFor('sess-scrape') }), { decision: 'deny', reason: 'indeedCompany' })
  assert.equal(s.commandFor('unknown'), undefined)
})

test('session commands: oldest forgotten past the cap', () => {
  const s = new SessionCommands()
  for (let i = 0; i < 205; i++) s.remember(`s${i}`, 'apply')
  assert.equal(s.commandFor('s0'), undefined)
  assert.equal(s.commandFor('s204'), 'apply')
})

test('Start fresh clears visible, hidden and started results; only an unstarted board job and cleared ones stay', () => {
  const ranked = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((key) => ({ key }))
  // b hidden; c on the board (not started); d started; e cleared before; g started AND hidden.
  const picks = { b: 'hidden', c: 'board', e: 'cleared', g: 'hidden' } as const
  assert.deepEqual(
    clearableRanked(ranked, picks, new Set(['d', 'g'])).map((r) => r.key),
    ['a', 'b', 'd', 'f', 'g']
  )
  // A started job that was also hidden used to be stuck: it is clearable now, so the button is there.
  assert.deepEqual(clearableRanked([{ key: 'g' }], { g: 'hidden' }, new Set(['g'])).map((r) => r.key), ['g'])
  // Added to the board and then started: the application lives on the board as its own job, so the pick can go.
  assert.deepEqual(clearableRanked([{ key: 'h' }], { h: 'board' }, new Set(['h'])).map((r) => r.key), ['h'])
  assert.deepEqual(clearableRanked([{ key: 'c' }], { c: 'board' }, new Set()), [])
  assert.deepEqual(clearableRanked([], {}, new Set()), [])
})

test('waiting jobs: their keys are listed (dropped ones are not) and Start fresh clears them from the screen', () => {
  const data = parseSeen(JSON.stringify({ seen: { n1: { status: 'new', title: 'A', company: 'X', missing_details: ['salary'] }, n2: { status: 'new', dropped: true }, u1: { status: 'unreachable' }, r1: { status: 'ranked', rank_score: 5, title: 'T', company: 'C' } } }), new Set())
  assert.deepEqual(data.waitingKeys, ['n1', 'u1'])
  assert.equal(data.waiting, 2)
  assert.deepEqual(activeWaiting(data.waitingKeys, { n1: 'cleared' }), ['u1'])
  assert.deepEqual(activeWaiting(data.waitingKeys, { n1: 'cleared', u1: 'cleared' }), [])
  assert.deepEqual(activeWaiting([], {}), [])
})

test('Start fresh removes the finished or failed search reports and blocked cards, never a running search', () => {
  const jobs = [
    { id: '1', kind: 'search', phase: 'waiting' },
    { id: '2', kind: 'search', phase: 'failed' },
    { id: '3', kind: 'apply', phase: 'waiting' },
    { id: '4', kind: 'report', phase: 'waiting' }
  ]
  assert.deepEqual(staleSearchJobs(jobs).map((j) => j.id), ['1', '2'])
  assert.deepEqual(staleSearchJobs([...jobs, { id: '5', kind: 'search', phase: 'running' }]), [])
  assert.deepEqual(staleSearchJobs([]), [])
})

test('closing the waiting jobs: keys are checked and batched, and the framework tool gets them without a shell', async () => {
  assert.equal(cleanDropKeys('x'), null)
  assert.equal(cleanDropKeys([1]), null)
  assert.equal(cleanDropKeys(['a\nb']), null)
  assert.equal(cleanDropKeys(Array(2001).fill('k')), null)
  assert.deepEqual(cleanDropKeys(['a', 'a', 'b,c', '--keys=x']), ['a', '--keys=x']) // duplicates and keys with a comma are left out
  const batches = batchKeys(Array.from({ length: 100 }, (_, i) => `${'k'.repeat(200)}${i}`))
  assert.ok(batches.length > 1)
  assert.equal(batches.flat().length, 100)
  assert.ok(batches.every((b) => b.join(',').length <= 6200))
  assert.deepEqual(dropArgs('/ws/tools/scrape_state.py', ['a', '-b']), ['-I', '/ws/tools/scrape_state.py', 'drop', '--keys=a,-b'])

  const dir = mkdtempSync(join(tmpdir(), 'drop-'))
  mkdirSync(join(dir, 'tools'))
  const calls: string[][] = []
  const deps: DropDeps = {
    findPython: (name) => `/py/${name}`,
    run: async (_py, args) => (calls.push(args), { code: 0, stdout: 'warning\n' + JSON.stringify({ dropped: ['a'], unknown: [], not_dropped: [] }) })
  }
  // No tool in the folder (an older framework): nothing runs, the answer says so.
  assert.deepEqual(await dropWaiting(dir, ['a'], deps), { ok: false, reason: 'unavailable' })
  assert.equal(calls.length, 0)
  writeFileSync(join(dir, 'tools', 'scrape_state.py'), '')
  assert.deepEqual(await dropWaiting(dir, ['a', 'b'], deps), { ok: true, dropped: 1 })
  assert.equal(calls[0]![0], '-I')
  assert.equal(calls[0]!.at(-1), '--keys=a,b')
  assert.deepEqual(await dropWaiting(dir, [], deps), { ok: true, dropped: 0 })
  assert.deepEqual(await dropWaiting(dir, 'nope', deps), { ok: false, reason: 'badInput' })
  // Python missing or failing: reported, never thrown.
  assert.deepEqual(await dropWaiting(dir, ['a'], { ...deps, findPython: () => null }), { ok: false, reason: 'unavailable' })
  assert.deepEqual(await dropWaiting(dir, ['a'], { ...deps, run: async () => ({ code: 1, stdout: '' }) }), { ok: false, reason: 'unavailable' })
  assert.deepEqual(await dropWaiting(dir, ['a'], { ...deps, run: async () => ({ code: 0, stdout: 'not json' }) }), { ok: false, reason: 'unavailable' })
})

test('revivedRankedKeys: a cleared job a run has just ranked comes back; nothing else changes', () => {
  const before = rankedSnapshot([{ key: 'old', rankedOn: '2026-12-01' }, { key: 'same', rankedOn: '2026-12-01' }, { key: 'again', rankedOn: '2026-12-01' }])
  const after = [
    { key: 'old', rankedOn: '2026-12-01' },
    { key: 'same', rankedOn: '2026-12-01' },
    { key: 'again', rankedOn: '2026-12-04' },
    { key: 'fresh', rankedOn: '2026-12-04' },
    { key: 'onBoard', rankedOn: '2026-12-04' },
    { key: 'hid', rankedOn: '2026-12-04' },
    { key: 'plain', rankedOn: '2026-12-04' }
  ]
  const picks = { old: 'cleared', same: 'cleared', again: 'cleared', fresh: 'cleared', onBoard: 'board', hid: 'hidden' } as const
  assert.deepEqual(revivedRankedKeys(before, after, picks), ['again', 'fresh'])
  assert.deepEqual(revivedRankedKeys(new Map(), [], picks), [])
})

test('verdictKey: the band whatever way /rank wrote it', () => {
  for (const [raw, key] of [['Good Fit', 'good'], ['good', 'good'], ['Strong Fit', 'strong'], ['Poor Fit', 'poor'], ['Moderate Fit', 'moderate'], [' Weak fit ', 'weak']] as const) assert.equal(verdictKey(raw), key, raw)
  assert.equal(verdictKey('Maybe'), null)
  assert.equal(verdictKey(''), null)
  assert.equal(verdictKey('Fit'), null)
})
