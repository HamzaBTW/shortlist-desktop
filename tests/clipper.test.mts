import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { clipOffer, parseClip } from '../src/shared/clip.ts'
import { CLIPPER_EXTENSION_ID, NATIVE_HOST_NAME } from '../src/shared/native-host.ts'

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
  genericLink(href: string): string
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

test('the manifest asks for exactly four permissions and nothing that reaches other sites', () => {
  const m = JSON.parse(read('manifest.json')) as Record<string, unknown>
  assert.equal(m.manifest_version, 3)
  // nativeMessaging: only to talk to the Shortlist app's own helper on this computer (see link.js).
  assert.deepEqual(m.permissions, ['activeTab', 'scripting', 'clipboardWrite', 'nativeMessaging'])
  for (const key of ['host_permissions', 'optional_host_permissions', 'optional_permissions', 'content_scripts', 'background', 'web_accessible_resources', 'externally_connectable', 'content_security_policy', 'update_url', 'commands', 'declarative_net_request']) {
    assert.ok(!(key in m), `the manifest must not have ${key}`)
  }
  assert.deepEqual((m.action as { default_popup: string }).default_popup, 'popup.html')
  for (const file of ['popup.html', 'popup.js', 'link.js', 'popup.css', 'capture.js', 'icon.png']) assert.ok(existsSync(new URL(file, DIR)), `${file} exists`)
})

test('the extension makes no network request and builds no markup from page text', () => {
  for (const file of ['capture.js', 'popup.js', 'link.js']) {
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

test('Indeed pages are read with the Indeed reader, judged by the page address itself', () => {
  for (const hostname of ['indeed.com', 'www.indeed.com', 'ae.indeed.com', 'indeed.co.uk', 'indeed.fr']) {
    assert.ok(capture.readPage(page(FULL), { hostname, href: `https://${hostname}/viewjob?jk=1908d2256c8e5456` }, '').ok, hostname)
  }
  // A look-alike host is not Indeed: it gets the generic reader, which ignores Indeed's selectors.
  for (const hostname of ['indeed.com.evil.example', 'notindeed.com']) {
    assert.deepEqual(capture.readPage(page(FULL), { hostname, href: `https://${hostname}/` }, ''), { ok: false, reason: 'noDescription' }, hostname)
  }
})

test('pages that are not web pages are refused', () => {
  for (const loc of [{ hostname: '', href: 'https://x/' }, { hostname: 'example.com', href: 'file:///c:/job.html' }, { hostname: 'example.com', href: '' }, null]) {
    assert.deepEqual(capture.readPage(page(FULL), loc, ''), { ok: false, reason: 'notAPage' })
  }
})

// ---- other job pages: structured JobPosting data or the person's selection, never guessed selectors

const ld = (obj: unknown) => ({ textContent: JSON.stringify(obj) })
const POSTING = { '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Data Engineer', description: `<p>${DESCRIPTION}</p>`, hiringOrganization: { '@type': 'Organization', name: 'Careers Co' }, jobLocation: { address: { addressLocality: 'Abu Dhabi' } } }
const CAREERS = { hostname: 'careers.example.com', href: 'https://careers.example.com/jobs/123?utm_source=x&gh_jid=987#apply' }
const LD = 'script[type="application/ld+json"]'

test('a company careers page is read from its JobPosting data', () => {
  const r = capture.readPage(page({}, 'Data Engineer | Careers Co', { [LD]: [ld(POSTING)] }), CAREERS, '')
  assert.ok(r.ok)
  assert.deepEqual([r.summary.title, r.summary.company, r.summary.location], ['Data Engineer', 'Careers Co', 'Abu Dhabi'])
  assert.equal(r.summary.from.description, 'data')
  const clip = parseClip(r.clip)
  assert.ok(clip)
  assert.equal(clip.link, 'https://careers.example.com/jobs/123?gh_jid=987', 'tracking and fragment gone, the job id kept')
  assert.equal(clip.description, DESCRIPTION)
})

test('another site with no structured data needs a selection, and then uses the page heading', () => {
  const doc = page({ h1: 'Product Analyst', 'meta[property="og:site_name"]': 'x' }, 'Product Analyst - Jobs')
  assert.deepEqual(capture.readPage(doc, CAREERS, ''), { ok: false, reason: 'noDescription' })
  const r = capture.readPage(doc, CAREERS, DESCRIPTION)
  assert.ok(r.ok)
  assert.equal(r.summary.title, 'Product Analyst')
  assert.equal(r.summary.from.title, 'page')
  assert.equal(r.summary.from.description, 'selection')
})

test('a page that lists several jobs is refused unless the person selected one', () => {
  const doc = page({ h1: 'Open roles' }, 'Open roles', { [LD]: [ld({ '@graph': [POSTING, { ...POSTING, title: 'Other' }] })] })
  assert.deepEqual(capture.readPage(doc, CAREERS, ''), { ok: false, reason: 'several' })
  const r = capture.readPage(doc, CAREERS, DESCRIPTION)
  assert.ok(r.ok, 'a selection says which job')
  assert.equal(r.summary.from.title, 'page', 'the data does not name the job when there are several')
})

test('other sites never fall back to the page text or to Indeed selectors', () => {
  const doc = { ...page(FULL, 'Jobs'), body: { innerText: 'dozens of other jobs '.repeat(50) } }
  assert.deepEqual(capture.readPage(doc, CAREERS, ''), { ok: false, reason: 'noDescription' })
})

test('the link of another site keeps only what is needed to find the job', () => {
  assert.equal(capture.genericLink('https://u:p@jobs.example.com/a/b?id=7&utm_medium=email&fbclid=1&ref=x#top'), 'https://jobs.example.com/a/b?id=7')
  assert.equal(capture.genericLink('http://jobs.example.com/a'), '', 'https only')
  assert.equal(capture.genericLink('https://jobs.example.com/' + 'a'.repeat(600)), '', 'too long')
  assert.equal(capture.genericLink('javascript:alert(1)'), '')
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
    '[data-testid], [data-test], [id], [class*="JobDetails"], [class*="escription"]': [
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
  assert.equal(capture.report(doc, { hostname: '', pathname: '/' }), 'Not a web page.')
})

interface Link {
  HOST: string
  classify(reply: unknown, error?: string): string
  send(runtime: unknown, clip: string, opts?: { timeoutMs?: number; slowMs?: number; onSlow?: () => void }): Promise<{ state: string; started: boolean }>
}
const link = createRequire(import.meta.url)('../extension/shortlist-clipper/link.js') as Link

test('the manifest key fixes the extension ID the app puts in the helper registration', () => {
  const m = JSON.parse(read('manifest.json')) as { key: string }
  const der = Buffer.from(m.key, 'base64')
  const id = [...createHash('sha256').update(der).digest().subarray(0, 16)].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join('')
  assert.equal(id, CLIPPER_EXTENSION_ID)
  assert.match(CLIPPER_EXTENSION_ID, /^[a-p]{32}$/)
})

test('the extension and the app use the same helper name, and it is a valid native host name', () => {
  assert.equal(link.HOST, NATIVE_HOST_NAME)
  assert.match(NATIVE_HOST_NAME, /^[a-z0-9_]+(\.[a-z0-9_]+)*$/)
  assert.ok(read('popup.js').includes('__shortlistLink.send(chrome.runtime'), 'the popup only talks to the helper through link.js')
  assert.ok(!/sendNativeMessage/.test(read('popup.js') + read('capture.js')), 'only link.js calls sendNativeMessage')
})

test('what the helper says decides what the person is told', () => {
  assert.equal(link.classify({ ok: true, started: false }), 'sent')
  assert.equal(link.classify({ ok: true, started: true }), 'sent')
  assert.equal(link.classify({ ok: false }), 'refused')
  assert.equal(link.classify(undefined), 'silent')
  assert.equal(link.classify('ok'), 'silent')
  assert.equal(link.classify(undefined, 'Specified native messaging host not found.'), 'notOn')
  assert.equal(link.classify(undefined, 'Access to the specified native messaging host is forbidden.'), 'notOn')
  assert.equal(link.classify(undefined, 'Native host has exited.'), 'silent')
})

/** A fake chrome.runtime whose helper answers after a delay (or never, or with an error). */
function runtime(answer: { reply?: unknown; error?: string; after?: number; never?: boolean }, seen: { host?: string; message?: unknown } = {}) {
  const rt: { lastError?: { message: string }; sendNativeMessage: (h: string, m: unknown, cb: (r?: unknown) => void) => void } = {
    sendNativeMessage(host, message, cb) {
      seen.host = host
      seen.message = message
      if (answer.never) return
      setTimeout(() => {
        rt.lastError = answer.error ? { message: answer.error } : undefined
        cb(answer.reply)
        rt.lastError = undefined
      }, answer.after ?? 0)
    }
  }
  return rt
}

test('the job goes to the helper by name as one clip message, and the answer comes back', async () => {
  const seen: { host?: string; message?: unknown } = {}
  const r = await link.send(runtime({ reply: { ok: true, started: true } }, seen), 'a clip block')
  assert.deepEqual(r, { state: 'sent', started: true })
  assert.equal(seen.host, NATIVE_HOST_NAME)
  assert.deepEqual(seen.message, { type: 'clip', text: 'a clip block' })
})

test('no helper registered means the link is not turned on', async () => {
  assert.equal((await link.send(runtime({ error: 'Specified native messaging host not found.' }), 'x')).state, 'notOn')
  assert.equal((await link.send(undefined, 'x')).state, 'notOn')
  assert.equal((await link.send({}, 'x')).state, 'notOn')
})

test('a refusal is reported, and a helper that never answers times out; a slow start is announced once', async () => {
  assert.equal((await link.send(runtime({ reply: { ok: false } }), 'x')).state, 'refused')
  let slow = 0
  const r = await link.send(runtime({ never: true }), 'x', { timeoutMs: 120, slowMs: 30, onSlow: () => slow++ })
  assert.equal(r.state, 'silent')
  assert.equal(slow, 1)
  slow = 0
  assert.equal((await link.send(runtime({ reply: { ok: true }, after: 80 }), 'x', { timeoutMs: 500, slowMs: 20, onSlow: () => slow++ })).state, 'sent')
  assert.equal(slow, 1)
  slow = 0
  await link.send(runtime({ reply: { ok: true } }), 'x', { slowMs: 20, onSlow: () => slow++ })
  await new Promise((done) => setTimeout(done, 60))
  assert.equal(slow, 0, 'an answer cancels the slow notice')
})

/** Runs popup.js against a fake browser and returns what the person would see at the end (and on the way). */
async function runPopup(helper: { reply?: unknown; error?: string; after?: number; never?: boolean }, copyWorks = true) {
  const { runInNewContext } = await import('node:vm')
  const node = () => ({ textContent: '', className: '', hidden: true, onclick: null as null | (() => void), listeners: {} as Record<string, () => void>, addEventListener(e: string, f: () => void) { this.listeners[e] = f } })
  const els = { status: node(), detail: node(), report: node(), again: node() }
  const shown: string[] = []
  const hook = (el: ReturnType<typeof node>) => new Proxy(el, { set(t, k, v) { (t as Record<string | symbol, unknown>)[k] = v; if (k === 'textContent' && t === els.status) shown.push(String(v)); return true } })
  const statusEl = hook(els.status)
  const page = { ok: true, clip: 'CLIP', summary: { title: 'Data Analyst', company: 'Acme', location: 'Dubai', chars: 4310, from: { company: 'page', location: 'page', description: 'page' } } }
  const rt = runtime(helper)
  const sandbox = {
    document: { getElementById: (id: string) => (id === 'status' ? statusEl : id === 'detail' ? els.detail : id === 'report' ? els.report : els.again), createElement: () => ({ select() {}, remove() {} }), body: { appendChild() {} }, execCommand: () => false },
    navigator: { clipboard: { writeText: async () => { if (!copyWorks) throw new Error('no') } } },
    chrome: {
      tabs: { query: async () => [{ id: 1 }] },
      scripting: { executeScript: async (o: { files?: string[] }) => (o.files ? [] : [{ result: page }]) },
      runtime: rt
    },
    globalThis: undefined as unknown,
    setTimeout, clearTimeout, Promise, String, Boolean, Array
  }
  sandbox.globalThis = sandbox
  runInNewContext(read('link.js'), sandbox)
  runInNewContext(read('popup.js'), sandbox)
  await new Promise((done) => setTimeout(done, 400))
  return { shown, status: els.status.textContent, detail: els.detail.textContent, againHidden: els.again.hidden, again: els.again }
}

test('popup: sent when Shortlist takes the job', async () => {
  const r = await runPopup({ reply: { ok: true, started: false } })
  assert.equal(r.status, 'Sent: Data Analyst')
  assert.deepEqual(r.shown.slice(0, 1), ['Sending to Shortlist…'])
  assert.match(r.detail, /Shortlist is showing it/)
  assert.equal(r.againHidden, true)
})

test('popup: link not turned on keeps the old way and says how to turn it on', async () => {
  const r = await runPopup({ error: 'Specified native messaging host not found.' })
  assert.equal(r.status, 'Copied: Data Analyst')
  assert.match(r.detail, /Now switch to Shortlist/)
  assert.match(r.detail, /Send jobs straight to Shortlist/)
  assert.equal(r.againHidden, true)
})

test('popup: a refusal and a helper that stops without a reply offer Send again', async () => {
  const refused = await runPopup({ reply: { ok: false } })
  assert.equal(refused.status, "Shortlist didn't take this job.")
  assert.equal(refused.againHidden, false)
  const silent = await runPopup({ error: 'Native host has exited.' })
  assert.equal(silent.status, "▲ Shortlist didn't answer in time.")
  assert.match(silent.detail, /The job is copied/)
  assert.equal(silent.againHidden, false)
})

test('popup: if the clipboard fails and the link does not work, it says so', async () => {
  assert.equal((await runPopup({ error: 'Specified native messaging host not found.' }, false)).status, "Couldn't copy to the clipboard. Click the button again.")
  assert.equal((await runPopup({ reply: { ok: true } }, false)).status, 'Sent: Data Analyst')
})

// ---- LinkedIn: the open job's block and the tab title, from a real page report (2026-11-23)

const LI_ID = '4493631114'
const LI_LOC = {
  hostname: 'www.linkedin.com',
  href: `https://www.linkedin.com/jobs/search-results/?currentJobId=${LI_ID}&eBP=${'x'.repeat(600)}&refId=abc%3D%3D&trackingId=def%3D%3D&keywords=Intern&origin=PREFERENCES_LANDING&geoId=106204383`
}
const LI_TITLE = 'AI & Technology Developer– Intern | Knight Frank MENA | LinkedIn'
const LI_ABOUT = '[id^="JobDetails_AboutTheJob_"]'
const liPage = (blocks: Array<{ id: string; text: string }>, title = LI_TITLE) =>
  page({}, title, { [LI_ABOUT]: blocks.map((b) => el(b.text, { id: b.id })) })

test('LinkedIn: reads the open job from its block and the tab title, and cleans the link', () => {
  const doc = liPage([{ id: `JobDetails_AboutTheJob_${LI_ID}`, text: `About the job\n${DESCRIPTION}\n… more` }])
  const r = capture.readPage(doc, LI_LOC, '')
  assert.ok(r.ok)
  assert.deepEqual([r.summary.title, r.summary.company], ['AI & Technology Developer– Intern', 'Knight Frank MENA'])
  assert.deepEqual([r.summary.from.title, r.summary.from.company, r.summary.from.description], ['tab', 'tab', 'page'])
  const clip = parseClip(r.clip)
  assert.ok(clip)
  assert.equal(clip.description, DESCRIPTION, 'the heading and the "… more" are not part of the posting')
  assert.equal(clip.link, `https://www.linkedin.com/jobs/view/${LI_ID}/`)
})

test('LinkedIn: only the block of the open job counts, never another one', () => {
  const other = { id: 'JobDetails_AboutTheJob_1111111111', text: `About the job\n${DESCRIPTION}` }
  assert.deepEqual(capture.readPage(liPage([other]), LI_LOC, ''), { ok: false, reason: 'noDescription' })
  const mine = { id: `JobDetails_AboutTheJob_${LI_ID}`, text: `About the job\n${DESCRIPTION}` }
  assert.ok(capture.readPage(liPage([other, mine]), LI_LOC, '').ok)
})

test('LinkedIn: a notification count in the tab title is ignored, and an unknown title form falls back to the heading', () => {
  const block = [{ id: `JobDetails_AboutTheJob_${LI_ID}`, text: `About the job\n${DESCRIPTION}` }]
  const counted = capture.readPage(liPage(block, `(5) ${LI_TITLE}`), LI_LOC, '')
  assert.ok(counted.ok)
  assert.equal(counted.summary.title, 'AI & Technology Developer– Intern')
  const odd = capture.readPage({ ...liPage(block, 'Jobs | LinkedIn'), querySelectorAll: (s: string) => (s === LI_ABOUT ? [el(block[0]!.text, { id: block[0]!.id })] : s === 'h1' ? [el('Real Title')] : []) }, LI_LOC, '')
  assert.ok(odd.ok)
  assert.deepEqual([odd.summary.title, odd.summary.company, odd.summary.from.title], ['Real Title', '', 'page'])
})

test('LinkedIn: a job on its own page (/jobs/view/<id>) gets the same clean link; a look-alike host is not LinkedIn', () => {
  const block = [{ id: `JobDetails_AboutTheJob_${LI_ID}`, text: DESCRIPTION }]
  const own = capture.readPage(liPage(block), { hostname: 'www.linkedin.com', href: `https://www.linkedin.com/jobs/view/ai-developer-intern-at-knight-frank-${LI_ID}?trk=x` }, '')
  assert.ok(own.ok)
  assert.equal(parseClip(own.clip)?.link, `https://www.linkedin.com/jobs/view/${LI_ID}/`)
  const fake = capture.readPage(liPage(block), { hostname: 'linkedin.com.evil.example', href: LI_LOC.href }, '')
  assert.deepEqual(fake, { ok: false, reason: 'noDescription' })
})

test('the page report shows repeated list items only a few times and reaches the open job after them', () => {
  const cards = Array.from({ length: 30 }, (_, i) => el(`Software Engineer card ${i}`, { id: `job-title-${1000 + i}`, tag: 'A' }))
  const panel = el('The open job description text', { id: 'jd-description-1000', tag: 'DIV' })
  const doc = { title: 'Jobs', querySelector: () => null, querySelectorAll: (s: string) => (s === '[data-testid], [data-test], [id], [class*="JobDetails"], [class*="escription"]' ? [...cards, panel] : []) }
  const out = capture.report(doc, { hostname: 'www.example.com', pathname: '/Job/' })
  assert.equal(out.split('\n').filter((l) => l.includes('id=job-title-')).length, 2)
  assert.ok(out.includes('id=jd-description-1000'))
})

// ---- Glassdoor: the open job's heading, header and description block (page report, 2026-11-23)

const GD_LOC = { hostname: 'www.glassdoor.com', href: 'https://www.glassdoor.com/Job/index.htm' }
const GD_DESC = '[class*="JobDetails_jobDescription__"]'
const gdPage = (description: string | null, extra: Record<string, unknown[]> = {}) =>
  page({}, 'Recommended Jobs For You | Glassdoor Job Search', {
    'h1[id^="jd-job-title-"]': [el('Software Engineer', { id: 'jd-job-title-1010314818011', tag: 'H1' })],
    '[data-test="job-details-header"]': [el('Adobe\n4.0 ★\nSoftware Engineer\nBest Places to Work\nSan Jose, CA')],
    ...(description === null ? {} : { [GD_DESC]: [el(description, { class: 'JobDetails_jobDescription__abc' })] }),
    ...extra
  })

test('Glassdoor: reads title, company and description of the open job, with a clean link', () => {
  const doc = gdPage(`About the Company\nAdobe is a software company.\nJob Description\n${DESCRIPTION}\nShow more\n\nIs my resume a good match?\nGet insights`)
  const r = capture.readPage(doc, GD_LOC, '')
  assert.ok(r.ok)
  assert.deepEqual([r.summary.title, r.summary.company], ['Software Engineer', 'Adobe'])
  assert.deepEqual([r.summary.from.title, r.summary.from.company, r.summary.from.description], ['page', 'page', 'page'])
  const clip = parseClip(r.clip)
  assert.ok(clip)
  assert.ok(clip.description.includes(DESCRIPTION))
  assert.ok(!/Show more|good match|Get insights/.test(clip.description), 'page furniture at the end is cut')
  assert.equal(clip.link, 'https://www.glassdoor.com/job-listing/j?jl=1010314818011')
})

test('Glassdoor: no description block -> stops, and a selection is used instead', () => {
  assert.deepEqual(capture.readPage(gdPage(null), GD_LOC, ''), { ok: false, reason: 'noDescription' })
  const r = capture.readPage(gdPage(null), GD_LOC, DESCRIPTION)
  assert.ok(r.ok)
  assert.equal(r.summary.from.description, 'selection')
  assert.equal(r.summary.title, 'Software Engineer')
})

test('Glassdoor: country sites count, look-alike hosts do not', () => {
  const doc = gdPage(`Job Description\n${DESCRIPTION}`)
  for (const hostname of ['www.glassdoor.com', 'glassdoor.co.uk', 'www.glassdoor.com.au', 'www.glassdoor.ae']) assert.ok(capture.readPage(doc, { hostname, href: `https://${hostname}/Job/` }, '').ok, hostname)
  assert.deepEqual(capture.readPage(doc, { hostname: 'glassdoor.com.evil.example', href: 'https://glassdoor.com.evil.example/' }, ''), { ok: false, reason: 'noDescription' })
})

test('the page report outlines the job-details block so the description block can be found', () => {
  const inner = { ...el('The open job description text '.repeat(10), { class: 'JobDetails_x__1' }), children: [] }
  const root = { ...el('Header\n' + inner.textContent, { class: 'JobDetails_jobDetailsContainer__y9' }), children: [inner, { ...el('tiny', {}), children: [] }] }
  const doc = { title: 'Jobs', querySelector: () => null, querySelectorAll: (s: string) => (s.includes('jobDetailsContainer') ? [root] : []) }
  const out = capture.report(doc, { hostname: 'www.example.com', pathname: '/' })
  assert.ok(out.includes('outline of the job details block:'))
  assert.ok(out.includes('class=JobDetails_x__1'))
  assert.ok(!out.includes('tiny'), 'tiny blocks are left out')
  for (const line of out.split('\n')) assert.ok(line.length < 260)
})

test('Glassdoor: company and place come from the header\'s own elements when they are there', () => {
  const H = '[data-test="job-details-header"]'
  const doc = gdPage(`Job Description\n${DESCRIPTION}`, {
    [`${H} [class*="EmployerProfile_employerNameHeading"] h4`]: [el('Apple')],
    [`${H} [data-test="location"]`]: [el('Cupertino, CA')]
  })
  const r = capture.readPage(doc, GD_LOC, '')
  assert.ok(r.ok)
  assert.deepEqual([r.summary.company, r.summary.location], ['Apple', 'Cupertino, CA'])
  assert.deepEqual([r.summary.from.company, r.summary.from.location], ['page', 'page'])
})

// The last resort: the one <article> that is clearly this page's job ad.
interface FakeNode {
  nodeType: number
  tagName: string
  id: string
  className: string
  children: FakeNode[]
  childNodes: FakeNode[]
  textContent: string
  innerText: string
  getAttribute(n: string): string | null
  querySelectorAll(selector: string): FakeNode[]
}
function tag(name: string, content: string | FakeNode[], attrs: Record<string, string> = {}): FakeNode {
  const kids = typeof content === 'string' ? [] : content
  const own = typeof content === 'string' ? content : kids.map((k) => k.textContent).join('\n')
  const node: FakeNode = {
    nodeType: 1,
    tagName: name.toUpperCase(),
    id: attrs.id ?? '',
    className: attrs.class ?? '',
    children: kids,
    childNodes: typeof content === 'string' ? [{ nodeType: 3, textContent: content } as FakeNode] : kids,
    textContent: own,
    innerText: own,
    getAttribute: (n) => attrs[n] ?? null,
    querySelectorAll: (selector) => {
      const names = selector.split(',').map((s) => s.trim().toUpperCase())
      return kids.flatMap((k) => [...(names.includes(k.tagName) ? [k] : []), ...k.querySelectorAll(selector)])
    }
  }
  return node
}
function articleDoc(...articles: FakeNode[]) {
  const root = tag('body', articles)
  return {
    title: 'AI Intern | Acme',
    querySelector: () => null,
    querySelectorAll: (selector: string) => root.querySelectorAll(selector)
  }
}
const jobArticle = (heading = 'What you’ll do', extra: FakeNode[] = []) =>
  tag('article', [
    tag('h1', 'AI Intern', { id: 'job-title' }),
    tag('p', 'Remote, U.S. only'),
    tag('h2', heading),
    tag('p', DESCRIPTION),
    tag('section', [
      tag('p', 'Apply for this role. We are an equal opportunity employer.'),
      tag('form', [tag('label', 'Full name'), tag('p', 'Leave this field empty')])
    ]),
    ...extra
  ])

test('with no structured data or selection, the one job ad article is read without its form or hidden text', () => {
  const hidden = [
    tag('p', 'SECRET-CLASS', { class: 'cost-review__sr' }),
    tag('p', 'SECRET-TRAP', { class: 'job__trap' }),
    tag('p', 'SECRET-ATTR', { hidden: '' }),
    tag('div', [tag('span', 'SECRET-ARIA', { 'aria-hidden': 'true' })]),
    tag('button', 'SECRET-BUTTON')
  ]
  const r = capture.readPage(articleDoc(jobArticle(undefined, hidden)), CAREERS, '')
  assert.ok(r.ok)
  assert.equal(r.summary.title, 'AI Intern')
  assert.equal(r.summary.from.description, 'block')
  const clip = parseClip(r.clip)
  assert.ok(clip)
  assert.match(clip.description, /Remote, U\.S\. only/)
  assert.match(clip.description, /equal opportunity employer/)
  assert.doesNotMatch(clip.description, /SECRET|Full name|Leave this field empty/)
})

test('an article is not read when it is not clearly the job ad', () => {
  const refused = { ok: false, reason: 'noDescription' }
  // A blog post: no job-ad section heading.
  assert.deepEqual(capture.readPage(articleDoc(jobArticle('Why outsourcing works')), CAREERS, ''), refused)
  // Nothing says how to apply.
  const noApply = tag('article', [tag('h1', 'AI Intern'), tag('h2', 'Requirements'), tag('p', DESCRIPTION)])
  assert.deepEqual(capture.readPage(articleDoc(noApply), CAREERS, ''), refused)
  // Two candidates: no way to know which one is meant.
  assert.deepEqual(capture.readPage(articleDoc(jobArticle(), jobArticle()), CAREERS, ''), refused)
  // LinkedIn and Glassdoor never use this route.
  for (const hostname of ['www.linkedin.com', 'www.glassdoor.com']) {
    assert.deepEqual(capture.readPage(articleDoc(jobArticle()), { hostname, href: `https://${hostname}/x` }, ''), refused, hostname)
  }
})
