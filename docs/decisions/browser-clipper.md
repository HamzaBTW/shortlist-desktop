# Decision: a browser button for Indeed jobs

**Status:** accepted, 2026-11-18 (experimental)

## Context
A person who finds a job on Indeed and pastes its link into **Add a job** gets nothing: Indeed's terms
prohibit automated access, so the framework never opens an Indeed page. The Indeed connector can search,
but its `get_job_details` only accepts the connector's own session ids, never the job key in a link, and a
search by company and title only finds a job the connector happens to hold. Pasting the whole posting
works, but it defeats the point of the app.

## Options considered
| Option | Verdict |
|---|---|
| Fetch the page, drive the person's logged-in browser, stealth browsers, proxies, paid unblocking or scraping services | Rejected. Breaks Indeed's terms, reuses a session or evades bot detection, and a public app would pass that risk to every user. |
| An official Indeed API for job seekers | None known. The connector is the official route. |
| Look the job up through the connector by company and title | Built in the framework (`/apply`, `tools/indeed_match.py`), best effort only. |
| **A browser extension the person clicks** | **Chosen.** It reads the page in front of the person, on their click, and hands the text over like a paste. |

## Decision
- A popup-only Manifest V3 extension (`extension/shortlist-clipper/`) with exactly `activeTab`, `scripting`
  and `clipboardWrite`. No host permissions, no content scripts, no background code, no network, no storage.
- It copies a labelled text block (`SHORTLIST-CLIP/1`) to the clipboard. If it cannot find the job text it
  copies nothing and says so. It never falls back to the whole page.
- While **Add a job** is open, the main process looks at the clipboard and passes the screens only a valid
  block (`src/shared/clip.ts`). Everything else on the clipboard is ignored and never logged.
- The block is **untrusted pasted text**: the marker proves nothing, so it goes to `/apply` like text the
  person typed and through the framework's posting gate. The Indeed address is kept on the job in the app
  and is never put in the text sent to the AI (a link there could send the command down its Indeed-link
  branch).
- **Auto-start, on by default (chosen by the user, 2026-11-18):** coming back to the app starts the fit check
  by itself, but only for a block copied while the app was in the background (`shouldAutoStart`), once per
  block, only when no other job is running and the folder and engine are ready; otherwise the job is offered
  in Add a job. A block already on the clipboard at launch counts as handled. The cost of a web page abusing
  this is one scoring run on the person's plan or key (the run only scores; the posting gate and permission
  rules still apply). A Settings switch turns it off.
- Clipboard hand-off first; a `shortlist://` link would add an entry point any web page could trigger.
- Shipped as a folder next to the app (`extraResources`) to load unpacked; a store listing comes later.

## Consequences
- An outside Indeed job costs one click plus **Add a job**, with no typing or pasting of the posting.
- Indeed's terms restrict automated access. A person-triggered read of the open page is a grey area and
  the README says so; whether to use the button is the user's decision. If Indeed objects, remove the
  Indeed-specific selectors and the extension.
- The selectors in `capture.js` come from Indeed's page markup, which changes and which could not be tested
  against real Indeed pages while building this (no automated access to Indeed). They need a real-page
  check, and selecting the description with the mouse is the fallback.
- Two writers of one format (the extension and `src/shared/clip.ts`): a test builds a block with the
  extension's code and reads it with the app's, so they cannot drift apart unnoticed.

## Revisit when
- Indeed changes its page and the selectors stop matching.
- The connector accepts a job key or link (then the lookup replaces most of this).
- A browser store listing is wanted (review, icons, a privacy policy).


## Update 2026-11-23: other job pages
The button now works on any https job page, not only Indeed. Indeed keeps its own reader (selectors, best effort). Every other site
is read only from its structured `JobPosting` data or the person's selection: no per-site selectors, never the page text, and a page with
several JobPosting entries is refused (`several`). No new browser permission was needed (`activeTab` already covers the tab that was
clicked). The app keeps a cleaned https link for any site (no login part, tracking parameters and fragment removed, local/private hosts
and over-long links dropped); the link is only for opening the posting later, never fetched, never sent to the AI. LinkedIn and Glassdoor
are not special-cased: their pages work through the same two routes, and the README warns that their terms are stricter.

## Update 2026-11-23: direct send, small window, background icon (Windows)
- **Direct send** (Settings switch, off by default): the popup can hand the job to the app instead of only copying it. Browsers allow this only through
  native messaging, so the extension gained `nativeMessaging` and a small PowerShell helper (`helper/shortlist-host.ps1`) forwards one message over a
  Windows named pipe to the app, starting the app if needed. Chosen over a `shortlist://` link, which any web page could trigger; the host file names
  exactly one extension ID. Everything it adds (registry entries, files) is per Windows user and removed by the switch and the uninstaller.
- **Small window:** a copied job opens a compact always-on-top second window, so the main window stays usable.
- **Background icon:** closing the window can keep the app running so a click in the browser has something to reach. Off = closing quits.
- Revisit when: a second Windows user needs checking (pipe access), a store listing changes the extension ID, or macOS/Linux support is wanted.

## Update 2026-11-25: last resort for careers pages with no structured data
Some small careers pages publish no `JobPosting` data, so the button needed a selection every time. This loosens "never guess which
part is the job", agreed by the user. Used only when there is no structured data at all, no selection, and the site is not Indeed,
LinkedIn or Glassdoor. All must hold: exactly one `<article>` holds the page's `h1` (or is labelled by it), it has a job-ad section
heading, and it has wording about applying. The live page is read (not a copy), leaving out forms, controls, dialogs and hidden text;
text inside an application form is therefore lost, even when it states a condition of the job. The popup says the text came from the
page's main block. No app or clip-format change: a copied or sent job only opens the question, and a run starts when the person says yes.
Checked on one real careers page (read) and four non-job pages of the same site (refused). Revisit if a wrong page is ever copied.
