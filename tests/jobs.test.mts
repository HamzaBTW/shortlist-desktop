import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyEvent, asksToProceed, continued, newJob, parseScore, named, parseVerdict, titleFor } from '../src/renderer/src/jobs.ts'
import { isPageReport } from '../src/shared/links.ts'

test('titles: the site for a link, the first line for text', () => {
  assert.equal(titleFor('https://www.uber.com/global/en/careers/list/123/'), 'uber.com')
  assert.equal(titleFor('\n\nData Analyst - Acme\nDubai\n...'), 'Data Analyst - Acme')
  assert.equal(titleFor('x'.repeat(80)).length, 58)
  assert.equal(titleFor('javascript:alert(1)'), 'javascript:alert(1)')
})

test('fit score in its usual shapes', () => {
  assert.equal(parseScore('**Overall fit score: 57/100** - moderate fit'), 57)
  assert.equal(parseScore('Overall fit score 7.5/10 (strong fit)'), 75)
  assert.equal(parseScore('Salary 12/10 days... fit score: 82 / 100'), 82)
  assert.equal(parseScore('Skills 4/5. No score here'), null)
  assert.equal(parseScore('fit score 140/100'), null)
})

test('verdict and the proceed question', () => {
  assert.equal(parseVerdict('Recommendation: Moderate fit.'), 'moderate')
  assert.equal(parseVerdict('nothing'), null)
  assert.equal(asksToProceed('Should I proceed with drafting the CV and cover letter for this role?'), true)
  assert.equal(asksToProceed('Continue with this posting?'), false)
})

test('a fit check run, start to the proceed question', () => {
  let job = newJob('j1', 'https://jobs.example.com/1', 'r1')
  const ev = (e: object) => (job = applyEvent(job, { runId: 'r1', ...e } as never))
  ev({ type: 'session', sessionId: 's1' })
  ev({ type: 'tool', tool: 'Agent' })
  ev({ type: 'tool', tool: 'Read' })
  ev({ type: 'tool', tool: 'Read' })
  ev({ type: 'permission', ask: { requestId: 'p1', tool: 'Bash', detail: 'python x', kind: 'command' } })
  assert.equal(job.asks.length, 1)
  ev({ type: 'permissionClosed', requestId: 'p1' })
  assert.equal(job.asks.length, 0)
  ev({ type: 'text', text: '...' })
  assert.deepEqual(job.steps, ['start', 'posting', 'reading', 'thinking'])
  ev({ type: 'finished', sessionId: 's1', result: 'Overall fit score: 64/100, moderate fit. Should I proceed with drafting the CV and cover letter for this role?', isError: false })
  assert.equal(job.phase, 'waiting')
  assert.equal(job.score, 64)
  assert.equal(job.verdict, 'moderate')
  assert.equal(job.asksToProceed, true)
  assert.equal(job.runId, null)
  assert.equal(job.sessionId, 's1')
})

test('events from another run are ignored; later turns keep the score', () => {
  let job = newJob('j1', 'text', 'r1')
  job = applyEvent(job, { type: 'finished', runId: 'r1', sessionId: 's1', result: 'fit score 70/100', isError: false })
  job = continued(job, 'r2')
  job = applyEvent(job, { type: 'tool', runId: 'r1', tool: 'Write' })
  assert.deepEqual(job.steps, ['start'])
  job = applyEvent(job, { type: 'finished', runId: 'r2', sessionId: 's1', result: 'Drafts ready.', isError: false })
  assert.equal(job.score, 70)
  assert.equal(job.asksToProceed, false)
})

test('a failure is kept with its message', () => {
  let job = newJob('j1', 'text', 'r1')
  job = applyEvent(job, { type: 'failed', runId: 'r1', message: 'Claude Code stopped.' })
  assert.equal(job.phase, 'failed')
  assert.equal(job.error, 'Claude Code stopped.')
})

test('files a run wrote are kept on the job and add up across turns', () => {
  let job = newJob('j1', 'https://x.example/job', 'r1')
  job = applyEvent(job, { type: 'documents', runId: 'r1', files: ['cv/a.pdf'] })
  job = applyEvent(job, { type: 'documents', runId: 'r1', files: ['cv/a.pdf', 'cover_letters/b.pdf'] })
  assert.deepEqual(job.documents, ['cv/a.pdf', 'cover_letters/b.pdf'])
  // An event from another run is ignored.
  assert.deepEqual(applyEvent(job, { type: 'documents', runId: 'other', files: ['cv/z.pdf'] }).documents, job.documents)
})

test('a job added from the browser button keeps its link apart from the text and its name from the first line', async () => {
  const { restore } = await import('../src/renderer/src/jobs.ts')
  const { clipOffer, CLIP_MARKER } = await import('../src/shared/clip.ts')
  const offer = clipOffer([CLIP_MARKER, 'Title: AI Intern', 'Company: Acme', 'Link: https://ae.indeed.com/viewjob?jk=1908d2256c8e5456', '---', 'Explore generative AI, large language models and prompt engineering with Python. You will research new tools, support model testing, help build chatbots and automation, and work with APIs under the guidance of a senior engineer.'].join('\n'))
  assert.ok(offer)
  const job = newJob('1', offer.input, 'r1', 5, 'apply', offer.link)
  assert.equal(job.link, 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456')
  assert.ok(!job.input.includes('indeed'))
  assert.equal(job.title, 'AI Intern — Acme')
  // What the store gives back after a restart still has it.
  const back = restore(JSON.parse(JSON.stringify(job)), 'stopped')
  assert.equal(back?.link, 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456')
  assert.equal(newJob('2', 'pasted text', 'r2').link, undefined)
})

test('a linked job is shown by the role and company in the tracker', () => {
  const job = { ...newJob('1', 'Some pasted first line', 'r'), trackerKey: 'k' }
  const row = { matchKey: 'k', company: 'Rockridge', role: 'AI Operations Intern' } as Parameters<typeof named>[1][number]
  assert.equal(named(job, [row]).title, 'AI Operations Intern - Rockridge')
  assert.equal(job.title, 'Some pasted first line')
  assert.equal(named(job, [{ ...row, role: ' ' }]).title, job.title)
  assert.equal(named(job, []).title, job.title)
  assert.equal(named({ ...job, kind: 'outcome' }, [row]).title, job.title)
})

test('a page report is recognised, a posting is not', () => {
  assert.equal(isPageReport(['SHORTLIST-PAGE-REPORT/1', 'host: example.com'].join('\n')), true)
  assert.equal(isPageReport(['https://example.com/job', 'SHORTLIST-PAGE-REPORT/1'].join('\r\n')), true)
  assert.equal(isPageReport(['Data Analyst - Acme', 'Reports on page views.'].join('\n')), false)
  assert.equal(isPageReport(['SHORTLIST-CLIP/1', 'Title: Analyst'].join('\n')), false)
})
