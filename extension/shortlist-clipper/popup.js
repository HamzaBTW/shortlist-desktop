// Runs when the person clicks the toolbar button. Reads the open tab with capture.js, copies the
// result to the clipboard and says what it copied and where each part came from. Page text is only
// ever shown with textContent.
'use strict'

var statusEl = document.getElementById('status')
var detailEl = document.getElementById('detail')
var reportBtn = document.getElementById('report')
var againBtn = document.getElementById('again')
var tabId = null

var MESSAGES = {
  notAPage: 'This button works on a web page with a job on it. Open the job posting, then click it again.',
  several: 'This page lists several jobs. Open one job, or select its description with your mouse, then click the button again.',
  noDescription: "Couldn't find the whole job text on this page. Select the job description with your mouse, then click the button again.",
  truncated: 'Only a short preview of the job was found. Open the job itself, or select the whole description with your mouse, then click the button again.',
  noTitle: "Couldn't read the job title. Select the job description with your mouse, then click the button again.",
  failed: "Couldn't read this page. Reload it and try again.",
  copyFailed: "Couldn't copy to the clipboard. Click the button again."
}

var SOURCE = { page: 'from the page', data: 'from the page data', tab: 'from the tab title', selection: 'from your selection', block: "from the page's main block" }

function show(text, extra, ok) {
  statusEl.textContent = text
  statusEl.className = ok ? 'ok' : ''
  detailEl.textContent = extra || ''
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch (e) {
    var box = document.createElement('textarea')
    box.value = text
    document.body.appendChild(box)
    box.select()
    var done = document.execCommand('copy')
    box.remove()
    return done
  }
}

function found(label, value, source) {
  return label + ': ' + (value ? source ? SOURCE[source] || 'found' : 'found' : 'not found')
}

async function inject(func) {
  await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ['capture.js'] })
  var run = await chrome.scripting.executeScript({ target: { tabId: tabId }, func: func })
  return run && run[0] && run[0].result
}

async function main() {
  var tabs = await chrome.tabs.query({ active: true, currentWindow: true })
  var tab = tabs[0]
  if (!tab || tab.id == null) return show(MESSAGES.failed)
  tabId = tab.id
  reportBtn.hidden = false
  var result
  try {
    result = await inject(function () {
      return globalThis.__shortlistCapture.readPage(document, location, String(getSelection()))
    })
  } catch (e) {
    return show(MESSAGES.failed)
  }
  if (!result) return show(MESSAGES.failed)
  if (!result.ok) return show(MESSAGES[result.reason] || MESSAGES.failed)
  var copied = await copy(result.clip)
  var s = result.summary
  var lines =
    [
      found('Company', s.company, s.from.company),
      found('Place', s.location, s.from.location),
      s.chars + ' characters of job text ' + (SOURCE[s.from.description] || '')
    ].join(' · ') + '.'
  var warn = s.company ? '' : ' The company was not found, so check the posting names it.'
  if (s.from.description === 'block') warn += ' This page publishes no job details, so check the text is the whole job.'
  await deliver(result.clip, s.title, lines + warn, copied)
}

/** The job is on the clipboard; now try the link to the app, and say what happened. */
async function deliver(clip, title, lines, copied) {
  againBtn.hidden = true
  show('Sending to Shortlist…', '')
  var answer = await globalThis.__shortlistLink.send(chrome.runtime, clip, {
    onSlow: function () {
      show('Starting Shortlist…', title + ' is on its way. A small window opens in a few seconds.')
    }
  })
  if (answer.state === 'sent') return show('Sent: ' + title, lines + ' Shortlist is showing it.', true)
  // Not sent: the clipboard is the way, so it must have worked.
  if (!copied) return show(MESSAGES.copyFailed)
  if (answer.state === 'notOn') {
    return show(
      'Copied: ' + title,
      lines + ' Now switch to Shortlist. To have this button send the job to Shortlist for you, turn on "Send jobs straight to Shortlist" in Shortlist’s Settings.',
      true
    )
  }
  againBtn.hidden = false
  againBtn.onclick = function () {
    deliver(clip, title, lines, copied)
  }
  if (answer.state === 'refused') return show("Shortlist didn't take this job.", 'The job is copied. Open Shortlist and add it from Add a job, or send it again.')
  show("▲ Shortlist didn't answer in time.", 'The job is copied. Open Shortlist and it will offer it, or send it again.')
}

reportBtn.addEventListener('click', async function () {
  if (tabId == null) return
  try {
    var text = await inject(function () {
      return globalThis.__shortlistCapture.report(document, location)
    })
    if (text && (await copy(text))) show('Page report copied', 'Paste it into your chat with the developer. It holds element names and sizes, not the posting.', true)
    else show(MESSAGES.copyFailed)
  } catch (e) {
    show(MESSAGES.failed)
  }
})

main()
