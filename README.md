# Shortlist

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/launch-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/launch-light.svg">
    <img src="docs/launch-dark.svg" alt="Shortlist: a calm place for the whole job hunt." width="100%">
  </picture>
</p>

A calm desktop app for the open-source [ai-job-search](https://github.com/ai-job-search-dev/ai-job-search) workflow. It is a front-end only: your profile, tracker and application folders stay in your own copy of ai-job-search, and every button runs that repo's own commands.

**Status:** early. It connects to your folder and runs on your own signed-in Claude Code or, if you prefer, your own API key (Anthropic, OpenAI, Gemini, OpenRouter or a custom OpenAI-compatible address). It adds jobs and checks your fit, finds and ranks new jobs, shows your tracker as a board, and records status updates. It also checks this computer for the tools the commands use (Settings › This computer) without installing anything. A first-run wizard connects the AI, checks the computer, picks or sets up your folder and starts building your profile. The Profile screen shows each profile file read-only, with "Update with AI" for the parts the setup command can update. Reports shows how far applications got, replies by channel and skill gaps, and exports a PDF in the app's own design.

## Platforms
- **Windows:** tested. The installer is on the [Releases page](https://github.com/HamzaBTW/shortlist-desktop/releases).
- **Linux:** untested; contributors welcome. Releases carry a `.deb` (x64) for Ubuntu, Debian and Mint. Before a release it is only checked to install and start on the build machine, so a release can come without it when that check fails.
  - Install or update: `sudo apt install ./<the downloaded file>.deb`. Remove: `sudo apt remove shortlist`.
  - There is no AppImage: on many systems (Ubuntu 24.04 and newer) it would start with the sandbox switched off.
  - Other Linux systems: build from source with `npm run dist:linux`.
- **macOS:** untested; contributors welcome. Build from source with `npm run dist:mac`.

## Install (Windows)
1. Install what Shortlist needs first. It checks for these and never installs them for you:
   - **Claude Code** 2.1.310 or newer, installed. Sign in to it (Shortlist then runs on your own Claude plan), or skip Claude Code entirely and add an API key in Shortlist (runs are billed to that key). See [Trust and privacy](#trust-and-privacy).
   - **A copy of [ai-job-search](https://github.com/ai-job-search-dev/ai-job-search)**, or let the first-run wizard set up a new one. The wizard then helps you fill in your profile.
   - **Python 3.10 or newer**, **Bun**, and the **PDF toolkit** (`lualatex`, `xelatex`, the `pypdf` package and Poppler) that ai-job-search itself uses.
2. Download `Shortlist-Setup-<version>.exe` from the [Releases page](https://github.com/HamzaBTW/shortlist-desktop/releases) and run it. It installs for your user only, so it needs no administrator rights. You can pick the folder.
3. Windows may show **"Windows protected your PC"** because this build is not code-signed yet. That warning means "unknown publisher", not "malware found". To continue, choose **More info**, then **Run anyway**. To check the file first, compare its hash with the one in `SHA256SUMS.txt` on the same release: `Get-FileHash .\Shortlist-Setup-<version>.exe -Algorithm SHA256` in PowerShell.
4. Open Shortlist. The first-run wizard connects the AI, checks this computer and picks (or sets up) your job-search folder. You can change all of it later in Settings.

To remove it, use Windows **Settings > Apps > Shortlist > Uninstall**. Your job-search folder is never touched.

To build the installer yourself: `npm run dist:win` writes `dist/Shortlist-Setup-<version>.exe`.

## Develop
Needs Node 24 or newer.

```
npm install
npm run dev        # run with live reload
npm test           # unit tests
npm run build      # type-check and build
npm run dist:win   # Windows installer (also dist:mac, dist:linux)
```

## How it is put together
- `src/main`: the Electron main process. Opens the window, serves the screens from a private `app://` address, answers the screens' requests.
- `src/preload`: the bridge. The screens get only the functions listed in `src/shared/ipc.ts`.
- `src/renderer`: the screens (React + TypeScript). All text is in `src/renderer/src/locales/`.
- `design/`: copies from the Shortlist design system. `npm run tokens` turns `design/tokens.json` into CSS variables.

## Trust and privacy
Shortlist is a front-end. It has no account, no telemetry, no analytics and no network port of its own. The window is sandboxed (context isolation, a strict content security policy, no pop-ups, no navigation away from the app, no embedded web views) and cannot reach the internet itself.

### How the AI signs in
You choose one engine in **Settings › AI engine**. Shortlist never switches engines by itself.
- **Your Claude Code** (default): Shortlist starts the Claude Code installed on your computer in the background, inside your job-search folder. It uses Claude Code's own sign-in and your own Claude plan. Shortlist never reads, stores or handles that login: it only asks Claude Code "signed in, yes or no?", and **Sign in** opens Claude Code's own sign-in in a terminal window.
- **Codex CLI** and **Antigravity CLI** (optional, each needs its own program): Shortlist starts the `codex` or `agy` program installed on your computer in the background, inside your job-search folder, with your own ChatGPT plan or Google account. Shortlist never reads, stores or handles those logins; it asks Codex "signed in, yes or no?" (`codex login status`) and asks `agy` for its model list (`agy models`, which needs the account) to see whether it is signed in. **Sign in** opens the program's own login in a terminal window (`codex login`; Antigravity CLI has no login command, so its normal start-up asks you to sign in). Antigravity CLI replaces the earlier Gemini CLI engine, which Google has marked outdated; the Gemini option under **API key** is unchanged.
  - **What it does:** the folder's `CLAUDE.md` and the command's text (read from your folder when the run starts, never copied into the app) go to the program on its standard input, never on its command line, and the program's own events are shown as progress, text and the final result. A reply continues the same session. The program is found by its full path in a fixed list of folders (PATH, npm's global folder, `~/.local/bin`, Homebrew, OpenAI's Windows folder) and never inside your job-search folder. Its environment is stripped of anything that looks like a credential, and it is ended with its whole process tree when you cancel.
  - **Safety is each program's own, and nothing is bypassed.** Shortlist never passes `--yolo`, `--dangerously-bypass-approvals-and-sandbox` or any other "skip all checks" flag. Codex runs with `--sandbox workspace-write` (it can write only inside your folder), `approval_policy=never`, `--ignore-user-config` (your own `config.toml` doesn't apply) and network access off unless you turn off "Ask before it looks things up online". Antigravity CLI runs through its Agent Client Protocol mode (`agy acp --stdio`, plus `--sandbox` off Windows, where that sandbox breaks every shell command; never `--dangerously-skip-permissions`), which asks before shell commands and web lookups, so Shortlist's own Allow once / Deny cards, the folder's `.claude/settings.json` allow list and the refusal list (GitHub uploads, deleting folders, administrator) apply to those. **Limit:** agy does not ask before it changes a file, and a write outside your folder isn't blocked by `--sandbox` either (checked live on agy 1.5.23). When agy does ask first, Shortlist answers it with its own rules. When it starts a change without asking, Shortlist stops the run for one outside your folder, in `.claude/` or `tools/`, or while "Ask before every file change" is on, but that write may already have happened. Reading files isn't checked. **For Codex, Shortlist's own Allow once / Deny cards, protected-file prompts, refusal list and the Indeed connector's rules don't apply**: they can't be reached from outside that program. Antigravity is covered above.
  - **Not available here:** claude.ai connectors (no Indeed search), and the form for multiple-choice questions (the AI asks in plain text and you reply). Codex's Windows sandbox is switched on with `windows.sandbox=unelevated` (without it `--ignore-user-config` makes Windows refuse every command); note its sandbox also lets it write to your temp folders.
  - **Checked against:** codex-cli 0.173.0 (real runs, including resume) and agy 1.5.23 (real runs through ACP: commands, cards, resume, and the file-write behaviour above).
- **API key** (built in, needs no other program): Shortlist runs the folder's own command itself and talks to the provider you pick with your own key: Anthropic, OpenAI, Google Gemini, OpenRouter, or any OpenAI-compatible address (a server on the internet over https, or one on your own computer such as Ollama or LM Studio over http://localhost, where a key is optional). Runs are billed to that provider account. Nothing else signs in.
  - **What it does:** it sends the folder's `CLAUDE.md` and the command's text (read from your folder when the run starts, never copied into the app) to the model, and runs the tools the model asks for: Read, Write, Edit, Glob, Grep, a shell (PowerShell on Windows), WebFetch and questions to you. Every tool is judged by Shortlist's own rules first. Files outside your folder (links are followed to where they really lead), `git push`, folder deletes and administrator commands are always refused. Changes inside `.claude/` and `tools/` (the framework's own commands and code) always show an Allow once / Deny card, even with "accept edits" and auto-approve on. A shell command goes ahead without a card only if your folder's `.claude/settings.json` allows it and it chains nothing else. It stops after 40 steps in one turn.
  - **Not available here:** claude.ai connectors (so no Indeed search), and helper agents: a command that hands work to sub-agents is done by the same model in one go.
  - **Web:** WebFetch reads public pages only (no private or local addresses, checked on the address actually connected to; every redirect is checked). Anthropic's own web search is used only with Anthropic and only when web reads don't ask; with the other providers the model reads pages one at a time through WebFetch. This engine does not check robots.txt by itself; the framework's own scripts do.
  - When you save a key, Shortlist checks it once with the provider's free model list (no model runs, no cost). **Load model list** fetches the same list.
  - Keys are stored encrypted with your system's own protection (Windows DPAPI, macOS Keychain, the Linux keyring) in `api-keys.json` in the app-data folder, one entry per provider. On Linux without a keyring, Shortlist refuses to save a key. A key saved by an earlier version (`api-key.json`) is moved in as the Anthropic entry, with its spending.
  - A key is decrypted only when a run starts, only in the main process, and is never shown again; the screen shows only its last 4 characters. Commands the AI runs cannot read it: their environment is stripped of anything that looks like a credential. **Remove key** deletes it.
  - Requests go through a locked connection that can reach only that provider's host (for a custom address, only the address you typed), with no cookies, no cache and no redirects. A custom address must be https:// (public) or http://localhost / 127.0.0.1 / [::1]; addresses with a user name or password, or on a private network, are refused.
  - The conversation so far is kept in the app's own database (`shortlist.db`, the 50 newest per folder) so a reply can continue it, even after a restart.
  - The key card shows what the provider reports a run cost where it reports one (OpenRouter does); other providers show no total.
  - **Extra tools (MCP servers, optional):** with this engine, Settings › AI engine can add tool servers, such as a web search (Brave Search, Tavily, DuckDuckGo) or your own. **Nothing is bundled, installed or started unless you add and switch one on**, at most 12. They are kept in `mcp-servers.json` in the app-data folder. A server is either a program started on your computer with your permissions (without a shell; add only programs you trust) or an https address (http only for this computer; no user name or password, no private-network addresses, no redirects, and only that one address is reachable). A key you give a server is stored encrypted like an API key (refused where the system can't encrypt), is passed only to that server (as the environment variable you name, or as a Bearer token) and is never shown again. The program's environment is stripped of anything that looks like a credential, so your provider keys never reach it. Servers start when a run starts and are closed when it ends, and when Shortlist quits. A tool's name is `mcp__<server>__<tool>`. A search server follows your "ask before it looks things up online" setting; every other tool asks (Allow once / Deny) and shows the server, the tool and what the AI is sending it. A tool named like an Indeed connector still can't read your Indeed résumé. What a server does with a request, including a search phrase sent to its provider, is that server's own business.

### Everything that goes over the network
- **The AI engine.** Claude Code talks to Anthropic and sends what a task needs, such as a job posting and the parts of your profile it is matching. The job-search commands also read job pages and search the web (your folder's rules on robots.txt and site terms apply). This is the same as running the commands in Claude Code yourself.
- **The update check.** At most once a day, Shortlist asks GitHub's public release list for this app (`api.github.com/repos/HamzaBTW/shortlist-desktop/releases`), with a generic client name and nothing about you, and shows a notice if there is a newer version. It never downloads or installs anything. Turn it off in Settings.
- **Codex CLI and Antigravity CLI.** Only when you choose one: the program you installed talks to OpenAI or Google and sends what a task needs; Shortlist makes no request of its own for them.
- **The API-key engine.** Only when you choose it: each model request goes to that provider (`api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`, `openrouter.ai`, or the custom address you typed) and sends what a task needs. Saving a key (or loading the model list) is one free request to that provider's model list. The WebFetch tool reads the public web pages a command asks for.
- **Extra tool servers** (only ones you added and switched on): requests go to the address you typed, or the server program you added makes its own, such as a search provider. Shortlist sends what the AI asks the tool, such as a search phrase.
- **Setting up a new folder** (wizard, only if you choose it): your installed Git copies the framework from GitHub (`HamzaBTW/ai-job-search` for the UAE, `ai-job-search-dev/ai-job-search` elsewhere) at a commit tested with this release. No submodules, no hooks, and the copy's push address is set to `DISABLED`.
- **Links you click** (a job posting, "Show me how") open in your own browser.
- **The browser button** (optional, below) makes no network request of its own. Even with "Send jobs straight to Shortlist" on, the job travels only between your browser and Shortlist on this computer.

The update check and the key check each use their own locked-down connection that can reach only that one address. Nothing else goes over the network. Reports, the PDF export and "Update status" work offline.

### The browser button (optional)
The button is a separate, tiny browser extension that you load yourself (see [Browser button](#browser-button-experimental)). It is not part of the app's window and does nothing unless you click it.
- **Permissions, and nothing else:** `activeTab` (the page you are looking at, only after you click), `scripting` (to read that page), `clipboardWrite` (to copy the result) and `nativeMessaging` (to hand the job to Shortlist on this computer, only if you turned on "Send jobs straight to Shortlist"; see below). It works on whatever tab you click it on, and only then; it has no access to any site on its own, no background code, no storage and no network access. A test in this repository fails if the manifest asks for more.
- **What it copies:** the job title, company, city and description of the job page you clicked on (Indeed or another job page), as plain text, to your clipboard. It always copies, even when it also sends the job to Shortlist. If it cannot find the job text it says so and copies nothing; it never copies the whole page.
- **What the app does with it:** while **Add a job** is open, the app looks at your clipboard in its main process. It shows a card only when the clipboard starts with Shortlist's own marker line; anything else you copied (a password, anything) is ignored, never shown to the window, never stored or logged. **By default the app then starts checking that job by itself** when you come back to it: only for a job copied while Shortlist was in the background, only once, only when no other job is running, and only a fit check (nothing is drafted until you say so). Turn this off in **Settings › Browser button**, and the job is offered in Add a job until you press **Use this job**. Because any web page can put the same marker on a clipboard, a page could in theory make Shortlist run one fit check on text it chose; that costs one scoring run on your plan or key, and the framework's posting check and permission rules still apply to it.
- **The text is untrusted.** Any web page can put the same marker on a clipboard, so it is treated exactly like text you pasted: it goes to `/apply` and through the framework's posting check. The page address stays in the app, to open the posting later (https only, with tracking parameters and any login part removed; addresses of local or private computers are dropped); it is not sent to the AI.
- **Indeed's terms** restrict automated access to its pages. The button reads only the page in front of you, only when you click (on Indeed and on other sites alike), and sends nothing over the internet, but whether that suits you is your decision.

### Sending jobs straight to Shortlist (optional switch, Windows only)
Off by default. Without it, the button only copies the job and Shortlist has to be open and in front of you to notice it. With **Settings › Browser button › Send jobs straight to Shortlist** on, a click also sends the job to Shortlist and starts Shortlist if it isn't running. Browsers only allow this through a small helper program on your computer, so turning the switch on adds these things, all for your Windows user only (no administrator rights):
- **Two registry entries**, one for Chrome and one for Brave (`HKCU\Software\Google\Chrome\NativeMessagingHosts\io.github.hamzabtw.shortlist` and the Brave equivalent). They point the browser to a small host file. Turning the switch off removes them, and so does the uninstaller.
- **Two files** in `browser-link\` in Shortlist's data folder: the host file (it names exactly one extension, the Shortlist button, by its fixed ID, so no other extension can use the helper) and a launcher `.bat`.
- **The helper itself**, `helper/shortlist-host.ps1` (installed with the app, short enough to read in a minute). The browser runs it with PowerShell for each click. It reads the one message the browser gives it, keeps only the job text, passes it to Shortlist, and, if Shortlist isn't running, starts Shortlist (only the Shortlist program the launcher names) and waits up to 15 seconds. It has no network code, reads no files and writes none; a test checks that.
- **How the job reaches the app:** over a Windows *named pipe*, which is not a network port and cannot be reached from other computers. The pipe uses Windows' default access rule for pipes, which gives other users of the computer read access only, so they cannot send it anything (not yet checked with a second Windows user). The app accepts one line of text per connection, refuses anything large or slow, and only if it is a Shortlist job block; it answers "ok" or "no" and nothing else. The job is then treated exactly like pasted text (see "The text is untrusted" above).
- **A dev copy** of Shortlist uses its own pipe, so it never takes over an installed one. The browser only has one entry, though: if you run both, the one you turned the switch on in last is the one the browser uses.

The switch is not available on macOS and Linux yet. If something goes wrong with the helper the popup says so, and the job is still on your clipboard.

### Where Shortlist keeps its own data
In your app-data folder (`%APPDATA%\Shortlist` on Windows, `~/Library/Application Support/Shortlist` on macOS, `~/.config/Shortlist` on Linux):
- `settings.json` (your preferences) and `workspace.json` (which folder you chose)
- `shortlist.db`: the jobs you started from the app, their results and replies, and the "Add to board" / "Hide" choices on ranked jobs
- `api-keys.json` (only if you added a key; encrypted), `mcp-servers.json` (only if you added a tool server; its key is encrypted), `update-check.json` (when it last checked), `run-settings.json` (the settings every run gets: hooks off)
- `browser-link\` (only while "Send jobs straight to Shortlist" is on: the browser host file and launcher)

Uninstalling leaves this folder (and removes the browser registry entries, if the switch was on); delete the folder to remove everything.

### What Shortlist writes
- **Your job-search folder:** never written by Shortlist itself. The framework's own commands do that, as in Claude Code. The one exception is "Set up a new folder", which copies the framework into an empty folder you picked.
- **Update status** records the change with the framework's own `tools/outcome_state.py` (plain Python, no AI, no network). If that tool can't do it, the app runs the `/outcome` command instead.
- **Start fresh** (Search & rank) clears the ranked results from Shortlist's own list. Jobs that were found but never ranked are also closed with the framework's own `tools/scrape_state.py drop` (plain Python, no AI, no network; it closes only entries that are still new), so the next search doesn't rank them again. If that tool or Python is missing, they are only cleared from the screen.
- **Export my report** builds the page on this computer, with no AI, and writes it only where you save it (PDF or web page). The PDF is printed in a hidden window with scripts off and no network.
- PDFs open only from your folder's `cv/` and `cover_letters/`, and only allowlisted profile files open from the Profile screen.

### What runs without asking
Commands run inside your folder with your folder's own permission rules first. Hooks from the folder never run from Shortlist. By default these go ahead without a card:
- File changes inside your folder (your folder's own protected files still ask). A Settings switch makes every change ask.
- The Indeed connector's `search_jobs` and `get_job_details`, when you have the connector.

These ask (Allow once / Deny): reading web pages and searching the web (Settings › "Ask before it looks things up online" is on by default; turn it off to let them go ahead without a card), anything else a command wants to do, and Indeed company details, and those only while drafting an application (`/apply`).

**Auto-approve commands** (Settings, off by default) lets everything else go ahead without a card too. Turn it on only if you trust the commands in your folder.

Shortlist refuses Write, Edit, MultiEdit and NotebookEdit requests that point outside your folder. Shell requests are checked against patterns for `git push`, recursive folder deletion and administrator commands. With auto-approve off, shell requests that pass those checks show a review card. Shortlist always refuses the Indeed connector's résumé lookup and never uses Claude Code's "bypass permissions" mode.

## Job sources
Settings has a number per source (LinkedIn, freehire, Indeed, careers pages; 5 each by default; 0 skips a source) that limits how many postings each adds per search. Postings missing a company, location, description or apply link are listed so you can close them with one click. Indeed cannot load more results, so a source that falls short may stay short.

## Browser button (experimental)
Indeed does not let other programs open its pages, so Shortlist cannot read an Indeed link you paste, and some other job pages (behind a login, or built so a program can't read them) are no better. Jobs found with **Find new jobs** already arrive with their text. For a job you find yourself, the browser button copies it for you. It works on Indeed and on other job pages, such as a company's careers page or a job board:
1. In Shortlist, open **Settings › Browser button** and choose **Show the folder**.
2. In Brave, Chrome or Edge, open the extensions page, turn on **Developer mode** and choose **Load unpacked**. Pick the folder Shortlist showed you.
3. On a job page, click the Shortlist button in the toolbar. It says what it copied.
4. Switch back to Shortlist. It starts checking the job right away. (If you turned that off in Settings, or another job is running, choose **Add a job** and then **Use this job**.)

On Windows you can skip the switching: turn on **Send jobs straight to Shortlist** in the same Settings card, and the button sends the job to Shortlist itself and opens it if needed. What that adds to your computer is listed under [Sending jobs straight to Shortlist](#sending-jobs-straight-to-shortlist-optional-switch-windows-only).

**How it reads a page.** On Indeed it uses Indeed's page layout, which changes, so it is experimental. On every other site it does not guess at layouts: it uses the job details the page publishes for search engines (a `JobPosting` block that most careers pages and many job boards include), or the text you selected with your mouse. A page that lists several jobs is refused until you open one job or select its description. If a page has neither, there is one last resort: when the page has exactly one article block that holds the job's heading, has a job section such as "Requirements" or "What you'll do", and says how to apply, the button copies the visible text of that block, without forms, buttons or hidden text. Anything written inside the application form is left out, and the popup asks you to check the text. Otherwise the button says it can't find the job and copies nothing. LinkedIn has its own small reader (the open job's description block and the job and company from the tab title, checked against a page report on 2026-11-23); like Indeed's, it can break when LinkedIn changes its pages, and selecting the description always works. Glassdoor has one too (the open job's title heading, the header's first line for the company, the location, and the description block, which Glassdoor labels only by a class name, so it is the most likely to break; checked against a live job panel on 2026-11-23). LinkedIn's and Glassdoor's terms are stricter than most, so use the button there only on a page you opened yourself, only for a job you are applying to, and read their terms first.

Limits: The popup says what it found and where from, and it refuses a short preview instead of copying it. If it says it can't find the whole job text, select the job description with your mouse and click the button again. If a page still isn't read correctly, **Copy a page report** in the popup copies the page's structure (element names and text lengths, not the posting) for a bug report. Browsers show a notice for extensions loaded this way, and if you uninstall Shortlist you should remove the button from your browser too. A store listing may come later. The extension's source is in `extension/shortlist-clipper/`.

## Contributing and security
See [CONTRIBUTING.md](CONTRIBUTING.md). Please report security problems privately as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Licence
MIT. Bundled fonts: SIL Open Font License 1.1.
