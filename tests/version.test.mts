import assert from 'node:assert/strict'
import { test } from 'node:test'
import { versionLabel } from '../src/shared/version.ts'

test('the version label shows the number, and the build code and dev mark when there are any', () => {
  assert.equal(versionLabel({ version: '0.1.0' }), 'v0.1.0')
  assert.equal(versionLabel({ version: '0.1.0', build: '', packaged: true }), 'v0.1.0')
  assert.equal(versionLabel({ version: '0.1.0', build: 'a1b2c3d', packaged: true }), 'v0.1.0 (a1b2c3d)')
  assert.equal(versionLabel({ version: '0.1.0', build: 'a1b2c3d', packaged: false }), 'v0.1.0 (a1b2c3d, dev)')
  assert.equal(versionLabel({ version: '0.2.0', packaged: false }), 'v0.2.0 (dev)')
})
