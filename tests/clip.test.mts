import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLIP_MARKER, MAX_CLIP_CHARS, MAX_DESCRIPTION, clipInput, clipOffer, parseClip } from '../src/shared/clip.ts'

const BODY =
  'We are looking for an AI intern to explore generative AI and build small prototypes with Python. You will research new tools, support model testing, help build chatbots and automation, and work with APIs under the guidance of a senior engineer.'
const block = (head: string[], body = BODY): string => [CLIP_MARKER, ...head, '---', body].join('\n')

test('reads a valid block', () => {
  const clip = parseClip(block(['Title: AI Intern', 'Company: Acme', 'Location: Dubai', 'Link: https://ae.indeed.com/viewjob?jk=1908d2256c8e5456&utm_source=x']))
  assert.deepEqual(clip, {
    title: 'AI Intern',
    company: 'Acme',
    location: 'Dubai',
    link: 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456',
    description: BODY
  })
})

test('accepts CRLF line ends and a leading byte-order mark', () => {
  const text = '﻿' + block(['Title: AI Intern']).replace(/\n/g, '\r\n')
  assert.equal(parseClip(text)?.title, 'AI Intern')
})

test('anything that is not a block is ignored', () => {
  assert.equal(parseClip('just some copied text'), null)
  assert.equal(parseClip(''), null)
  assert.equal(parseClip(42), null)
  assert.equal(parseClip(null), null)
  assert.equal(parseClip('SHORTLIST-CLIP/2\nTitle: x\n---\n' + BODY), null, 'another version is not read')
  assert.equal(parseClip(`${BODY}\n${CLIP_MARKER}\nTitle: x\n---\n${BODY}`), null, 'the marker must be the first line')
  assert.equal(parseClip(`${CLIP_MARKER}\nTitle: AI Intern\n${BODY}`), null, 'no separator line')
})

test('refuses a block that is too long before reading it, and one with no real text', () => {
  assert.equal(parseClip(block(['Title: x'], 'a'.repeat(MAX_CLIP_CHARS + 1))), null)
  assert.equal(parseClip(block(['Title: AI Intern'], 'too short')), null)
  assert.equal(parseClip(block(['Company: Acme'])), null, 'a title is required')
})

test('a short preview cut off with an ellipsis is not a posting', () => {
  const preview = 'We are seeking motivated AI Interns who are eager to gain hands-on experience in Artificial Intelligence, Machine learning and generative AI across real projects, working with senior engineers on prototypes and internal tools for clients across the region\u2026'
  assert.ok(preview.length > 200)
  assert.equal(parseClip(block(['Title: AI Intern'], preview)), null)
  assert.equal(parseClip(block(['Title: AI Intern'], preview.replace('\u2026', '...'))), null)
  assert.ok(parseClip(block(['Title: AI Intern'], preview.replace('\u2026', '.'))), 'the same text ending in a full stop is fine')
})

test('caps the description so the input stays under the run limit', () => {
  const clip = parseClip(block(['Title: AI Intern'], 'word '.repeat(30_000)))
  assert.ok(clip)
  assert.ok(clip.description.length <= MAX_DESCRIPTION)
  const offer = clipOffer(block(['Title: AI Intern', 'Company: Acme', 'Location: Dubai'], 'word '.repeat(30_000)))
  assert.ok(offer && offer.input.length < 60_000)
})

test('header values are one line and the first occurrence of a key wins', () => {
  const clip = parseClip(block(['Title: AI Intern', 'Title: Another', 'Unknown: ignored', 'Company:   Acme   Ltd  ']))
  assert.equal(clip?.title, 'AI Intern')
  assert.equal(clip?.company, 'Acme Ltd')
})

test('control characters and bidirectional overrides are removed everywhere', () => {
  const clip = parseClip(block(['Title: AI\u0007 Intern‮', 'Company: Ac​me'], `${BODY}\u0000‭more text here to be sure`))
  assert.equal(clip?.title, 'AI Intern')
  assert.ok(!/[\u0000‭‮]/.test(clip!.description))
})

test('the link is kept only when it is a clean https address', () => {
  const link = (value: string) => parseClip(block(['Title: AI Intern', `Link: ${value}`]))?.link
  assert.equal(link('https://www.indeed.com/viewjob?jk=1908d2256c8e5456'), 'https://www.indeed.com/viewjob?jk=1908d2256c8e5456')
  assert.equal(link('https://ae.indeed.com/jobs?q=ai&vjk=1908D2256C8E5456&utm=1'), 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456')
  assert.equal(link('https://ae.indeed.com/viewjob'), 'https://ae.indeed.com/viewjob')
  assert.equal(link('http://ae.indeed.com/viewjob?jk=1908d2256c8e5456'), null, 'http')
  assert.equal(link('https://careers.example.com/jobs/7?gh_jid=9&utm_source=x&fbclid=1#apply'), 'https://careers.example.com/jobs/7?gh_jid=9', 'another site: tracking and fragment dropped')
  assert.equal(link('https://u:p@careers.example.com/jobs/7'), 'https://careers.example.com/jobs/7', 'login part dropped')
  for (const local of ['https://localhost/jobs', 'https://intranet/jobs', 'https://192.168.1.5/jobs', 'https://[::1]/jobs', 'https://printer.local/jobs']) assert.equal(link(local), null, local)
  assert.equal(link('https://careers.example.com/' + 'a'.repeat(600)), null, 'too long')
  assert.equal(link('javascript:alert(1)'), null)
  assert.equal(link('not a link'), null)
  assert.equal(parseClip(block(['Title: AI Intern']))?.link, null, 'no link line')
})

test('the text for /apply starts with the job name and never holds the link', () => {
  const offer = clipOffer(block(['Title: AI Intern', 'Company: Acme', 'Location: Dubai', 'Link: https://ae.indeed.com/viewjob?jk=1908d2256c8e5456']))
  assert.ok(offer)
  assert.equal(offer.input.split('\n')[0], 'AI Intern — Acme')
  assert.ok(offer.input.includes('Location: Dubai'))
  assert.ok(offer.input.includes(BODY))
  assert.ok(!/indeed|https?:/i.test(offer.input.replace(BODY, '')), 'no link or Indeed address outside the posting text')
  assert.equal(offer.link, 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456')
  assert.equal(offer.chars, BODY.length)
})

test('without a company the first line is just the title', () => {
  const clip = parseClip(block(['Title: AI Intern']))
  assert.ok(clip)
  assert.equal(clipInput(clip).split('\n')[0], 'AI Intern')
})

test('a description with a link in it never becomes the job link', () => {
  const offer = clipOffer(block(['Title: AI Intern'], `${BODY} Apply at https://careers.acme.example/jobs/1 today.`))
  assert.ok(offer)
  assert.equal(offer.link, null)
})

test('auto-start only for a job copied while the app was in the background, once, and only when idle', async () => {
  const { shouldAutoStart } = await import('../src/shared/clip.ts')
  const base = { auto: true, ready: true, running: false, atBlur: '', current: 'job A', handled: '' }
  assert.equal(shouldAutoStart(base), true, 'a new job appeared while away')
  assert.equal(shouldAutoStart({ ...base, atBlur: 'job A' }), false, 'it was already on the clipboard when the window was left')
  assert.equal(shouldAutoStart({ ...base, atBlur: 'job B' }), true, 'a different job replaced an older one')
  assert.equal(shouldAutoStart({ ...base, handled: 'job A' }), false, 'never twice')
  assert.equal(shouldAutoStart({ ...base, atBlur: null }), false, 'the window was never left')
  assert.equal(shouldAutoStart({ ...base, current: '' }), false, 'nothing on the clipboard')
  assert.equal(shouldAutoStart({ ...base, auto: false }), false, 'switched off')
  assert.equal(shouldAutoStart({ ...base, running: true }), false, 'one run at a time')
  assert.equal(shouldAutoStart({ ...base, ready: false }), false, 'folder or engine not ready')
})

test('an engine that is being re-checked still counts as ready if it was ready a moment ago', async () => {
  const { readyToStart } = await import('../src/shared/clip.ts')
  assert.equal(readyToStart({ ready: true, workspaceOk: true, engineState: 'ready', wasReady: true }), true)
  assert.equal(readyToStart({ ready: false, workspaceOk: true, engineState: 'checking', wasReady: true }), true, 'the re-check on focus')
  assert.equal(readyToStart({ ready: false, workspaceOk: true, engineState: 'checking', wasReady: false }), false, 'never ready yet')
  assert.equal(readyToStart({ ready: false, workspaceOk: false, engineState: 'checking', wasReady: true }), false, 'no folder')
  assert.equal(readyToStart({ ready: false, workspaceOk: true, engineState: 'notSignedIn', wasReady: true }), false, 'the check found a problem')
})
