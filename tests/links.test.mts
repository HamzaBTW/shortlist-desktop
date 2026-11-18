import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstWebLink, postingLink } from '../src/shared/links.ts'

test('finds the first web link and trims punctuation', () => {
  assert.equal(firstWebLink('See https://jobs.uber.com/en/, thanks'), 'https://jobs.uber.com/en/')
  assert.equal(firstWebLink('https://x.com/a (ranked by /rank; job key: k)'), 'https://x.com/a')
  assert.equal(firstWebLink('javascript:alert(1)'), null)
  assert.equal(firstWebLink('no link here'), null)
})

test('the tracker source wins, then the pasted input', () => {
  assert.equal(postingLink('https://a.com/1', 'https://b.com/2'), 'https://a.com/1')
  assert.equal(postingLink('', 'https://b.com/2'), 'https://b.com/2')
  assert.equal(postingLink(undefined, 'pasted job text'), null)
})

test('recognises Indeed hosts the way the framework does, and nothing look-alike', async () => {
  const { isIndeedHost, isIndeedLink } = await import('../src/shared/links.ts')
  for (const h of ['indeed.com', 'www.indeed.com', 'ae.indeed.com', 'to.indeed.com', 'indeed.co.uk', 'indeed.fr']) assert.equal(isIndeedHost(h), true, h)
  for (const h of ['notindeed.com', 'indeed.com.evil.example', 'evil-indeed.com', 'indeed.example.com', 'example.com', '']) assert.equal(isIndeedHost(h), false, h)
  assert.equal(isIndeedLink('https://ae.indeed.com/viewjob?jk=1908d2256c8e5456&utm_source=google_jobs_apply'), true)
  assert.equal(isIndeedLink('  https://to.indeed.com/aatbbdqm48bv \n'), true)
  assert.equal(isIndeedLink('https://jobs.uber.com/en/'), false)
  assert.equal(isIndeedLink('see https://ae.indeed.com/viewjob?jk=1908d2256c8e5456 for details'), false, 'a link inside other text')
  assert.equal(isIndeedLink('AI Intern at Indeed'), false)
})

test('a job added with a link keeps it apart from the text; the tracker still wins', async () => {
  const { postingLink: pl } = await import('../src/shared/links.ts')
  assert.equal(pl(undefined, 'pasted text', 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456'), 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456')
  assert.equal(pl('https://a.com/1', 'pasted text', 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456'), 'https://a.com/1')
  assert.equal(pl(undefined, 'see https://b.com/2', null), 'https://b.com/2')
})
