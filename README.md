# Media to Obsidian (YouTube + Apple Podcasts)

Import any YouTube video **or Apple Podcasts episode** as a clean, structured Obsidian note — complete with metadata, AI-generated summary, optional resource extraction / focus topic / extended summary, and a cleaned transcript organized into chapters.

```
YouTube URL    ─┐
                ├─→  [native Python backend on macOS]  →  Claude / OpenRouter / Antigravity / Claude subscription  →  Obsidian Note
Apple Podcast ─┘            │
                            └─→  podcast:transcript  →  free
                                 (RSS Podcasting 2.0)
                            └─→  whisper.cpp local server  →  M-series GPU
                                 (when no RSS transcript)
```

The plugin auto-detects whether the URL is a YouTube video or an Apple Podcasts episode. For podcasts, it first checks the RSS feed for a free transcript (Podcasting 2.0 `<podcast:transcript>` tag); if none is available, it downloads the audio and sends it to a **local whisper.cpp HTTP server** on your Mac — no audio leaves your machine.

The backend runs as a native macOS launchd agent (no Docker, no OrbStack) and auto-starts on login. Python is managed by [`uv`](https://docs.astral.sh/uv/) so there's no global pip/pyenv mess.

---

## What You Get

For each video or episode, a new `.md` note is created in your vault.

**YouTube note:**

```markdown
---
title: "How to Build AI Workflows"
channel: "Some Channel"
channel_url: "https://youtube.com/@..."
url: "https://youtube.com/watch?v=xxx"
published: "2024-03-15"
duration: "24:31"
topics:
  - ai-workflows
  - automation
tags:
  - youtube
  - transcript
---

![thumbnail](https://i.ytimg.com/...)

# How to Build AI Workflows

> **Channel:** [Some Channel](...)
> **Published:** 2024-03-15
> **Duration:** 24:31
> **Link:** [Watch on YouTube](...)

---

## Executive Summary     ← "Summary" for transcript-only imports
A short 3–5 sentence overview of the key takeaways…

---

## Extended Summary       ← (optional, when enabled)
### Topic One
Detailed abridgement in the speaker’s wording, with exact quotes…

---

## Transcript
### Introduction
Cleaned transcript text without filler words, broken into chapters…

---

## Mentioned Resources    ← (optional, always below the main text)
| Resource | Type | Source mention |
| --- | --- | --- |
| [[Obsidian]] | software | I use Obsidian for notes. |
```

**Extended summaries** target half of the original word count (40–60%), preserving substantive examples, reasoning, caveats and verbatim passages in source order. Long audio/video transcripts are processed section by section; detailed sections are joined without further compression. A short executive summary covers all sections. The word-count range is approximate: completed summaries outside it are accepted without a length-based retry. Responses that report an actual output limit are still rejected as incomplete. More detail means more output tokens and potentially longer processing; batch estimates account for the larger output. Focus mode remains available for a narrower summary.

**Resources** are extracted only from the original source body, verified against a short source excerpt containing the exact name, deduplicated and displayed alphabetically at the end. The Markdown table works without additional plugins. Expand **Sort and filter resources** to use an embedded Obsidian **Bases** table with Resource, Type and Source mention columns; enable the core Bases plugin and use its sorting/filtering controls. Database rows appear after the linked resource stubs are created and indexed. The base filters to those stubs linking back to this note and keeps evidence specific to this import.

These changes apply to new imports; existing notes are not rewritten.

New notes also record the selected import options as flat Obsidian properties: `import_mode`, `import_selected_model`, `import_model` (the resolved model actually used), `import_extended_summary`, `import_focus_topic`, `import_focus_include_extended`, `import_include_transcript`, and `import_extract_resources`. Podcast notes additionally record `import_whisper_language` (`auto` when unspecified). Checkbox selections remain YAML booleans, including disabled options, so you can filter notes by settings in Obsidian. These settings are captured for single and queued/batch imports; fields reflect requested options, even when a source does not support a particular output (articles never include a transcript).

Each mentioned resource note also keeps a `Mentioned in` list linking back to every transcript that mentions it. These links accumulate across imports and appear in Obsidian's graph view.

**Podcast note** (same structure, source-aware fields):

```markdown
---
title: "Episode Title"
show: "Podcast Title"
show_url: "https://example.com/feed/"
url: "https://podcasts.apple.com/.../id1234567890?i=..."
published: "2026-01-15"
duration: "42:30"
topics:
  - topic-one
  - topic-two
tags:
  - podcast
  - transcript
---

# Episode Title

> **Show:** [Podcast Title](https://example.com/)
> **Published:** 2026-01-15
> **Duration:** 42:30
> **Link:** [Listen on Apple Podcasts](https://podcasts.apple.com/...)

---

## Summary
…

---

## Transcript *(via whisper.cpp local)*
…
```

**Web article note** (any other `http(s)` URL — summarized, never copied verbatim):

```markdown
---
title: "Why Spaced Repetition Beats Cramming"
source: "https://example.com/blog/spaced-repetition"
author:
  - "Jane Doe"
site: "Learning Lab"
published: "2025-03-14"
accessed: "2026-09-28"
content_type: "analysis"
word_count: 2140
reading_time: "9 min"
description: "One-sentence TL;DR — shows up in Dataview / search."
useful_for:
  - "designing a study plan"
topics:
  - spaced-repetition
  - memory
tags:
  - article
  - summary
---

# Why Spaced Repetition Beats Cramming

> **Author:** Jane Doe · **Site:** Learning Lab
> **Published:** 2025-03-14 · **Reading time:** 9 min
> **Source:** [https://example.com/blog/spaced-repetition](https://example.com/blog/spaced-repetition)

> [!abstract] TL;DR
> …

## Summary
## Key Points
## Useful For
## Focus / Mentioned Resources / Extended Summary   ← (optional)
```

---

## Features

- **One modal, three sources** — paste a YouTube URL, an Apple Podcasts URL or any web article URL; the plugin auto-detects which it is and adapts the UI.
- **Token-lean article summaries** — only the HTML document is downloaded (no images, scripts, stylesheets or linked pages). [trafilatura](https://trafilatura.readthedocs.io) strips navigation, ads, cookie banners, comments, images and links, so Claude only sees the main text (capped at ~60k chars). Articles are summarized in Claude's own words — there is no verbatim copy of the article in the note. Paywalled, login-walled or JavaScript-only pages are detected and reported instead of producing an empty summary.
- **Manual paste fallback for blocked sites** — when a site blocks automated access (e.g. Medium's HTTP 403), the modal asks you to paste the page text instead: open the page, ⌘A / ⌘C, then *Paste from clipboard*. Page clutter (menus, tag lists, author bio, comments, recommended articles) is stripped in two passes — a rule-based filter, then Claude recovers title / author / date and marks where the article body starts and ends. Such notes get `capture: "manual paste"` in the frontmatter.
- **Batch import** — paste a YouTube channel, a playlist or an Apple Podcasts show URL to import the latest X items (all, if there are ≤ 20), filtered by a minimum length (default 15 min). You see the list and the estimated cost first; after you confirm, the backend works through the queue on its own — even with Obsidian closed — and writes the notes straight into your vault.
- **Model selection** — Claude Haiku 5.5 (fastest), Sonnet 5.5 (balanced), Opus 5.5 (high quality), or Fable 5.1 (advanced reasoning), picked per import. Older saved Claude model IDs are upgraded automatically.
- **OpenRouter for bulk imports** — in **Settings → Media to Obsidian → AI models**, switch **AI provider** from the default Anthropic Claude to OpenRouter. The curated model dropdown starts with **DeepSeek V4.1 Flash**, followed by **Qwen3.5 Flash** and **Gemini 3.1 Flash Lite (preview)**. The selected model applies to all output modes, articles, individual imports and batches; it remains selected when changing output modes. Choosing a provider clears the remembered local-model override; you can still explicitly choose a local model in the import modal.

For OpenRouter, add `OPENROUTER_API_KEY=...` to `backend/.env` and restart the backend (`backend/scripts/stop.sh`, then `backend/scripts/start.sh`). Only the selected provider's key is required. Keys stay in the backend environment, outside plugin settings and queued jobs. Existing queued jobs retain their model snapshot. OpenRouter requests disable reasoning and prefer the cheapest compatible provider. Preview costs use catalog rates checked on October 12, 2026; DeepSeek's higher time-dependent rate is used conservatively. Completed imports use OpenRouter's reported cost when available. Prices can change; estimates exclude account fees. Use **Extended Summary** to omit the cleaned transcript and reduce output tokens.

Current model references: [Anthropic models](https://platform.claude.com/docs/en/models/overview), [DeepSeek V4.1 Flash](https://openrouter.ai/deepseek/deepseek-v4.1-flash), and [OpenRouter catalog](https://openrouter.ai/api/v1/models).
- **Extended summary** — a topic-by-topic editorial rewrite that reads like a standalone piece.
- **Focus topic** — deep-dive summary on a specific user-supplied topic.
- **Resource extraction** — pulls every product / tool / website / service mentioned and creates `[[wiki-link]]` stubs in your vault.
- **RSS-first podcast transcripts** — uses the free `<podcast:transcript>` tag when shows publish one (many shows already do).
- **Local whisper.cpp fallback** — when no RSS transcript is available, transcribes audio offline on your Mac via Metal-accelerated whisper.cpp. Audio never leaves the machine.
- **Cookie support** — Safari (default) / Chrome / Firefox / Edge / Brave via automatic browser extraction, with a `cookies.txt` upload fallback. Handles age-restricted and region-locked YouTube videos.
- **Duplicate detection** — warns you if a note for the same video/episode already exists in your vault. New notes carry `youtube_id` / `apple_episode_id` + `episode_guid` in the frontmatter; batches skip everything already imported.
- **Auto-start** — backend (and optionally whisper-server) run as launchd agents from the moment you log in.

---

## Requirements

- macOS (Apple Silicon recommended for whisper performance; Intel works for YouTube only)
- [Homebrew](https://brew.sh)
- [Node.js](https://nodejs.org) (only needed for building the Obsidian plugin)
- An [Anthropic API key](https://console.anthropic.com) for Claude (not required when using the Antigravity subscription provider)
- **For podcasts:** whisper.cpp (installed by `backend/scripts/whisper-setup.sh`) — only required for shows without an RSS transcript

You do **not** need a pre-installed Python — `uv` installs the right version (3.12) into its own cache.

---

## One-shot install (macOS)

### 1. Install the CLI prerequisites

```bash
brew install uv deno
```

**Raycast users** — save this as a "Run Shell Command" snippet for one-click setup:

```bash
brew install uv deno && open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
```

- `uv` — Python version + package manager (replaces `pip`/`pyenv`/`venv`).
- `deno` — JavaScript runtime that `yt-dlp` uses to compute YouTube's "PO tokens". Without it, yt-dlp gets bot-checked on most videos.

### 2. Clone and configure

```bash
cd ~/Developer                                # or wherever you keep projects
git clone <this-repo> transcribe-youtube
cd transcribe-youtube

cp backend/.env.example backend/.env
# open backend/.env and paste ANTHROPIC_API_KEY and/or OPENROUTER_API_KEY
```

### 3. Install the backend as a launchd agent

```bash
cd backend
./scripts/install.sh
```

This script is idempotent and does:

1. Verifies `uv`, `deno`, and `brew` are available.
2. Runs `uv sync` — creates `backend/.venv/` with Python 3.12 and all pinned deps. Generates `uv.lock`.
3. Renders `com.johannes.yt-obsidian.plist.template` with your absolute paths and installs it to `~/Library/LaunchAgents/`.
4. `launchctl load`s the agent. Uvicorn starts on port 8000 immediately and on every subsequent login.
5. Prints the resolved Python path you'll need for Safari (see next step) and offers to open System Settings.

Verify:

```bash
curl http://localhost:8000/health
# → {"status":"ok"}
```

### 4. Grant Safari cookies access (recommended, one-time)

Safari stores its cookies at `~/Library/Cookies/Cookies.binarycookies`, which macOS protects under TCC. For `yt-dlp` to read them, the Python binary launchd runs needs **Full Disk Access**.

1. `./scripts/install.sh` printed the binary path — it looks like
   `~/.local/share/uv/python/cpython-3.12.x-macos-*/bin/python3.12` (the actual target of the `.venv` symlink).
2. **System Settings → Privacy & Security → Full Disk Access**
3. Click **+**, press **⌘⇧G**, paste the path, **Open**, then toggle it **on**.
4. Restart the backend so the new permission applies:
   ```bash
   ./scripts/stop.sh && ./scripts/start.sh
   ```
5. Verify:
   ```bash
   ./scripts/check.sh --browser safari
   ```

Don't want to grant FDA? Skip this step. The plugin will fall back to the `cookies.txt` you upload via the plugin settings. You can also switch to Firefox in the plugin settings — Firefox's cookie DB isn't TCC-protected.

### 5. Build and deploy the Obsidian plugin

```bash
cd ../obsidian-plugin
cp .env.example .env
# edit .env: OBSIDIAN_PLUGINS_PATH=<your vault>/.obsidian/plugins/youtube-to-obsidian
# (add _2, _3, … for more vaults)

npm install
npm run build
```

In Obsidian: **Settings → Community Plugins → Reload plugins**, then enable **Media to Obsidian**.

### 6. (Optional, for podcasts) Install whisper.cpp

For podcasts that publish a free `<podcast:transcript>` in their RSS feed (Huberman, Lex Fridman, This American Life, etc.), nothing more is needed. For everything else, you'll want a local whisper.cpp server so the plugin can transcribe audio offline.

```bash
cd backend
./scripts/whisper-setup.sh
```

The script is idempotent. It:

1. Detects an existing source build at `~/whisper.cpp` first; otherwise installs `whisper-cpp` + `ffmpeg` via Homebrew.
2. Downloads the recommended model `ggml-large-v3-turbo.bin` (~800 MB) into `~/models/`.
3. Writes `~/Library/LaunchAgents/com.whisper.server.plist` (lazy-start: `RunAtLoad=false`, `KeepAlive=false`) and registers it.
4. Smoke-tests by kickstarting the agent once and stopping it. After install, the LaunchAgent is registered but inert — it will be started on demand.

#### Lifecycle (lazy by default, idle auto-stop)

By default, `whisper-server` is **off** until needed. The flow is:

- The Obsidian plugin queries `GET /whisper/status` to show live state in the settings tab.
- When you import a podcast that needs whisper (no RSS transcript), the backend lazy-starts the server (up to 120 s for a cold model load) and transcribes.
- After **30 minutes of inactivity**, the backend's idle watcher stops the server. Memory goes back to zero.
- A "Keep whisper-server warm" toggle in plugin settings flips this to eager mode: the server starts when Obsidian opens and stops when Obsidian closes (the 30-min idle stop still applies as a safety net).
- The settings tab also has explicit Start / Stop buttons for manual control.

Verify:
```bash
curl http://127.0.0.1:2022/                     # whisper-server (only when running)
curl http://localhost:8000/whisper/status       # backend's view (always works)
curl -X POST http://localhost:8000/whisper/start  # manual start
curl -X POST http://localhost:8000/whisper/stop   # manual stop
```

Low-level manual control bypassing the backend:

```bash
launchctl kickstart gui/$(id -u)/com.whisper.server      # start
launchctl kill SIGTERM gui/$(id -u)/com.whisper.server   # stop
tail -f /tmp/whisper-server.log /tmp/whisper-server.err  # logs
```

**Performance note:** an M-series Mac with Metal acceleration transcribes a 60-minute podcast in roughly 3–5 minutes. The import queue sidebar shows processing progress.

---

## Using it

### Antigravity subscription model

Antigravity sends transcript text to Google for Gemini 4 Neon or Gemini 4 Hydrogen processing. YouTube captions, podcast RSS transcripts and Whisper audio transcription still use the existing source flow; audio is not sent to Antigravity for transcription. This provider uses the signed-in Google account's subscription quota. The backend reports zero incremental API-dollar cost; quota is still consumed and is not unlimited or free. API keys do not select or authenticate this provider.

1. Install the Antigravity CLI and sign in interactively as the macOS user that runs the backend LaunchAgent, following the [official CLI setup](https://antigravity.google/docs/install?tab=cli). Do not copy credentials into this project.
2. Check `agy --version` and `agy models` in that account. The supported selections are Gemini 4 Neon (medium, default) and Gemini 4 Hydrogen (medium).
3. Set `ANTIGRAVITY_CLI_PATH` in `backend/.env` to the absolute path of the executable. This is important because the LaunchAgent's PATH does not include `~/.local/bin`. Optionally set `ANTIGRAVITY_TIMEOUT_SECONDS` (default `600`) and `ANTIGRAVITY_VAULT_PATHS` (colon-separated absolute paths that must be denied; the repository and `/Volumes` are denied by default). See [`backend/.env.example`](backend/.env.example).
4. Restart the backend with `./backend/scripts/stop.sh && ./backend/scripts/start.sh`, then check `./backend/scripts/check.sh` and `curl -fsS http://127.0.0.1:8000/health`.
5. In **Settings → Media to Obsidian → AI provider**, choose **Antigravity subscription**, then select it for an import.

Homebrew executable symlinks such as `/opt/homebrew/bin/agy` are supported: the backend resolves the target before launching it and constructing the sandbox execution allowlist. Other local servers can coexist when their published host ports differ; the native backend uses `127.0.0.1:8000`. The legacy Docker Compose service also publishes port 8000, so stop it before running the native backend.

The provider runs only on macOS and refuses to start if `sandbox-exec` containment is unavailable. Each call uses a fresh disposable workspace, a 600-second default process deadline and an 8 MB output limit per stream. Long transcripts use conservative 12,000-character source segments; these are application limits, not published Antigravity model limits. CLI failures, quota exhaustion and expired sign-in require an explicit operator retry; there is no fallback to a paid API provider. CLI sessions and diagnostics can persist in the user's Antigravity CLI data directory, and remote transcript retention is not established. Imports never install, update or log in to the CLI.

### Claude subscription model

Runs Claude through the Claude Code CLI with your claude.ai login instead of the paid API. Usage counts against your plan's usage limits; transcript text is sent to Anthropic.

1. Install Claude Code and run `claude auth login` as the macOS user that runs the backend LaunchAgent.
2. Set `CLAUDE_CLI_PATH` in `backend/.env` to the absolute path of the executable (e.g. `/Users/<you>/.local/bin/claude`; symlinks are resolved per call). Optionally set `CLAUDE_CLI_TIMEOUT_SECONDS` (default `900`). Restart the backend.
3. In **Settings → Media to Obsidian → AI provider**, choose **Claude subscription** and pick Haiku, Sonnet, Opus or Fable.

The backend strips `ANTHROPIC_*` variables from the CLI's environment (so `ANTHROPIC_API_KEY` is never used), runs it without tools in a fresh temp directory and fails clearly when the CLI is logged out, the model is unavailable or a usage limit is hit — there is no fallback to the paid API. In the import queue a usage limit pauses that lane until the reported reset time (or along the normal backoff when none is reported) and keeps the item pending; the Queue view shows the pause and "Resume now" lifts it early. Long transcripts are sent in one call up to 300,000 characters; extended and focus summaries use 12,000-character segments. Details: [`docs/claude-cli-contract.md`](docs/claude-cli-contract.md).

### Trigger the import
- Click the audio-file icon in the left ribbon, **or**
- `Cmd+P` → **Import Media (YouTube, Podcast or Web Article) as Note**

### In the dialog
1. Paste a YouTube, Apple Podcasts or web article URL — a small badge shows the detected source (YouTube / Podcast / Article)
2. Pick Transcript (shown as **Summary** for articles) / Extended Summary / Focus Topic mode
3. (Podcast only) Whisper language: `auto` works in most cases; set `en`, `de`, etc. if auto-detect picks the wrong one on short clips
4. Pick a model from your configured AI provider
5. For videos and podcast episodes, click **Add to queue** (or press Enter). The modal closes and the **Import queue** sidebar opens immediately; you can add another URL while the current item runs. Articles use **Import** and open the resulting note automatically.

Queued notes are saved automatically; click a completed item in the sidebar to open its note. Long cleaned transcripts are split into chunks. Antigravity uses conservative 12,000-character source segments in every output mode because its subscription CLI does not publish a dependable context limit; a failed segment fails the import before any note or resource stub is written. Summary-only imports can still use one request for shorter transcripts. Videos over ~90 minutes can remain subject to YouTube rate limits or transcript availability. Podcasts of any length work, but whisper transcription scales linearly with duration (~3–5 min per hour on M-series).

### Add a transcript to an existing note

Paste the same YouTube video or Apple Podcasts episode URL and click **Add to queue**. If the duplicate warning finds a matching note without a transcript, click **Upgrade with transcript**. **Take me there** opens the existing note, and **Import anyway** queues a separate note.

An Auteur Connect upgrade link opens the same dialog with the URL, Transcript mode, and the target note filled in. Click **Upgrade with transcript** to add it to the queue. The upgrade saves the transcript at the note's existing path and preserves its summaries and resources. If the note changes after the dialog reads it, reopen the dialog and review the target before queuing a new upgrade. [Auteur Connect integration contract](docs/auteur-connect-contract.md)

### Batch import (channels, playlists, podcast shows)

1. Paste a channel (`youtube.com/@name`), playlist (`youtube.com/playlist?list=…`) or Apple Podcasts show URL (no `?i=`) — the badge shows **Channel / Playlist** or **Podcast show**
2. Set how many of the latest items to import (empty = all, up to 20) and the minimum length in minutes (default 15)
3. Pick the output mode, model and options as for a single import — they apply to every item
4. **Preview** lists the items, marks those already in your vault, and shows the estimated cost range
5. **Start import** queues the batch and opens the **Import queue** sidebar (`Cmd+P` → *Show import queue*)

How the queue behaves:
- Single videos, podcast episodes and confirmed batches share one persistent worker. Items run in submission order among lanes that are ready; a paced or blocked YouTube lane allows podcasts to proceed.
- The sidebar groups imports into **In progress**, **To do** and **Finished**. **Cancel** stops pending items; a running item finishes. **Retry failed** requeues failed items. **Remove** hides one finished import; **Clear finished imports** hides all completed, failed and cancelled imports. These controls keep your saved notes and preserve pacing history.
- One item at a time. YouTube items get a random 15–45 s pause and at most 60 per hour, to stay clear of YouTube's bot checks; podcasts only pause briefly (whisper is the bottleneck).
- Channels use the *Videos* tab only — Shorts and livestreams are skipped.
- If YouTube blocks the Mac ("confirm you're not a bot"), the YouTube lane pauses for 30 min, then 2 h, then 6 h; podcast items keep going. *Resume now* in the sidebar lifts the pause early.
- The queue lives in `backend/data/batch.db` and survives restarts; an item interrupted by a crash simply runs again.
- Right before writing, the backend checks the vault again, so an item you imported by hand in the meantime is skipped.
- Apple lists at most 200 episodes per show. Unconfirmed previews expire after 30 minutes.
- Queued video and podcast imports need the desktop app: the backend writes into the vault folder on disk.

### Plugin settings

| Setting | Default | Description |
|---|---|---|
| Backend API URL | `http://localhost:8000` | Where the Python server listens |
| Use a parent folder | on | On: all folders live inside the parent folder. Off: they are sibling folders in the vault root |
| Parent folder | `MEDIA_Transcripts` | Parent folder for everything the plugin creates (only when "Use a parent folder" is on) |
| YouTube / Podcasts / Articles / Mentioned resources folder | `YouTube` / `Podcasts` / `Articles` / `Mentioned_Resources` | Folder name per source, plus the shared resource-stub folder |
| Whisper language | `auto` | Default language hint for whisper.cpp; can be overridden per import |
| Cookie file | — | Netscape `cookies.txt` upload for when the browser path isn't available (YouTube only) |

With the defaults, all generated files live below the parent folder (folders are auto-created):

```
MEDIA_Transcripts/
├── YouTube/               ← YouTube video notes
├── Podcasts/              ← podcast episode notes
├── Articles/              ← web article summaries
└── Mentioned_Resources/   ← resource stubs, shared by all three sources
```

The settings tab also shows a live indicator for whether the local whisper-server is reachable.

---

## Daily operations

From `backend/`:

| Command | What it does |
|---|---|
| `./scripts/start.sh` | `launchctl load` the agent; waits for `/health` |
| `./scripts/stop.sh` | `launchctl unload` the agent |
| `./scripts/logs.sh` | tail `~/Library/Logs/yt-obsidian/{stdout,stderr}.log` |
| `./scripts/check.sh` | run the full diagnostic — agent state, Python binary, deno, cookie readability, yt-dlp end-to-end |
| `./scripts/check.sh --browser safari` | as above, forcing yt-dlp to use Safari cookies |
| `./scripts/update.sh` | `git pull` + `uv sync` from the lockfile + restart the backend |
| `./scripts/whisper-setup.sh` | one-time install of whisper.cpp + model + LaunchAgent (idempotent) |

Changed `backend/.env` (e.g. new API key)? Restart the backend:
```bash
./scripts/stop.sh && ./scripts/start.sh
```

Changed plugin TypeScript? Rebuild:
```bash
cd obsidian-plugin && npm run build
```
Then in Obsidian: **Settings → Community Plugins → Reload plugins**.

---

## Uninstall

```bash
cd backend
./scripts/stop.sh
rm "$HOME/Library/LaunchAgents/com.johannes.yt-obsidian.plist"
rm -rf .venv
rm -rf "$HOME/Library/Logs/yt-obsidian"

# Optional: remove whisper-server LaunchAgent and model
launchctl unload "$HOME/Library/LaunchAgents/com.whisper.server.plist" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/com.whisper.server.plist"
rm -rf "$HOME/models"   # ⚠ also removes any other whisper models you may have downloaded
```

---

## Why `uv`?

Python environments age badly — `pip install` into the system Python is how `/usr/bin/python3` ends up with conflicting versions of `httpx` from six projects. `uv` fixes this:

- **Per-project isolation.** `backend/.venv` is self-contained. Delete it, run `uv sync`, you're back where you were.
- **Python version pinned.** `.python-version` says `3.12`. `uv` downloads that exact version into its cache if you don't have it. No Homebrew Python / Xcode Python / pyenv confusion.
- **Lockfile is the source of truth.** `uv.lock` records the exact resolved tree. When you move to a new machine, `uv sync` reproduces it bit-for-bit — which is exactly what prevented this project from working after moving vaults (a floating `yt-dlp>=2025.2.19` upgraded silently and started requiring a JS runtime).
- **One tool, not three.** No separate pyenv + pipx + poetry stack.

If `uv` ever goes away, falling back is ten minutes of work: `python3.12 -m venv .venv && source .venv/bin/activate && pip install -r <(uv export)`.

---

## Troubleshooting

**`./scripts/check.sh` says Safari is `BLOCKED by TCC`.**
Full Disk Access isn't granted to the Python binary launchd is using. Re-read step 4 above. The path printed by `scripts/check.sh` is the one that needs the permission — granting FDA to Terminal or iTerm does **not** help here because launchd runs the agent directly.

**I granted FDA, still blocked.**
Probably granted to a symlink or the wrong binary. `scripts/check.sh` prints the resolved path (`resolved to: /Users/…/cpython-3.12.x-macos-*/bin/python3.12`). Remove everything under FDA labeled `python*` and re-add that exact path. Restart the backend.

**Existing `data.json` still says `cookieBrowser: ""`.**
The Safari default only applies to fresh plugin installs. Open **Settings → YouTube to Obsidian** and change the dropdown to Safari, or edit `data.json` directly.

**`yt-dlp` complains about "No supported JavaScript runtime".**
`deno` isn't in the agent's PATH. The plist sets `PATH=/opt/homebrew/bin:/usr/local/bin:…` which picks up brew on Apple Silicon and Intel. If brew is somewhere else, edit `com.johannes.yt-obsidian.plist.template`'s `EnvironmentVariables` block and reinstall.

**Video fails with 429 / "Sign in to confirm you're not a bot".**
1. Run `./scripts/check.sh` to confirm cookies are being read.
2. If cookies are fine but you still fail, your cookie file is probably only signed-out 3P cookies. Make sure Safari is currently signed into youtube.com; the browser extraction will then include the full 1P session.
3. Try a different video — some private / age-gated / members-only videos require proper sign-in even with cookies.

**Backend unreachable after update.**
```bash
./scripts/logs.sh -n 50
```
Common cause: `uv sync` broke because a pin is unavailable. Roll back `pyproject.toml`/`uv.lock` with `git checkout` and rerun `./scripts/update.sh`.

**Podcast import fails to start local whisper-server (including the old "within 20s" error).**
Startup now allows up to 120 seconds for model loading and reports `launchctl` errors immediately. An installed but unregistered LaunchAgent is bootstrapped automatically. Check `~/Library/LaunchAgents/com.whisper.server.plist`; if missing, run `./backend/scripts/whisper-setup.sh` from the repository root to install the server, model and service. If startup still fails, check `/tmp/whisper-server.err` for a missing model, Metal error or port collision. After fixing setup, click **Retry failed** in the queue sidebar.

**Whisper transcription fails: `whisper-server error 404: File Not Found (/v1/audio/transcriptions)`.**
You're on stale backend code. whisper.cpp's `whisper-server` exposes `/inference`, not the OpenAI-compatible `/v1/audio/transcriptions` path. `backend/whisper.py` now posts to `/inference` — `git pull` and `./scripts/stop.sh && ./scripts/start.sh` to pick it up.

**Whisper transcription fails: `whisper-server error 500: {"error":"FFmpeg conversion failed."}`.**
whisper-server with `--convert` writes a temp WAV to its current working directory and shells out to ffmpeg with a relative path. If the LaunchAgent has no `WorkingDirectory` (or one that isn't writable), ffmpeg can't find the file. Re-run `./scripts/whisper-setup.sh` — the current script sets `WorkingDirectory=/tmp` in the plist. To check an existing install: `/usr/libexec/PlistBuddy -c "Print :WorkingDirectory" ~/Library/LaunchAgents/com.whisper.server.plist`. Confirm with `tail /tmp/whisper-server.log` — you'll see `Error opening input file ./whisper-server-…wav` when the path is broken.

**Podcast import: "Could not match the Apple Podcasts URL to a specific RSS episode".**
The plugin matches by following the Apple share-URL redirect to extract the canonical episode title slug, then fuzzy-matches that against RSS item titles. If the RSS feed has unusually different titles (e.g. show numbers only) the match can fail. Open an issue with the URL — pasting a URL with the canonical slug in the path usually fixes it.

**Podcast import: "No RSS feed found".**
The show is likely Spotify-exclusive or paywalled — Apple's iTunes lookup API returns no `feedUrl` in that case.

**I still have the old Docker setup.**
`Dockerfile` and `docker-compose.yml` remain in the repo as a fallback. They are no longer the recommended path — the native agent is simpler and avoids the deno-in-container headache. To delete: `rm backend/Dockerfile docker-compose.yml`.

---

## Adding custom prompts

The backend uses a composable prompt system in `backend/prompts/`. Each feature module exports:

| Export | Type | Purpose |
|---|---|---|
| `ROLE_PREAMBLE` | `str` | Added to the "You are …" role line |
| `JSON_KEYS` | `list[dict]` | Keys to request in Claude's JSON response |
| `RULES` | `str` | Instructions for this feature's output |

To add a feature:

1. Create `backend/prompts/your_feature.py` with the three exports.
2. Register it in the `PROMPTS` dict in `backend/prompts/__init__.py`.
3. Add a `bool` flag to `TranscriptRequest` in `backend/models.py`.
4. Wire the flag in `main.py`'s `event_generator` (append to `features` list).
5. Extend `build_obsidian_note()` in `note.py` to render the new JSON key.

Example:

```python
# backend/prompts/action_items.py
ROLE_PREAMBLE = "task extraction specialist"

JSON_KEYS = [
    {"key": "action_items",
     "description": "A bulleted list of actionable takeaways from the video."},
]

RULES = """Rules for "action_items":
- Extract concrete, actionable items mentioned in the video.
- Each item is a single clear sentence.
- Order by importance, not by appearance.
- Limit to 10 items maximum."""
```

---

## Project layout

```
transcribe-youtube/
├── backend/
│   ├── main.py              # FastAPI routes + SSE pipeline (URL source branching)
│   ├── models.py            # Pydantic request/response models
│   ├── youtube.py           # yt-dlp + YouTube transcript fetching + cookie logic
│   ├── podcast.py           # Apple URL → iTunes lookup → RSS → episode + RSS transcript
│   ├── whisper.py           # Local whisper-server HTTP client (audio download + POST)
│   ├── note.py              # Obsidian markdown assembly (YouTube + podcast variants)
│   ├── claude.py            # Anthropic streaming client
│   ├── openrouter.py        # Curated OpenRouter models and streaming client
│   ├── cookies.py           # cookies.txt persistence
│   ├── prompts/             # composable prompt modules (source-aware)
│   ├── pyproject.toml       # deps (uv reads this)
│   ├── uv.lock              # committed lockfile
│   ├── .python-version      # pins Python 3.12
│   ├── .env.example
│   ├── com.johannes.yt-obsidian.plist.template
│   ├── scripts/
│   │   ├── install.sh
│   │   ├── start.sh
│   │   ├── stop.sh
│   │   ├── logs.sh
│   │   ├── update.sh
│   │   ├── check.sh
│   │   └── whisper-setup.sh # one-time whisper.cpp + LaunchAgent install
│   └── requirements.txt     # mirror of pyproject.toml deps
├── obsidian-plugin/
│   ├── src/
│   │   ├── main.ts          # plugin lifecycle + source-aware note creation
│   │   ├── settings.ts      # folder layout (parent + per-source names) + whisper language
│   │   ├── import-modal.ts  # one modal, auto-detects YouTube vs Apple Podcasts
│   │   ├── sse-handler.ts   # SSE event → callbacks
│   │   └── url-utils.ts     # detectSource(), extractVideoId(), Apple ID extractors
│   ├── manifest.json
│   ├── package.json
│   ├── esbuild.config.mjs
│   ├── tsconfig.json
│   └── .env.example
└── README.md
```
