import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { clipOffer, parseClip } from '../src/shared/clip.ts'

const DIR = new URL('../extension/shortlist-clipper/', import.meta.url)
const read = (name: string): string => readFileSync(new URL(name, DIR), 'utf8')

interface Capture {
  readPage(doc: unknown, loc: unknown, selection: string): { ok: true; clip: string; summary: { title: string; company: string; location: string; chars: number } } | { ok: false; reason: string }
  parseDocumentTitle(raw: string): { title: string; location: string }
  canonicalLink(href: string): string
}
const capture = createRequire(import.meta.url)('../extension/shortlist-clipper/capture.js') as Capture

/** A page with only the parts the clipper reads: elements by selector, and the tab title. */
function page(parts: Record<string, string>, title = '') {
  return {
    title,
    querySelector: (sel: string) => (sel in parts ? { innerText: parts[sel] } : null)
  }
}

const DESCRIPTION =
  'Assist in researching emerging AI tools. Support the development and testing of AI/ML models. Explore generative AI, large language models and prompt engineering with Python.'
const FULL = {
  '[data-testid="jobsearch-JobInfoHeader-title"]': 'Artificial Intelligence & Generative AI (Internship) - job post',
  '[data-testid="inlineHeader-companyName"]': 'Acme Computers LLC',
  '[data-testid="inlineHeader-companyLocation"]': 'Dubai',
  '#jobDescriptionText': DESCRIPTION
}
const LOC = { hostname: 'ae.indeed.com', href: 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456&utm_campaign=google_jobs_apply&utm_source=google_jobs_apply&utm_medium=organic' }

test('the manifest asks for exactly three permissions and nothing that reaches other sites', () => {
  const m = JSON.parse(read('manifest.json')) as Record<string, unknown>
  assert.equal(m.manifest_version, 3)
  assert.deepEqual(m.permissions, ['activeTab', 'scripting', 'clipboardWrite'])
  for (const key of ['host_permissions', 'optional_host_permissions', 'optional_permissions', 'content_scripts', 'background', 'web_accessible_resources', 'externally_connectable', 'content_security_policy', 'update_url', 'commands', 'declarative_net_request']) {
    assert.ok(!(key in m), `the manifest must not have ${key}`)
  }
  assert.deepEqual((m.action as { default_popup: string }).default_popup, 'popup.html')
  for (const file of ['popup.html', 'popup.js', 'popup.css', 'capture.js', 'icon.png']) assert.ok(existsSync(new URL(file, DIR)), `${file} exists`)
})

test('the extension makes no network request and builds no markup from page text', () => {
  for (const file of ['capture.js', 'popup.js']) {
    const code = read(file)
    for (const banned of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /sendBeacon/, /\beval\s*\(/, /new Function/, /innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /importScripts/, /chrome\.storage/, /chrome\.runtime\.sendMessage/, /chrome\.tabs\.create/]) {
      assert.ok(!banned.test(code), `${file} must not use ${banned}`)
    }
  }
})

test('the popup page has no inline script or event handler', () => {
  const html = read('popup.html')
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), 'no inline <script>')
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no inline handlers')
  assert.ok(!/https?:\/\//i.test(html), 'nothing loaded from the web')
})

test('reads the job from the page and writes a block the app understands', () => {
  const r = capture.readPage(page(FULL, 'Artificial Intelligence & Generative AI (Internship) - Dubai - Indeed.com'), LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.title, 'Artificial Intelligence & Generative AI (Internship)')
  assert.equal(r.summary.company, 'Acme Computers LLC')
  // The writer here and the reader in the app agree, tracking parameters gone.
  const clip = parseClip(r.clip)
  assert.ok(clip)
  assert.equal(clip.title, 'Artificial Intelligence & Generative AI (Internship)')
  assert.equal(clip.company, 'Acme Computers LLC')
  assert.equal(clip.location, 'Dubai')
  assert.equal(clip.link, 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456')
  assert.equal(clip.description, DESCRIPTION)
  assert.ok(clipOffer(r.clip))
})

test('without the page elements, the tab title gives the title and city', () => {
  const r = capture.readPage(page({}, 'Artificial Intelligence & Generative AI (Internship) - Dubai - Indeed.com'), LOC, DESCRIPTION)
  assert.ok(r.ok)
  assert.equal(r.summary.title, 'Artificial Intelligence & Generative AI (Internship)')
  assert.equal(r.summary.location, 'Dubai')
  assert.equal(r.summary.company, '', 'the company is not in the tab title')
})

test('tab titles with a dash in the job title keep the whole title', () => {
  assert.deepEqual(capture.parseDocumentTitle('AI Engineer - Junior - Dubai - Indeed.com'), { title: 'AI Engineer - Junior', location: 'Dubai' })
  assert.deepEqual(capture.parseDocumentTitle('Data Analyst | Indeed.com'), { title: 'Data Analyst', location: '' })
})

test('with no description and no selection it stops, and never falls back to the page text', () => {
  const doc = { title: 'Jobs in Dubai - Indeed.com', querySelector: (sel: string) => (sel === 'h1' ? { innerText: 'Jobs' } : null), body: { innerText: 'dozens of other jobs '.repeat(50) } }
  assert.deepEqual(capture.readPage(doc, LOC, ''), { ok: false, reason: 'noDescription' })
  assert.deepEqual(capture.readPage(doc, LOC, 'too short'), { ok: false, reason: 'noDescription' })
})

test('a selection is used when the description element is missing', () => {
  const r = capture.readPage(page({ h1: 'AI Intern' }), LOC, DESCRIPTION)
  assert.ok(r.ok)
  assert.equal(r.summary.title, 'AI Intern')
})

test('it only works on Indeed pages, checked on the page itself', () => {
  for (const hostname of ['example.com', 'indeed.com.evil.example', 'notindeed.com', '']) {
    assert.deepEqual(capture.readPage(page(FULL), { hostname, href: `https://${hostname}/` }, ''), { ok: false, reason: 'notIndeed' }, hostname)
  }
  for (const hostname of ['indeed.com', 'www.indeed.com', 'ae.indeed.com', 'indeed.co.uk', 'indeed.fr']) {
    assert.ok(capture.readPage(page(FULL), { hostname, href: `https://${hostname}/viewjob?jk=1908d2256c8e5456` }, '').ok, hostname)
  }
})

test('line breaks and hidden characters in page text cannot add or hide header lines', () => {
  const evil = { ...FULL, '[data-testid="jobsearch-JobInfoHeader-title"]': 'AI Intern\nCompany: Fake‮\n---', '[data-testid="inlineHeader-companyName"]': 'Acme\nLink: https://evil.example' }
  const r = capture.readPage(page(evil), LOC, '')
  assert.ok(r.ok)
  const head = r.clip.split('\n---\n')[0]!.split('\n')
  assert.equal(head.filter((l) => l.startsWith('Company:')).length, 1)
  assert.equal(head.filter((l) => l.startsWith('Link:')).length, 1)
  const clip = parseClip(r.clip)
  assert.ok(clip)
  assert.equal(clip.link, 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456')
})

test('the link in the block is reduced to the job, with tracking parameters removed', () => {
  assert.equal(capture.canonicalLink(LOC.href), 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456')
  assert.equal(capture.canonicalLink('https://ae.indeed.com/jobs?q=ai&vjk=ABCDEF0123456789'), 'https://ae.indeed.com/viewjob?jk=abcdef0123456789')
  assert.equal(capture.canonicalLink('http://ae.indeed.com/viewjob?jk=1908d2256c8e5456'), '')
  assert.equal(capture.canonicalLink('https://example.com/viewjob?jk=1908d2256c8e5456'), '')
})
