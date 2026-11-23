// Names the browser button and the app's helper agree on. The extension (extension/shortlist-clipper) is plain
// JavaScript and repeats the host name; a test checks the values match.

/** The native messaging host's name. Lower case letters, digits, dots and underscores only. */
export const NATIVE_HOST_NAME = 'io.github.hamzabtw.shortlist'

/**
 * The button's extension ID, fixed by the "key" in its manifest (the ID is derived from that public key).
 * The host manifest's allowed_origins names exactly this one extension, so no other extension can reach the helper.
 * The matching private key was not kept: it is only needed to sign a packaged extension.
 */
export const CLIPPER_EXTENSION_ID = 'aipglfheejfcgkmojbacjmlfkiggkdgn'
