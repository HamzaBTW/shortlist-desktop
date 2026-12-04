import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const en = JSON.parse(readFileSync('src/renderer/src/locales/en.json', 'utf8'))
const css = readFileSync('src/renderer/src/styles/app.css', 'utf8')

test('Settings tabs and the Search toolbar have all their text, with singular and plural forms', () => {
  for (const id of ['folder', 'engines', 'permissions', 'search', 'app']) assert.ok(en.settings.tabs[id], id)
  for (const key of ['partRanked', 'partHidden', 'partWaiting']) {
    assert.ok(en.search.clear[`${key}_one`] && en.search.clear[`${key}_other`], key)
  }
  assert.ok(en.search.fresh.button_one && en.search.fresh.button_other)
  assert.ok(en.search.missing.summary_one && en.search.missing.summary_other)
  assert.ok(en.nav.collapse && en.nav.expand)
})

test('the layout CSS uses logical properties only (right-to-left ready)', () => {
  const bad = css.match(/^\s*(margin|padding|border)-(left|right)\b|^\s*(left|right)\s*:/gm)
  assert.equal(bad, null, String(bad))
})

test('the layout has the icon rail and the top strip breakpoints', () => {
  assert.match(css, /\.app-side--rail\.sl-side\s*{[^}]*width:\s*72px/)
  assert.match(css, /@media \(max-width: 679px\)/)
})

test('Settings tab badges: folder problems and a not-ready engine, nothing while unknown or checking', async () => {
  const { settingsTabAttention } = await import('../src/shared/settings-tabs.ts')
  const none = { folder: false, engines: false, permissions: false, search: false, app: false }
  assert.deepEqual(settingsTabAttention({ health: null, workspaceOk: null, engineState: null }), none)
  assert.deepEqual(settingsTabAttention({ health: [], workspaceOk: true, engineState: 'ready' }), none)
  assert.deepEqual(settingsTabAttention({ health: [], workspaceOk: true, engineState: 'checking' }), none)
  assert.equal(settingsTabAttention({ health: [], workspaceOk: false, engineState: 'ready' }).folder, true)
  assert.equal(settingsTabAttention({ health: [], workspaceOk: true, engineState: 'signedOut' }).engines, true)
  const missing = [{ id: 'git', state: 'missing' }] as never
  assert.equal(settingsTabAttention({ health: missing, workspaceOk: true, engineState: 'ready' }).folder, true)
})

test('media queries run from wide to narrow, so a narrower rule is not overridden', () => {
  const widths = [...css.matchAll(/@media \(max-width: (\d+)px\)/g)].map((m) => Number(m[1]))
  assert.ok(widths.length > 3)
  const board = widths.filter((w) => [1199, 859, 599].includes(w))
  assert.deepEqual(board, [1199, 859, 599])
  // The two .app-main padding rules: the 959px one comes before the 679px one.
  assert.ok(css.indexOf('@media (max-width: 959px)') < css.indexOf('@media (max-width: 679px)'))
})
