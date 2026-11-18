// Shortlist clipper: reads the job on the page the person is looking at and builds the text block
// Shortlist's "Add a job" understands (the format is read by src/shared/clip.ts).
//
// It is injected only when the person clicks the toolbar button (the activeTab permission) and does
// nothing on its own: no network, no storage, no other page, no background work. If it cannot find
// the job text it stops and says so; it never falls back to the whole page, which on a search results
// page would be dozens of jobs.
//
// Indeed's page markup changes. The selectors below are best effort, tried in order. Selecting the
// job description with the mouse before clicking always works as a fallback.
(function (root) {
  'use strict'

  var MARKER = 'SHORTLIST-CLIP/1'
  var MAX_DESCRIPTION = 50000
  var FIELD_MAX = 160
  var MIN_DESCRIPTION = 80
  // Control characters (except newline and tab) and the bidirectional overrides.
  var HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g
  // indeed.com and its subdomains (ae.indeed.com) and country domains (indeed.co.uk, indeed.fr).
  var INDEED_HOST = /^(?:[a-z0-9-]+\.)*indeed\.(?:com|co\.[a-z]{2}|[a-z]{2})$/i

  var SELECTORS = {
    title: ['[data-testid="jobsearch-JobInfoHeader-title"]', 'h1.jobsearch-JobInfoHeader-title', 'h1'],
    company: ['[data-testid="inlineHeader-companyName"]', '[data-company-name="true"]'],
    location: ['[data-testid="inlineHeader-companyLocation"]', '[data-testid="job-location"]'],
    description: ['#jobDescriptionText', '.jobsearch-JobComponent-description']
  }

  function clean(value, max) {
    return String(value == null ? '' : value).replace(HIDDEN, '').replace(/\s+/g, ' ').trim().slice(0, max)
  }

  function cleanDescription(value) {
    return String(value == null ? '' : value)
      .replace(HIDDEN, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, MAX_DESCRIPTION)
      .trim()
  }

  function isIndeedHost(hostname) {
    return INDEED_HOST.test(String(hostname || '').trim())
  }

  /** The page's own address reduced to the job, without tracking parameters. */
  function canonicalLink(href) {
    try {
      var url = new URL(String(href))
      if (url.protocol !== 'https:' || !isIndeedHost(url.hostname)) return ''
      var jk = url.searchParams.get('jk') || url.searchParams.get('vjk')
      if (jk && /^[0-9a-f]{8,32}$/i.test(jk)) return url.origin + '/viewjob?jk=' + jk.toLowerCase()
      return url.origin + url.pathname
    } catch (e) {
      return ''
    }
  }

  /**
   * "Job title - City - Indeed.com" -> the title and the city. Only those two: the company is not
   * in this form.
   */
  function parseDocumentTitle(raw) {
    var text = clean(raw, 300).replace(/\s*[-|–]\s*Indeed(?:\.com)?\s*$/i, '')
    var parts = text.split(/\s+[-–]\s+/)
    if (parts.length < 2) return { title: parts[0] || '', location: '' }
    return { title: parts.slice(0, -1).join(' - '), location: parts[parts.length - 1] }
  }

  function firstText(doc, selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var el = doc.querySelector(selectors[i])
      if (el) {
        var value = String(el.innerText || el.textContent || '').trim()
        if (value) return value
      }
    }
    return ''
  }

  function buildClip(parts) {
    var head = [MARKER, 'Title: ' + clean(parts.title, FIELD_MAX)]
    if (parts.company) head.push('Company: ' + clean(parts.company, FIELD_MAX))
    if (parts.location) head.push('Location: ' + clean(parts.location, FIELD_MAX))
    if (parts.link) head.push('Link: ' + parts.link)
    return head.join('\n') + '\n---\n' + cleanDescription(parts.description)
  }

  /**
   * doc: the page's document (only querySelector and title are used); loc: its location;
   * selection: the text the person has selected, if any.
   * Returns { ok: true, clip, summary } or { ok: false, reason }.
   */
  function readPage(doc, loc, selection) {
    if (!isIndeedHost(loc && loc.hostname)) return { ok: false, reason: 'notIndeed' }
    var fromTitle = parseDocumentTitle(doc.title)
    var title = clean(firstText(doc, SELECTORS.title).replace(/\s*-\s*job post$/i, ''), FIELD_MAX) || fromTitle.title
    var company = clean(firstText(doc, SELECTORS.company), FIELD_MAX)
    var where = clean(firstText(doc, SELECTORS.location), FIELD_MAX) || fromTitle.location
    var description = cleanDescription(firstText(doc, SELECTORS.description))
    if (description.length < MIN_DESCRIPTION) description = cleanDescription(selection)
    if (description.length < MIN_DESCRIPTION) return { ok: false, reason: 'noDescription' }
    if (!title) return { ok: false, reason: 'noTitle' }
    var clip = buildClip({ title: title, company: company, location: where, link: canonicalLink(loc.href), description: description })
    return { ok: true, clip: clip, summary: { title: title, company: company, location: where, chars: description.length } }
  }

  var api = { MARKER: MARKER, readPage: readPage, buildClip: buildClip, parseDocumentTitle: parseDocumentTitle, canonicalLink: canonicalLink, isIndeedHost: isIndeedHost }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.__shortlistCapture = api
})(typeof globalThis !== 'undefined' ? globalThis : this)
