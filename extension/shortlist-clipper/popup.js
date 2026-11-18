// Runs when the person clicks the toolbar button. Reads the open tab with capture.js, copies the
// result to the clipboard and says what it copied. Page text is only ever shown with textContent.
'use strict'

var statusEl = document.getElementById('status')
var detailEl = document.getElementById('detail')

var MESSAGES = {
  notIndeed: 'This button works on an Indeed job page. Open a job on Indeed, then click it again.',
  noDescription: "Couldn't find the job text on this page. Select the job description with your mouse, then click the button again.",
  noTitle: "Couldn't read the job title. Select the job description with your mouse, then click the button again.",
  failed: "Couldn't read this page. Reload it and try again.",
  copyFailed: "Couldn't copy to the clipboard. Click the button again."
}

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

async function main() {
  var tabs = await chrome.tabs.query({ active: true, currentWindow: true })
  var tab = tabs[0]
  if (!tab || tab.id == null) return show(MESSAGES.failed)
  var result
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['capture.js'] })
    var run = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: function () {
        return globalThis.__shortlistCapture.readPage(document, location, String(getSelection()))
      }
    })
    result = run && run[0] && run[0].result
  } catch (e) {
    return show(MESSAGES.failed)
  }
  if (!result) return show(MESSAGES.failed)
  if (!result.ok) return show(MESSAGES[result.reason] || MESSAGES.failed)
  if (!(await copy(result.clip))) return show(MESSAGES.copyFailed)
  var s = result.summary
  var line = [s.company, s.location].filter(Boolean).join(' · ')
  show('Copied: ' + s.title, (line ? line + '. ' : '') + 'Now switch to Shortlist and choose Add a job.', true)
}

main()
