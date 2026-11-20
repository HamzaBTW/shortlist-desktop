import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanWindowMode, miniScreen, type MiniState } from '../src/shared/mini.ts'

const base: MiniState = { job: null, feedback: false, stored: false, busyElsewhere: false }
const job = (over: Partial<NonNullable<MiniState['job']>> = {}): NonNullable<MiniState['job']> => ({ phase: 'running', asksToProceed: false, documents: [], ...over })

test('window modes: only mini and full are accepted', () => {
  assert.equal(cleanWindowMode('mini'), 'mini')
  assert.equal(cleanWindowMode('full'), 'full')
  for (const bad of ['', 'MINI', 'maximized', null, undefined, 1, {}, ['mini']]) assert.equal(cleanWindowMode(bad), null)
})

test('no job: the offer, or the busy notice while another job runs', () => {
  assert.equal(miniScreen(base), 'offer')
  assert.equal(miniScreen({ ...base, busyElsewhere: true }), 'busy')
})

test('a running job shows the checking screen, and Stop opens the note box', () => {
  assert.equal(miniScreen({ ...base, job: job() }), 'checking')
  assert.equal(miniScreen({ ...base, job: job(), feedback: true }), 'feedback')
  // The note box stays open even after the stopped run has ended as failed.
  assert.equal(miniScreen({ ...base, job: job({ phase: 'failed' }), feedback: true }), 'feedback')
})

test('a finished fit check asks to prepare; finished drafts show the documents', () => {
  assert.equal(miniScreen({ ...base, job: job({ phase: 'waiting', asksToProceed: true }) }), 'fit')
  assert.equal(miniScreen({ ...base, job: job({ phase: 'waiting', documents: ['cv/a.pdf'] }) }), 'done')
})

test('a finished run with nothing to show, or a failed run, is the failed screen', () => {
  assert.equal(miniScreen({ ...base, job: job({ phase: 'waiting' }) }), 'failed')
  assert.equal(miniScreen({ ...base, job: job({ phase: 'failed' }) }), 'failed')
})

test('stored and Not now show the stored screen and never run anything', () => {
  assert.equal(miniScreen({ ...base, stored: true }), 'stored')
  assert.equal(miniScreen({ ...base, job: job({ phase: 'notNow' }) }), 'stored')
})
