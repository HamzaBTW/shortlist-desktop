import assert from 'node:assert/strict'
import { test } from 'node:test'
import { miniBounds, miniScreen, MINI_FRAME, MINI_SIZE, type MiniState } from '../src/shared/mini.ts'

const base: MiniState = { job: null, feedback: false, stored: false, busyElsewhere: false }
const job = (over: Partial<NonNullable<MiniState['job']>> = {}): NonNullable<MiniState['job']> => ({ phase: 'running', asksToProceed: false, documents: [], ...over })

test('the compact window sits in the bottom-right corner of the work area, inside it', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 }
  const b = miniBounds(area)
  assert.deepEqual(b, { width: MINI_SIZE.width, height: MINI_SIZE.height, x: 1920 - MINI_SIZE.width - 16, y: 1040 - MINI_SIZE.height - 16 })
  // A second screen to the right, and a small screen: still inside the area.
  const second = miniBounds({ x: 1920, y: 0, width: 1280, height: 400 })
  assert.equal(second.x + second.width, 1920 + 1280 - 16)
  assert.equal(second.height, 400 - 32)
  assert.ok(second.y >= 0)
  assert.equal(MINI_FRAME, 'shortlist-mini')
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
