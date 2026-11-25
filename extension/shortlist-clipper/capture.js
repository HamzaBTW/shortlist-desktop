// Shortlist clipper: reads the job on the page the person is looking at and builds the text block
// Shortlist's "Add a job" understands (the format is read by src/shared/clip.ts).
//
// It is injected only when the person clicks the toolbar button (the activeTab permission) and does
// nothing on its own: no network, no storage, no other page, no background work. If it cannot find
// the whole job text it stops and says so; it never copies a short preview or the whole page, which
// on a search results page would be dozens of jobs.
//
// Two readers: Indeed pages use the selectors below (best effort: Indeed's markup changes); every other
// job page (a company's careers page, a job board) is read from the page's structured JobPosting data or
// from the text the person selected; failing both, from the one <article> that is clearly the job ad
// (see byArticle). Never from guessed selectors and never from the whole page.
// On Indeed, the selectors are best effort. Selecting the job description
// with the mouse before clicking always works, and report() lists what the page really contains so the
// selectors can be corrected.
(function (root) {
  'use strict'

  var MARKER = 'SHORTLIST-CLIP/1'
  var MAX_DESCRIPTION = 50000
  var FIELD_MAX = 160
  // A real posting is far longer; shorter text is a preview or a fragment.
  var MIN_DESCRIPTION = 200
  // Control characters (except newline and tab) and the bidirectional overrides.
  var HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g
  // indeed.com and its subdomains (ae.indeed.com) and country domains (indeed.co.uk, indeed.fr).
  var INDEED_HOST = /^(?:[a-z0-9-]+\.)*indeed\.(?:com|co\.[a-z]{2}|[a-z]{2})$/i

  // The first entry of each list is the page's current layout (checked against a page report, 2026-11-20);
  // the rest are older layouts.
  var SELECTORS = {
    title: ['[data-testid="vj-job-title"]', '[data-testid="jobsearch-JobInfoHeader-title"]', 'h1.jobsearch-JobInfoHeader-title', '[data-testid*="JobInfoHeader-title"]', 'h1'],
    company: ['[data-testid="inlineHeader-companyName"]', '[data-testid*="companyName"]', '[data-company-name="true"]', 'a[href*="/cmp/"]'],
    location: ['[data-testid="inlineHeader-companyLocation"]', '[data-testid="job-location"]', '[data-testid*="companyLocation"]'],
    description: ['[data-testid="viewjob-job-content"]', '#jobDescriptionText', '[id*="jobDescription"]', '[data-testid*="jobDescription"]', '.jobsearch-JobComponent-description', '[class*="JobComponent-description"]']
  }
  // The current layout puts company, rating and place in one element: "Acme Ltd · 4.0 Dubai".
  var COMPANY_BLOCK = '[data-testid="company-info-metadata"]'
  // Link texts that are page furniture, not a company name (the header has a "Company reviews" link).
  var NOT_A_COMPANY = /^(?:company reviews|reviews|salaries|find salaries|companies)$/i
  // Text of the "report this job" button, which sits at the end of the job content.
  var TRAILING_NOISE = /\s*Is there a problem with this job\?\s*$/i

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

  /** Text that stops mid-sentence with an ellipsis and is short: a card snippet, not the posting. */
  function looksCut(text) {
    return /(?:\.\.\.|…)\s*$/.test(text) && text.length < 1000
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

  function all(doc, selector) {
    var found = []
    try {
      if (typeof doc.querySelectorAll === 'function') found = Array.prototype.slice.call(doc.querySelectorAll(selector))
      else if (typeof doc.querySelector === 'function') {
        var one = doc.querySelector(selector)
        if (one) found = [one]
      }
    } catch (e) {
      found = []
    }
    return found
  }

  function textOf(el) {
    return String((el && (el.innerText || el.textContent)) || '').trim()
  }

  /** The first non-empty text among the elements the selectors match, in selector order (skipping any `reject` matches). */
  function firstText(doc, selectors, reject) {
    for (var i = 0; i < selectors.length; i++) {
      var els = all(doc, selectors[i])
      for (var j = 0; j < els.length; j++) {
        var value = textOf(els[j])
        if (value && !(reject && reject.test(clean(value, FIELD_MAX)))) return value
      }
    }
    return ''
  }

  /** "Acme Ltd · 4.0 Dubai" (or the same on separate lines) -> { company: 'Acme Ltd', location: 'Dubai' }. */
  function companyBlock(doc) {
    var segments = textOf(all(doc, COMPANY_BLOCK)[0])
      .split(/[·\n]+/)
      .map(function (s) { return clean(s, FIELD_MAX) })
      .filter(Boolean)
    // A bare rating ("4.0", "4 out of 5"), or text that starts with one ("4.0 Dubai"). "3M" is not a rating.
    var rating = /^(?:\d(?:[.,]\d)?(?:\s*out of 5)?$|\d[.,]\d(?:\s|$))/i
    var company = segments[0] && !rating.test(segments[0]) && !NOT_A_COMPANY.test(segments[0]) ? segments[0] : ''
    var place = ''
    for (var i = segments.length - 1; i > 0 && !place; i--) {
      var s = segments[i].replace(/^\d(?:[.,]\d)?(?:\s*out of 5)?\s*/i, '').trim()
      if (s && s !== company) place = s
    }
    return { company: company, location: place }
  }

  /** The longest text among everything the selectors match: a short preview never beats the full text. */
  function longestText(doc, selectors) {
    var best = ''
    for (var i = 0; i < selectors.length; i++) {
      var els = all(doc, selectors[i])
      for (var j = 0; j < els.length; j++) {
        var value = textOf(els[j])
        if (value.length > best.length) best = value
      }
    }
    return best
  }

  var HEADING_SELECTOR = '[data-testid="vj-job-description-heading"], h1, h2, h3, h4, h5, h6, [role="heading"]'
  var HEADING_TEXT = /^(?:full )?job description$/i
  // Text that only the page frame has. If the "description" contains it, the whole page was taken.
  var PAGE_FRAME = /skip to main content/i

  /**
   * Fallback that does not depend on test ids: the page's own "Full job description" heading, and the
   * nearest enclosing block (at most five levels up) that holds a real amount of text after it.
   */
  function byHeading(doc) {
    var heads = all(doc, HEADING_SELECTOR)
    for (var i = 0; i < heads.length; i++) {
      var own = textOf(heads[i])
      if (!HEADING_TEXT.test(clean(own, 60))) continue
      var node = heads[i].parentElement
      for (var depth = 0; node && depth < 5; depth++, node = node.parentElement) {
        var text = textOf(node)
        if (text.length - own.length >= MIN_DESCRIPTION) return text
      }
    }
    return ''
  }

  /** Dashes and case ignored, so "A – B" in the page and "A - B" in the tab title compare equal. */
  function plain(value) {
    return clean(value, 400).replace(/[–—]/g, '-').toLowerCase()
  }

  function htmlToText(html) {
    return String(html == null ? '' : html)
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/\s*(?:p|div|li|ul|ol|h[1-6]|tr)\s*>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
  }

  function findPosting(node) {
    if (!node || typeof node !== 'object') return null
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) {
        var hit = findPosting(node[i])
        if (hit) return hit
      }
      return null
    }
    var type = node['@type']
    if (type === 'JobPosting' || (Array.isArray(type) && type.indexOf('JobPosting') >= 0)) return node
    return findPosting(node['@graph'])
  }

  /** The page's structured JobPosting data, if it has any: { title, company, location, description }. */
  function structured(doc) {
    var scripts = all(doc, 'script[type="application/ld+json"]')
    for (var i = 0; i < scripts.length; i++) {
      var data
      try {
        data = JSON.parse(String(scripts[i].textContent || ''))
      } catch (e) {
        continue
      }
      var p = findPosting(data)
      if (!p) continue
      var org = p.hiringOrganization
      var place = Array.isArray(p.jobLocation) ? p.jobLocation[0] : p.jobLocation
      var addr = (place && place.address) || {}
      return {
        title: clean(p.title, FIELD_MAX),
        company: clean(org && typeof org === 'object' ? org.name : org, FIELD_MAX),
        location: clean(typeof addr === 'object' ? addr.addressLocality || addr.addressRegion || '' : addr, FIELD_MAX),
        description: cleanDescription(htmlToText(p.description))
      }
    }
    return null
  }

  /** Every JobPosting in the page's structured data (a page that lists several jobs has several). */
  function postings(doc) {
    var found = []
    var scripts = all(doc, 'script[type="application/ld+json"]')
    function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 6) return
      if (Array.isArray(node)) return node.forEach(function (n) { walk(n, depth + 1) })
      var type = node['@type']
      if (type === 'JobPosting' || (Array.isArray(type) && type.indexOf('JobPosting') >= 0)) return void found.push(node)
      walk(node['@graph'], depth + 1)
      walk(node.itemListElement, depth + 1)
      walk(node.item, depth + 1)
    }
    for (var i = 0; i < scripts.length; i++) {
      try {
        walk(JSON.parse(String(scripts[i].textContent || '')), 0)
      } catch (e) {
        // not valid JSON: ignore this block
      }
    }
    return found
  }

  // Parameters that only say where a click came from.
  var TRACKING = /^(?:utm_.*|fbclid|gclid|msclkid|dclid|mc_.*|ref|refid|referrer|trk|trackingid|trackid|tracking|src|source|campaign|cmpid|cid|ccid)$/i

  /** A page's address for the job list: https only, no login part, no tracking parameters, no fragment, not too long. */
  function genericLink(href) {
    try {
      var url = new URL(String(href))
      if (url.protocol !== 'https:' || !url.hostname) return ''
      url.username = ''
      url.password = ''
      url.hash = ''
      Array.from(url.searchParams.keys()).forEach(function (k) {
        if (TRACKING.test(k)) url.searchParams.delete(k)
      })
      var out = url.href
      return out.length > 500 ? '' : out
    } catch (e) {
      return ''
    }
  }

  // linkedin.com and its subdomains (www.linkedin.com).
  var LINKEDIN_HOST = /^(?:[a-z0-9-]+\.)*linkedin\.com$/i
  var LINKEDIN_ABOUT = '[id^="JobDetails_AboutTheJob_"]'

  /** The open job's number: ?currentJobId=... on the search view, /jobs/view/<id> on the job's own page. */
  function linkedInJobId(href) {
    try {
      var url = new URL(String(href))
      var id = url.searchParams.get('currentJobId')
      if (id && /^[0-9]{5,15}$/.test(id)) return id
      var m = /\/jobs\/view\/(?:[^/?#]*-)?([0-9]{5,15})(?:[/?#]|$)/.exec(url.pathname)
      return m ? m[1] : ''
    } catch (e) {
      return ''
    }
  }

  /** "(5) Job title | Company | LinkedIn" -> { title, company }; null for any other form of tab title. */
  function parseLinkedInTitle(raw) {
    var parts = clean(raw, 400).replace(/^\(\d+\)\s*/, '').split(/\s+\|\s+/)
    if (parts.length < 3 || !/^linkedin$/i.test(parts[parts.length - 1])) return null
    return { title: parts.slice(0, -2).join(' | '), company: parts[parts.length - 2] }
  }

  /**
   * LinkedIn's open job: the description block the page labels "JobDetails_AboutTheJob_<id>" (matched to the job
   * number in the address), and the job and company from the tab title. Returns null when this is not that layout,
   * so the generic reader can try. Checked against a page report, 2026-11-23.
   */
  function readLinkedIn(doc, loc, selection, data) {
    var id = linkedInJobId(loc.href)
    var from = {}
    var description = cleanDescription(selection)
    from.description = 'selection'
    if (description.length < MIN_DESCRIPTION) {
      var blocks = all(doc, LINKEDIN_ABOUT).filter(function (el) {
        return id ? String(el.id || '').slice(-id.length) === id : true
      })
      // Without a job number in the address, only a single block is unambiguous.
      if (!id && blocks.length !== 1) return null
      if (!blocks.length) return null
      description = cleanDescription(
        textOf(blocks[0])
          .replace(/^\s*About the job\s*/i, '')
          .replace(/\s*(?:…|\.\.\.)\s*more\s*$/i, '')
          .replace(/\s*Show less\s*$/i, '')
      )
      from.description = 'page'
    }
    if (description.length < MIN_DESCRIPTION) return null
    if (looksCut(description)) return { ok: false, reason: 'truncated' }

    var tab = parseLinkedInTitle(doc.title)
    var title = data && data.title
    from.title = title ? 'data' : ''
    if (!title && tab) { title = tab.title; from.title = 'tab' }
    if (!title) { title = clean(firstText(doc, ['h1']), FIELD_MAX); from.title = title ? 'page' : '' }
    if (!title) return { ok: false, reason: 'noTitle' }
    var company = data && data.company
    from.company = company ? 'data' : ''
    if (!company && tab && tab.company) { company = tab.company; from.company = 'tab' }
    var where = data && data.location
    from.location = where ? 'data' : ''
    var link = id ? 'https://www.linkedin.com/jobs/view/' + id + '/' : genericLink(loc.href)
    var clip = buildClip({ title: clean(title, FIELD_MAX), company: clean(company, FIELD_MAX), location: where || '', link: link, description: description })
    return { ok: true, clip: clip, summary: { title: clean(title, FIELD_MAX), company: clean(company, FIELD_MAX), location: where || '', chars: description.length, from: from } }
  }

  // glassdoor.com and its country sites (glassdoor.co.uk, glassdoor.com.au, glassdoor.ae ...).
  var GLASSDOOR_HOST = /^(?:[a-z0-9-]+\.)*glassdoor\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2})$/i
  var GLASSDOOR_TITLE = 'h1[id^="jd-job-title-"]'
  var GLASSDOOR_HEADER = '[data-test="job-details-header"]'
  // The description block carries no id; its class name starts with the page module's name (the rest is a build hash).
  var GLASSDOOR_DESCRIPTION = ['[class*="JobDetails_jobDescription__"]', '[data-test="jobDescriptionContent"]']

  /** Glassdoor's open job: title heading, company from the header's first line, description block. null if not that layout. */
  function readGlassdoor(doc, loc, selection, data) {
    var heading = all(doc, GLASSDOOR_TITLE)[0]
    var from = {}
    var description = cleanDescription(selection)
    from.description = 'selection'
    if (description.length < MIN_DESCRIPTION) {
      description = cleanDescription(
        longestText(doc, GLASSDOOR_DESCRIPTION)
          .replace(/\n\s*Is my resume a good match\?[\s\S]*$/i, '')
          .replace(/\s*Show (?:more|less)\s*$/i, '')
      )
      from.description = 'page'
    }
    if (description.length < MIN_DESCRIPTION) return null
    if (looksCut(description)) return { ok: false, reason: 'truncated' }

    var title = (data && data.title) || ''
    from.title = title ? 'data' : ''
    if (!title && heading) { title = clean(textOf(heading), FIELD_MAX); from.title = title ? 'page' : '' }
    if (!title) { title = clean(firstText(doc, ['h1']), FIELD_MAX); from.title = title ? 'page' : '' }
    if (!title) return { ok: false, reason: 'noTitle' }

    var company = (data && data.company) || ''
    from.company = company ? 'data' : ''
    if (!company) {
      // The employer's name is the header's <h4> (checked on a live page, 2026-11-23); failing that, the header's
      // first line, which holds the name and then its rating: "Adobe\n4.0 ★\nSoftware Engineer ...".
      company = clean(firstText(doc, [GLASSDOOR_HEADER + ' [class*="EmployerProfile_employerNameHeading"] h4', GLASSDOOR_HEADER + ' h4']), FIELD_MAX)
      if (!company) {
        var first = textOf(all(doc, GLASSDOOR_HEADER)[0]).split(/\n+/)[0]
        company = clean(String(first || '').replace(/\s*[0-9](?:[.,][0-9])?\s*★?\s*$/, ''), FIELD_MAX)
      }
      if (company && plain(company) === plain(title)) company = ''
      from.company = company ? 'page' : ''
    }
    var where = (data && data.location) || clean(firstText(doc, [GLASSDOOR_HEADER + ' [data-test="location"]', '[data-test="location"]']), FIELD_MAX)
    from.location = where ? (data && data.location ? 'data' : 'page') : ''
    var idMatch = heading && /^jd-job-title-([0-9]{6,20})$/.exec(String(heading.id || ''))
    var link = idMatch ? 'https://www.glassdoor.com/job-listing/j?jl=' + idMatch[1] : genericLink(loc.href)
    var clip = buildClip({ title: title, company: company, location: where, link: link, description: description })
    return { ok: true, clip: clip, summary: { title: title, company: company, location: where, chars: description.length, from: from } }
  }

  // The last resort for a careers page with no structured data and no selection: the one <article> that
  // is clearly this page's job ad. These parts of it are never the ad.
  var NOT_AD_TAG = /^(?:FORM|DIALOG|BUTTON|INPUT|TEXTAREA|SELECT|LABEL|NAV|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|IFRAME)$/
  // Class names that mark text a person never sees (screen-reader text, spam traps).
  var HIDDEN_CLASS = /(?:^|[\s_-])(?:sr-only|sr|visually-?hidden|screen-reader(?:-only|-text)?|honeypot|trap)(?=$|\s)/i
  // A job ad has at least one of these section headings, and says somewhere how to apply.
  var JOB_HEADING = /^(?:(?:key |your |main )?responsibilities|(?:job |minimum |preferred )?requirements|(?:minimum |preferred )?qualifications|what you(?:['’]ll| will)(?: be)? do(?:ing)?|what you(?:['’]ll)? (?:need|bring)|who you are|what we(?:['’]re| are) looking for|about (?:the|this) (?:role|job|position|opportunity)|the role|your role|job description|skills(?: and experience| required)?)\s*:?$/i
  // A bare "applications" is not enough: writing about software is full of it.
  var APPLY_WORD = /\b(?:how to apply|to apply|apply (?:now|today|here|online|by)|apply (?:for|to) (?:this|the|our)|(?:interested in )applying|your application|submit (?:an |your )?application|applicants)\b/i

  /** Not part of the ad: a form or control, or something the page does not show. */
  function leftOut(el, view) {
    if (NOT_AD_TAG.test(String(el.tagName || '').toUpperCase())) return true
    var attr = function (name) { return el.getAttribute ? el.getAttribute(name) : null }
    if (attr('hidden') !== null || attr('aria-hidden') === 'true') return true
    if (HIDDEN_CLASS.test(String(typeof el.className === 'string' ? el.className : ''))) return true
    var style = view && view.getComputedStyle ? view.getComputedStyle(el) : null
    if (!style) return false
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0' || style.fontSize === '0px') return true
    if (style.position !== 'absolute' && style.position !== 'fixed') return false
    // Pushed off the page, or shrunk and clipped to nothing.
    if (parseFloat(style.left) <= -999 || parseFloat(style.top) <= -999) return true
    return style.overflow === 'hidden' && parseFloat(style.width) <= 1 && parseFloat(style.height) <= 1
  }

  /**
   * The element's visible text without the left-out parts. It reads the live page (a detached copy has
   * no layout, so it would lose line breaks and bring hidden text back): a part with nothing to leave
   * out is taken whole, otherwise its children are read one by one.
   */
  function adText(el, view) {
    function dirty(node) {
      return Array.prototype.some.call(node.children || [], function (kid) { return leftOut(kid, view) || dirty(kid) })
    }
    function read(node) {
      if (!dirty(node)) return textOf(node)
      var out = ''
      Array.prototype.forEach.call(node.childNodes || [], function (kid) {
        if (kid.nodeType === 3) {
          out += String(kid.textContent || '').replace(/\s+/g, ' ')
        } else if (kid.nodeType === 1 && !leftOut(kid, view)) {
          var style = view && view.getComputedStyle ? view.getComputedStyle(kid) : null
          var text = read(kid)
          if (!text) return
          out += style && /^inline/.test(style.display) ? text : '\n' + text + '\n'
        }
      })
      return out.replace(/[ \t]*\n[ \t]*/g, '\n').trim()
    }
    return read(el)
  }

  /**
   * { title, text } from the page's job ad block, or null. All must hold: exactly one <article> holds the
   * page heading (or is labelled by it), it has a job-ad section heading, and it says how to apply.
   */
  function byArticle(doc) {
    var h1s = all(doc, 'h1')
    var matches = []
    all(doc, 'article').forEach(function (article) {
      var label = article.getAttribute && article.getAttribute('aria-labelledby')
      var inside = all(article, 'h1')
      var named = h1s.filter(function (h) { return label && h.id === label })[0]
      var heading = named || (inside.length === 1 ? inside[0] : null)
      if (heading) matches.push({ article: article, heading: heading })
    })
    if (matches.length !== 1) return null
    var article = matches[0].article
    var isJobAd = all(article, 'h2, h3, h4, strong').some(function (h) { return JOB_HEADING.test(clean(textOf(h), FIELD_MAX)) })
    if (!isJobAd || !APPLY_WORD.test(textOf(article))) return null
    var title = clean(textOf(matches[0].heading), FIELD_MAX)
    var text = cleanDescription(adText(article, doc.defaultView))
    return title && text.length >= MIN_DESCRIPTION ? { title: title, text: text } : null
  }

  /** A job page that is not Indeed: structured data, what the person selected, or the page's job ad block. */
  function readGeneric(doc, loc, selection) {
    var list = postings(doc)
    if (GLASSDOOR_HOST.test(String(loc.hostname))) {
      var gd = readGlassdoor(doc, loc, selection, list.length === 1 ? structured(doc) : null)
      if (gd) return gd
    }
    if (LINKEDIN_HOST.test(String(loc.hostname))) {
      var li = readLinkedIn(doc, loc, selection, list.length === 1 ? structured(doc) : null)
      if (li) return li
    }
    var data = structured(doc)
    var from = {}
    var description = cleanDescription(selection)
    from.description = 'selection'
    if (description.length < MIN_DESCRIPTION) {
      // Several jobs on the page (a search results page): the data does not say which one the person means.
      if (list.length > 1) return { ok: false, reason: 'several' }
      description = data ? data.description : ''
      from.description = 'data'
    }
    // LinkedIn and Glassdoor have their own readers; if those found nothing, only a selection counts.
    var ad = null
    if (description.length < MIN_DESCRIPTION && !list.length && !LINKEDIN_HOST.test(String(loc.hostname)) && !GLASSDOOR_HOST.test(String(loc.hostname))) {
      ad = byArticle(doc)
      if (ad) {
        description = ad.text
        from.description = 'block'
      }
    }
    if (description.length < MIN_DESCRIPTION) return { ok: false, reason: 'noDescription' }
    if (looksCut(description)) return { ok: false, reason: 'truncated' }

    var title = data && list.length === 1 ? data.title : ''
    from.title = title ? 'data' : ''
    if (!title && ad) {
      title = ad.title
      from.title = 'page'
    }
    if (!title) {
      title = clean(firstText(doc, ['h1']), FIELD_MAX)
      from.title = title ? 'page' : ''
    }
    if (!title) {
      title = clean(doc.title, FIELD_MAX)
      from.title = title ? 'tab' : ''
    }
    if (!title) return { ok: false, reason: 'noTitle' }

    var company = data && list.length === 1 ? data.company : ''
    from.company = company ? 'data' : ''
    if (!company) {
      var meta = doc.querySelector && doc.querySelector('meta[property="og:site_name"]')
      company = clean(meta && meta.getAttribute && meta.getAttribute('content'), FIELD_MAX)
      from.company = company ? 'page' : ''
    }
    var where = data && list.length === 1 ? data.location : ''
    from.location = where ? 'data' : ''
    var clip = buildClip({ title: title, company: company, location: where, link: genericLink(loc.href), description: description })
    return { ok: true, clip: clip, summary: { title: title, company: company, location: where, chars: description.length, from: from } }
  }

  function buildClip(parts) {
    var head = [MARKER, 'Title: ' + clean(parts.title, FIELD_MAX)]
    if (parts.company) head.push('Company: ' + clean(parts.company, FIELD_MAX))
    if (parts.location) head.push('Location: ' + clean(parts.location, FIELD_MAX))
    if (parts.link) head.push('Link: ' + parts.link)
    return head.join('\n') + '\n---\n' + cleanDescription(parts.description)
  }

  /**
   * doc: the page's document (querySelector, querySelectorAll and title are used); loc: its location;
   * selection: the text the person has selected, if any.
   * Returns { ok: true, clip, summary } or { ok: false, reason }. summary.from says where each part
   * came from, so the popup can show what was found.
   */
  function readPage(doc, loc, selection) {
    if (!loc || !loc.hostname || !/^https?:/i.test(String(loc.href || ''))) return { ok: false, reason: 'notAPage' }
    if (!isIndeedHost(loc.hostname)) return readGeneric(doc, loc, selection)
    var data = structured(doc)
    var fromTab = parseDocumentTitle(doc.title)
    var from = {}

    var title = clean(firstText(doc, SELECTORS.title).replace(/\s*-\s*job post$/i, ''), FIELD_MAX)
    from.title = title ? 'page' : ''
    if (!title && data && data.title) { title = data.title; from.title = 'data' }
    if (!title && fromTab.title) { title = fromTab.title; from.title = 'tab' }
    // The tab title is the steadiest thing on the page. A page element that the tab title does not
    // contain (a "Jobs" heading, a list header) is not this job's title.
    if (from.title === 'page' && fromTab.location && plain(doc.title).indexOf(plain(title)) < 0) { title = fromTab.title; from.title = 'tab' }

    var block = companyBlock(doc)
    var company = block.company || clean(firstText(doc, SELECTORS.company, NOT_A_COMPANY), FIELD_MAX)
    if (company && plain(company) === plain(title)) company = ''
    from.company = company ? 'page' : ''
    if (!company && data && data.company) { company = data.company; from.company = 'data' }

    var where = clean(firstText(doc, SELECTORS.location), FIELD_MAX) || block.location
    from.location = where ? 'page' : ''
    if (!where && data && data.location) { where = data.location; from.location = 'data' }
    if (!where && fromTab.location) { where = fromTab.location; from.location = 'tab' }

    // What the person selected wins: it is how they correct a page the selectors do not understand.
    var description = cleanDescription(selection)
    from.description = 'selection'
    if (description.length < MIN_DESCRIPTION) {
      var fromPage = cleanDescription(longestText(doc, SELECTORS.description).replace(TRAILING_NOISE, ''))
      if (fromPage.length < MIN_DESCRIPTION) fromPage = cleanDescription(byHeading(doc).replace(TRAILING_NOISE, ''))
      // Never copy the page frame: it means the block taken was the whole page.
      if (PAGE_FRAME.test(fromPage)) fromPage = ''
      var fromData = data ? data.description : ''
      description = fromData.length > fromPage.length ? fromData : fromPage
      from.description = fromData.length > fromPage.length ? 'data' : 'page'
    }
    if (description.length < MIN_DESCRIPTION) return { ok: false, reason: 'noDescription' }
    if (looksCut(description)) return { ok: false, reason: 'truncated' }
    if (!title) return { ok: false, reason: 'noTitle' }
    var clip = buildClip({ title: title, company: company, location: where, link: canonicalLink(loc.href), description: description })
    return { ok: true, clip: clip, summary: { title: title, company: company, location: where, chars: description.length, from: from } }
  }

  /**
   * A short structural report of the page for fixing the selectors: element names, ids, test ids,
   * class names and text LENGTHS, with at most the first 50 characters of each text. Not the posting.
   */
  function report(doc, loc) {
    if (!loc || !loc.hostname) return 'Not a web page.'
    var lines = ['SHORTLIST-PAGE-REPORT/1', 'host: ' + clean(loc.hostname, 80), 'path: ' + clean(loc.pathname, 120), 'tab title: ' + clean(doc.title, 200)]
    var frames = all(doc, 'iframe').map(function (f) {
      return clean(f.id || f.getAttribute('title') || 'unnamed', 40)
    })
    lines.push('iframes: ' + frames.length + (frames.length ? ' (' + frames.slice(0, 6).join(', ') + ')' : ''))
    lines.push('structured job data: ' + (structured(doc) ? 'JobPosting found' : 'none'))
    lines.push('selector hits: ' + ['title', 'company', 'location', 'description'].map(function (k) {
      return k + '=' + (k === 'description' ? longestText(doc, SELECTORS[k]).length : firstText(doc, SELECTORS[k], k === 'company' ? NOT_A_COMPANY : undefined).length)
    }).join(' ') + ' companyBlock=' + textOf(all(doc, COMPANY_BLOCK)[0]).length)
    lines.push('description by heading: ' + byHeading(doc).length)
    // Repeated items (the cards of a job list) are shown a few times each, so the open job's own parts are reached.
    var els = all(doc, '[data-testid], [data-test], [id], [class*="JobDetails"], [class*="escription"]')
    var shown = 0
    var seen = {}
    for (var i = 0; i < els.length && shown < 120; i++) {
      var el = els[i]
      var testid = (el.getAttribute && (el.getAttribute('data-testid') || el.getAttribute('data-test'))) || ''
      var id = el.id || ''
      if (!/job|company|desc|title|location|salary|header|snippet|summary|apply|employer|about|detail|jd-/i.test(testid + ' ' + id + ' ' + clean(el.className, 120))) continue
      var text = textOf(el)
      if (text.length < 15 || text.length > 30000) continue
      var pattern = String(el.tagName || '') + ' ' + id.replace(/[0-9]+/g, '#') + ' ' + testid.replace(/[0-9]+/g, '#')
      seen[pattern] = (seen[pattern] || 0) + 1
      if (seen[pattern] > 2) continue
      shown++
      lines.push(
        String(el.tagName || '').toLowerCase() + ' id=' + clean(id, 40) + ' testid=' + clean(testid, 60) + ' class=' + clean(el.className, 50) + ' len=' + text.length + ' "' + clean(text, 50) + '"'
      )
    }
    // The blocks nested inside the job-details container (class names, sizes, first characters), to find which holds the description.
    var root = all(doc, '[class*="JobDetails_jobDetailsContainer"], [class*="jobDetailsContainer"]')[0]
    if (root) {
      lines.push('outline of the job details block:')
      var budget = { left: 60 }
      var walk = function (node, depth) {
        var kids = Array.prototype.slice.call(node.children || [])
        for (var k = 0; k < kids.length && budget.left > 0; k++) {
          var kid = kids[k]
          var len = textOf(kid).length
          if (len < 40) continue
          budget.left--
          lines.push(new Array(depth + 1).join('  ') + String(kid.tagName || '').toLowerCase() + ' class=' + clean(kid.className, 60) + ' len=' + len + ' "' + clean(textOf(kid), 40) + '"')
          if (depth < 4) walk(kid, depth + 1)
        }
      }
      walk(root, 1)
    }
    return lines.join('\n')
  }

  var api ={ MARKER: MARKER, readPage: readPage, report: report, buildClip: buildClip, parseDocumentTitle: parseDocumentTitle, canonicalLink: canonicalLink, genericLink: genericLink, isIndeedHost: isIndeedHost, htmlToText: htmlToText }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.__shortlistCapture = api
})(typeof globalThis !== 'undefined' ? globalThis : this)
