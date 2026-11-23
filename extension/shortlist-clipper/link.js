// Shortlist clipper: sends the copied job to the Shortlist app on this computer, if the person turned that on
// in Shortlist's Settings. The browser starts a small helper program that Shortlist registered (a "native
// messaging host", named below); the helper passes the job to the app over a pipe that only this computer can
// reach, and starting the app first if it is closed. Nothing goes over the internet. The job is always copied to
// the clipboard too, so if this link is not turned on, or does not answer, the old way (Add a job) still works.
(function (root) {
  'use strict'

  // Must equal NATIVE_HOST_NAME in src/shared/native-host.ts (a test checks it).
  var HOST = 'io.github.hamzabtw.shortlist'
  var TIMEOUT_MS = 20000 // the helper waits up to about 15 seconds for the app to start
  var SLOW_MS = 1200 // after this long without an answer the app is probably starting

  /**
   * What an answer means. reply: what the helper said; error: the browser's message if it could not reach
   * the helper at all. Returns 'sent' (the app took the job), 'refused' (the app did not take it),
   * 'notOn' (no helper is registered: the link is not turned on) or 'silent' (no usable answer).
   */
  function classify(reply, error) {
    if (error) {
      if (/not found|forbidden|not allowed/i.test(String(error))) return 'notOn'
      return 'silent'
    }
    if (reply && reply.ok === true) return 'sent'
    if (reply && reply.ok === false) return 'refused'
    return 'silent'
  }

  /**
   * Sends one job. runtime is chrome.runtime. Resolves with { state, started }: state as in classify, started
   * true if the helper had to start the app. onSlow() is called once if there is no answer after SLOW_MS.
   */
  function send(runtime, clip, opts) {
    var o = opts || {}
    var timeout = o.timeoutMs || TIMEOUT_MS
    var slow = o.slowMs || SLOW_MS
    return new Promise(function (resolve) {
      var done = false
      var timers = []
      function finish(result) {
        if (done) return
        done = true
        timers.forEach(clearTimeout)
        resolve(result)
      }
      if (!runtime || typeof runtime.sendNativeMessage !== 'function') return finish({ state: 'notOn', started: false })
      if (o.onSlow) timers.push(setTimeout(o.onSlow, slow))
      timers.push(setTimeout(function () { finish({ state: 'silent', started: false }) }, timeout))
      try {
        runtime.sendNativeMessage(HOST, { type: 'clip', text: clip }, function (reply) {
          var error = runtime.lastError && runtime.lastError.message
          finish({ state: classify(reply, error), started: Boolean(reply && reply.started) })
        })
      } catch (e) {
        finish({ state: 'notOn', started: false })
      }
    })
  }

  var api = { HOST: HOST, TIMEOUT_MS: TIMEOUT_MS, SLOW_MS: SLOW_MS, classify: classify, send: send }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.__shortlistLink = api
})(typeof globalThis !== 'undefined' ? globalThis : this)
