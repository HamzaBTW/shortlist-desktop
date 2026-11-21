import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { clipOffer, parseClip } from '../src/shared/clip.ts'

const DIR = new URL('../extension/shortlist-clipper/', import.meta.url)
const read = (name: string): string => readFileSync(new URL(name, DIR), 'utf8')

interface Summary {
  title: string
  company: string
  location: string
  chars: number
  from: Record<string, string>
}
interface Capture {
  readPage(doc: unknown, loc: unknown, selection: string): { ok: true; clip: string; summary: Summary } | { ok: false; reason: string }
  report(doc: unknown, loc: unknown): string
  parseDocumentTitle(raw: string): { title: string; location: string }
  canonicalLink(href: string): string
}
const capture = createRequire(import.meta.url)('../extension/shortlist-clipper/capture.js') as Capture

/** A page with only the parts the clipper reads: elements by selector, and the tab title. */
function el(text: string, attrs: Record<string, string> = {}) {
  return { innerText: text, textContent: text, id: attrs.id ?? '', className: attrs.class ?? '', tagName: attrs.tag ?? 'DIV', getAttribute: (n: string) => attrs[n] ?? null }
}
function page(parts: Record<string, string>, title = '', many: Record<string, unknown[]> = {}) {
  return {
    title,
    querySelector: (sel: string) => (sel in parts ? el(parts[sel]!) : null),
    querySelectorAll: (sel: string) => many[sel] ?? (sel in parts ? [el(parts[sel]!)] : [])
  }
}

const DESCRIPTION =
  'Assist in researching emerging AI tools, frameworks and techniques. Support the development and testing of AI/ML models and applications. Explore generative AI, large language models and prompt engineering with Python. Help build chatbots, virtual assistants and automation. Work with APIs and relevant AI development frameworks under the guidance of senior engineers.'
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
  const doc = { ...page({ h1: 'Jobs' }, 'Jobs in Dubai - Indeed.com'), body: { innerText: 'dozens of other jobs '.repeat(50) } }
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

const PREVIEW =
  'We are seeking motivated AI Interns who are eager to gain hands-on experience in Artificial Intelligence, Machine learning and generative AI across real projects, working with senior engineers on prototypes and internal tools for clients across the region\u2026'

test('a short preview ending in an ellipsis is refused, not copied', () => {
  const r = capture.readPage(page({ '#jobDescriptionText': PREVIEW }, 'AI Intern - Dubai - Indeed.com'), LOC, '')
  assert.deepEqual(r, { ok: false, reason: 'truncated' })
  assert.deepEqual(capture.readPage(page({ '#jobDescriptionText': 'We are seeking AI interns\u2026' }, 'AI Intern - Dubai - Indeed.com'), LOC, ''), { ok: false, reason: 'noDescription' })
})

test('a selection beats a preview on the page', () => {
  const r = capture.readPage(page({ '#jobDescriptionText': PREVIEW }, 'AI Intern - Dubai - Indeed.com'), LOC, DESCRIPTION)
  assert.ok(r.ok)
  assert.equal(r.summary.from.description, 'selection')
})

test('the longest matching element wins over a shorter one', () => {
  const doc = page({}, 'AI Intern - Dubai - Indeed.com', { '#jobDescriptionText': [el(PREVIEW), el(DESCRIPTION)] })
  const r = capture.readPage(doc, LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.chars, DESCRIPTION.length)
})

test('structured job data fills what the page elements do not', () => {
  const ld = JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'JobPosting', title: 'AI Intern', hiringOrganization: { name: 'Acme Computers' }, jobLocation: { address: { addressLocality: 'Dubai' } }, description: `<p>${DESCRIPTION}</p><ul><li>Python &amp; APIs</li></ul>` }] })
  const doc = page({}, '', { 'script[type="application/ld+json"]': [el(ld)] })
  const r = capture.readPage(doc, LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.company, 'Acme Computers')
  assert.equal(r.summary.from.company, 'data')
  assert.equal(r.summary.from.title, 'data')
  assert.ok(r.clip.includes('Python & APIs'))
  assert.ok(!/<[a-z]/i.test(r.clip))
})

test('the summary says where each part came from, and a missing company is visible', () => {
  const r = capture.readPage(page({ '#jobDescriptionText': DESCRIPTION }, 'AI Intern - Dubai - Indeed.com'), LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.company, '')
  assert.equal(r.summary.from.company, '')
  assert.equal(r.summary.from.title, 'tab')
  assert.equal(r.summary.from.location, 'tab')
  assert.equal(r.summary.from.description, 'page')
})

// The layout seen in a real page report (2026-11-20): new test ids, the company in one element with the
// rating and place, a header link "Company reviews", and the report button at the end of the job content.
const NEW_LAYOUT = {
  '[data-testid="vj-job-title"]': 'AI Engineer – Generative AI and Automation',
  '[data-testid="company-info-metadata"]': 'Acme Group · 4.0 Dubai',
  'a[href*="/cmp/"]': 'Company reviews',
  '[data-testid="viewjob-job-content"]': `Job details\nPay information not provided\nFull-time\nFull job description\n${DESCRIPTION}\nIs there a problem with this job?`
}
const NEW_TITLE = 'AI Engineer – Generative AI and Automation - Dubai - Indeed.com'

test('reads the current Indeed layout: title, company, place and the whole job content', () => {
  const r = capture.readPage(page(NEW_LAYOUT, NEW_TITLE), LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.title, 'AI Engineer – Generative AI and Automation')
  assert.equal(r.summary.company, 'Acme Group')
  assert.equal(r.summary.location, 'Dubai')
  assert.equal(r.summary.from.description, 'page')
  assert.ok(r.clip.includes(DESCRIPTION))
  assert.ok(r.clip.includes('Full-time'), 'the job details block is kept')
  assert.ok(!r.clip.includes('Is there a problem'), 'the report button text is dropped')
})

test('the company block also works when its parts are on separate lines', () => {
  const r = capture.readPage(page({ ...NEW_LAYOUT, '[data-testid="company-info-metadata"]': 'Acme Group\n·\n4.0\nDubai' }, NEW_TITLE), LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.company, 'Acme Group')
  assert.equal(r.summary.location, 'Dubai')
})

test('the header link "Company reviews" is never taken as the company', () => {
  const r = capture.readPage(page({ ...NEW_LAYOUT, '[data-testid="company-info-metadata"]': '' }, NEW_TITLE), LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.company, '')
  assert.ok(!r.clip.includes('Company reviews'))
  assert.ok(!capture.report(page(NEW_LAYOUT, NEW_TITLE), { hostname: 'ae.indeed.com', pathname: '/viewjob' }).includes('company=15'))
})

test('a rating alone is not a company, and the place is not repeated as the company', () => {
  const r = capture.readPage(page({ ...NEW_LAYOUT, '[data-testid="company-info-metadata"]': '4.0 Dubai' }, NEW_TITLE), LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.company, '')
})

/** A node with a parent, so the heading fallback can walk up. */
function node(text: string, parent: unknown = null, attrs: Record<string, string> = {}) {
  return { ...el(text, attrs), parentElement: parent }
}
const HEADINGS = '[data-testid="vj-job-description-heading"], h1, h2, h3, h4, h5, h6, [role="heading"]'

test('with new test ids the heading "Full job description" still finds the job content', () => {
  const outer = node(`Search\nFull job description\n${DESCRIPTION}`)
  const inner = node(`Full job description\n${DESCRIPTION}`, outer)
  const heading = node('Full job description', inner, { tag: 'H4' })
  const doc = page({ '[data-testid="vj-job-title"]': 'AI Engineer' }, 'AI Engineer - Dubai - Indeed.com', { [HEADINGS]: [heading] })
  const r = capture.readPage(doc, LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.from.description, 'page')
  assert.ok(r.clip.includes(DESCRIPTION))
  assert.ok(!r.clip.includes('Search\n'), 'stops at the nearest block with enough text')
})

test('a block that is the whole page is never copied as the description', () => {
  const whole = `Skip to main content\nHome Company reviews\n${DESCRIPTION}`
  assert.deepEqual(capture.readPage(page({ '[data-testid="viewjob-job-content"]': whole }, 'AI Intern - Dubai - Indeed.com'), LOC, ''), { ok: false, reason: 'noDescription' })
})

test('a page heading that the tab title does not contain is not taken as the job title', () => {
  const doc = page({ ...NEW_LAYOUT, '[data-testid="vj-job-title"]': 'Recommended jobs' }, NEW_TITLE)
  const r = capture.readPage(doc, LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.from.title, 'tab')
  assert.equal(r.summary.title, 'AI Engineer - Generative AI and Automation')
})

test('a company that repeats the title is dropped', () => {
  const r = capture.readPage(page({ ...NEW_LAYOUT, '[data-testid="company-info-metadata"]': 'AI Engineer – Generative AI and Automation · Dubai' }, NEW_TITLE), LOC, '')
  assert.ok(r.ok)
  assert.equal(r.summary.company, '')
})

test('the page report holds structure and lengths, not the posting or the address query', () => {
  const many = {
    iframe: [el('', { id: 'vjs-container-iframe', tag: 'IFRAME' })],
    '[data-testid], [id]': [
      el(DESCRIPTION, { id: 'jobDescriptionText', 'data-testid': 'jobsearch-JobComponent-description', class: 'jobsearch-JobComponent-description css-abc', tag: 'DIV' }),
      el('x'.repeat(10), { id: 'jobTiny' }),
      el('My private account menu text here', { id: 'accountMenu' })
    ]
  }
  const doc = page({}, 'AI Intern - Dubai - Indeed.com', many)
  const report = capture.report(doc, { hostname: 'ae.indeed.com', pathname: '/viewjob', href: 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456&utm_source=x' })
  assert.ok(report.startsWith('SHORTLIST-PAGE-REPORT/1'))
  assert.ok(report.includes('iframes: 1 (vjs-container-iframe)'))
  assert.ok(report.includes(`len=${DESCRIPTION.length}`))
  assert.ok(report.includes('jobsearch-JobComponent-description'))
  assert.ok(!report.includes('jk=') && !report.includes('utm_source'), 'no address query')
  assert.ok(!report.includes(DESCRIPTION), 'not the whole posting')
  assert.ok(!report.includes('private account'), 'elements unrelated to the job are left out')
  for (const line of report.split('\n')) assert.ok(line.length < 260, 'lines stay short')
  assert.equal(capture.report(doc, { hostname: 'example.com', pathname: '/' }), 'Not an Indeed page.')
})
