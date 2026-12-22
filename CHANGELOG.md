# Changelog

All notable changes to Too Many Terminals are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [SemVer](https://semver.org/). Entries land under
`[Unreleased]` as user-facing commits are made (see docs/development.md) —
cutting a release retitles that section with the version and date. Internal
changes (`chore`, `docs`, `test`, `build`, non-user-visible refactors) aren't
listed here; see `git log` for the full history.

## [Unreleased]

## [0.39.0] - 2026-12-22

### Added

- **All of a session's shells in one Shell tab**, as many as you like: ⌘D splits right and ⌘⇧D down (Ctrl+Shift+D / Ctrl+Shift+Alt+D on Windows/Linux), from another tab too. Drag a shell by its header to any side of another, double-click its name to rename it, × ends it, asking first while a command is running in it (macOS and Linux). A shell that has exited stays readable until you close it.
- **Agents can search your past sessions**: `tmt search <text>` finds the conversations that mention it, in every project (not from a Qwen session). `tmt start --cwd <folder>` opens a session in a folder of the agent's choice, such as a worktree it made, and `tmt wait` now brings the session's answer with it.
- **A bar when Claude needs you and is off screen**: what it asks, and "Go to Claude". It never answers for you. Settings › Interface turns it off.

### Changed

- **One strip of tabs per session: Claude · Transcript · Shell · Changes · Files · Recap · Details, and as many of them on screen as fit.** Drag a tab to a side of any view to split it, to the content's outer edge for a full row or column, or onto a view's middle to replace it; for instance Claude top left, Shell under it and Transcript on the right. ⌥/Alt-click opens a tab beside, and a tab's right-click menu has Open right, Open below and Take off screen. A click opens a tab in place of the view you were last in, never of Claude. With several up each view has a header to drag it by, with an × that takes it off the screen without ending anything; Shell has only its shells' own headers, where × ends a shell and the eye takes Shell off the screen. Dragging along the strip reorders. Each session keeps its arrangement, across restarts too, and a new session starts with the one last used (Settings › Interface: always start with Claude alone).
- The session's status, name, ticket and menu are in the title bar. Sessions are switched in the sidebar and with ⌘K.
- **⌘1…⌘7 pick the session's tabs** (Ctrl+Shift+1…7 on Windows/Linux) instead of switching sessions.
- Files and diffs open inside the Files and Changes tabs, next to the tree and the list of changes. The tree and Find files cover the session's own folder, no longer every open project.
- **The transcript is more compact**: no row of buttons above it and no thread line with its margin on the left. It follows the session by itself, so Refresh is gone, and so is the Raw view; Copy all is in the bottom right corner on hover.
- The recap is only in its tab: the line at the end of the tab strip, with its dot and topic count, is gone.
- The Logbook opens from the usage meter as a full screen, with × to go back.

### Removed

- The strip of open sessions, the Split menu, a session beside another session and the 2×2 grid; the separate Inspector, Recap and Files panels; and the settings for the Transcript button and where new tabs open. "Take off screen" in the session menu does what closing a session's tab did.

### Fixed

- **An unsaved edit is never lost to the file changing on disk, or to switching session**: it stays until you save or discard it, the header says it is unsaved (it always said Saved), and × on the file asks first.
- A very long session's transcript shows its latest 4000 entries, not its first: new turns stopped appearing.
- Pasting into a shell whose command reads no input no longer holds up typing in every other session.
- Lighter with many sessions open: a live transcript, an open diff and the Files tab no longer redo their work when nothing changed or while hidden, and a session you leave gives back its graphics memory.
- New Session no longer offers **Own branch** for a project folder that isn't in a git repo (it was ticked whenever another session was live there, and starting failed with git's "not a git repository"); `tmt start --branch` there now answers "<folder> is not a git repository".
- The project page (going into a project whose sessions aren't on screen) takes clicks again: New Claude session, Shell, Open folder and the sessions to pick up did nothing while a terminal was open underneath.

## [0.37.1] - 2026-12-21

### Added

- A session whose turn ended while background shells or agents keep running shows as **watching** (amber, still) with what still runs, instead of finished; "Finished" and `tmt wait` come when the last of them ends. Settings › Sessions.
- A turn stopped by a rate or usage limit shows as **limited** with when the limit resets, instead of "needs you". Settings › Sessions.

## [0.37.0] - 2026-12-17

### Added

- **Agents can start a session on an OpenRouter model.** `tmt start --agent qwen
  --model <id>` hands a task to, say, DeepSeek, working with Qwen Code's tools.
  Only on models open to agents, and in "Ask me in the app" a card asks first,
  showing the task and the model's rates.
- **OpenRouter balance.** The usage panel and Settings › Providers show what's
  left on the account (bought minus spent), when the key may see it.
- **Which provider: balanced, cheapest or fastest.** Settings › Providers
  chooses how OpenRouter picks a provider for a model with none pinned, for
  agents' calls and sessions alike. Balanced is OpenRouter's own routing.

### Fixed

- Model calls under a session no longer vanish when the app restarts: today's
  come back from the log as the session's total.

## [0.36.0] - 2026-12-15

### Added

- **Providers: other models for agents and sessions.** Settings › Providers
  takes an OpenRouter key (kept in the system's credential store, never in a
  file) and models picked from OpenRouter's catalog. An agent calls one with
  `tmt ask` (a picture, a second opinion) and gets the answer, the files and
  the cost; `tmt models` lists what it may call. You choose whether the agent
  asks you in the chat, the app asks you on a card in the session, or neither,
  and a daily limit for all agents together (default $2). Files sent and
  written stay inside the session's folder; every call is logged and shown in
  the session's inspector. Models that can call tools run sessions too, listed
  under OpenRouter in New session.
- **Model calls in the sidebar.** Under the session that made them: what runs
  now (or waits for you) and what came of it, in two lines at most; the
  inspector lists every call.
- **The usage meter shows each provider apart.** One chip per provider in the
  title bar (Claude's 5-hour window, OpenRouter's spend today, whether a local
  server is idle or busy), and a panel with where each stands and which
  sessions use it, including how full each session's context is.
- **Export and import say what they're doing.** A line at the bottom of the
  window while the file is copied, then where it went, or why it failed
  (failed exports used to say nothing).

### Changed

- New session groups its models by what runs them ("OpenRouter · runs in Qwen
  Code", "Local · Qwen Code") instead of a Qwen tag on every model.
- Waits that showed nothing now show they're loading: your models and their
  providers in Settings › Providers, saving the key, the Recap model list, and
  Start in New session (which can no longer start a session twice).

## [0.35.0] - 2026-12-15

### Added

- **Agents can use the app.** An agent is told it runs inside Too Many Terminals
  and gets a `tmt` command: `tmt list` (your latest sessions and what each is
  asking, older ones with `--grep`),
  `tmt recap` (where they stand, without calling a model) and `tmt todo`
  (list, add, edit). Ask "what's waiting for me?" or "put that in my To-Dos".
  It can't complete a To-Do. A Qwen session sees only its own sessions.
  Settings › Sessions › Let agents use the app turns it off.

### Changed

- `tmt send` reaches only sessions the agent opened itself, an agent can have
  five of them at work at once, and a session opened by an agent can't open
  more.
- What an agent types into another session (`tmt start`, `tmt send`) is marked as
  an agent's, so it doesn't pass for your approval.

### Fixed

- Auto-sleep ended a session that was waiting in the background for one it had
  opened. It now stays awake until that one is done.
- A session waiting for you to trust its folder looked idle, and `tmt wait` hung
  on it. It now says "Trust this folder?" and needs you, with a notification.

## [0.34.1] - 2026-12-15

### Added

- **Recap explains.** Opening Recap now tells you what the agent is waiting
  for and what each choice does and doesn't do, how the thing works, why it's
  done this way, what was verified (with the link, file or command to see it
  yourself) and what wasn't. It's written when you open it or press Update, not
  after every turn. Settings › Recap › Detail switches back to the short one.
- **Ask in Recap.** Each part of an explained recap has Ask: it puts a side
  question (`/btw`) about it in the terminal, for you to edit and send.

### Changed

- **Recap opens in a panel right of the session**, not a popup, and stays until
  you press Recap again, so you can read it and answer in the terminal. A
  topic's turn numbers open the transcript at that turn.
- **Recap models: Claude Sonnet 5.5 (the new default) and Haiku 5.5**, beside
  your own. Haiku 4.5 is gone: it was slower and cost more than either. If your
  settings say Haiku (it was the default), you get Haiku 5.5: pick Sonnet in
  Settings › Recap.

### Fixed

- Recap described the start of a long answer and missed its outcome and the
  question at its end: it saw only the first 600 characters. It now reads the
  latest answer nearly whole, and the end of older ones.

## [0.34.0] - 2026-12-14

### Added

- **Recap: what a session did and where it stands.** A section in the tab
  strip, left of Split, shows the current session's "now" line; one click
  opens Now, Done, How it works, what it waits for from you, and the separate
  topics the session went through, with Reanalyze to re-read it all. It uses
  Claude Code's own free recap when there is one, and otherwise asks Claude
  Haiku or one of your own models. Settings › Recap turns it off and picks
  the model, its language, and when it's called — down to only when you open
  a session or its recap.
- **Fork a topic.** An open topic a session has moved on from gets Fork in
  the Recap popover: a copy of the whole session (`--fork-session`), or a
  fresh session from a short brief the recap model writes — several times
  cheaper, for a session near its context limit. It opens under
  its session with its first message ready to send. A topic with a fork
  already open then links to that session in place of the Fork button, so it
  isn't forked twice and the fork is one click away.

### Changed

- **New Session picks a model, not "Claude or Qwen".** One list: Claude, then
  every model in your Qwen Code settings (`~/.qwen/settings.json`
  `modelProviders`): a local server, OpenRouter, any OpenAI-compatible API.
  Pane tabs and notifications name the model instead of saying "Qwen".

### Fixed

- **Sessions an agent opened stay nested under it.** A parent and the
  sessions it opened now share one group in the sidebar (the most urgent of
  theirs), instead of splitting into "from …" rows whenever one of them was
  working and the others weren't.
- **A turn that ends on an API error no longer looks busy forever.** Claude
  Code and Qwen Code fire StopFailure instead of Stop when a request fails
  (a rate limit, a local server out of RAM); the app now listens, and the
  session turns to waiting on you with the error. `tmt wait` returns
  `needs_input` with it instead of hanging.

## [0.33.0] - 2026-12-13

### Added

- **Project rail.** A narrow column at the window's left edge holds All
  sessions, the Inbox, the projects you pin, and the ones that are running,
  waiting on you or were used in the last three days — each a two-letter
  square with a live dot. The rest are one click away under ⋯, and ⌘K finds
  them by name. Right-click a square to pin it, start a session there, open
  its folder or remove it. To-Do, History and Settings sit at the rail's foot.
- **One session menu.** The ▾ on the current tab, a right-click on any tab or
  sidebar row, and ⋯ in the session details all open the same menu, in the
  same order.
- **Qwen Code sessions.** New Session has an Agent choice: Claude or Qwen.
  A Qwen session gets the same live status, "what it's doing" caption,
  desktop notifications and auto-naming as a Claude one. You pick its server
  from the ones in your `~/.qwen/settings.json`, and a server that isn't
  answering can't be picked. Once both agents are in use, every session row
  and the command palette show which agent it is (a small C or Q), and
  "qwen" in the palette finds Qwen sessions.
- **Own branch.** A project session can run in a git worktree of its own on
  a `tmt/…` branch, so two agents in one project don't edit the same files.
  The option is on by default when another session is already live in that
  project. Closing the session removes the worktree; if it holds work, you're
  asked first.
- **Agents can start each other's sessions.** From inside a session,
  `"$TMT" start --agent qwen "<task>"` opens a Qwen (or Claude) session in the
  same project, in the background, and hands it the task; `"$TMT" wait` and
  `"$TMT" read` wait for it and read its answer, and `"$TMT" send` hands it a
  follow-up. The new session is listed
  under the one that started it, so you see who delegated what, and you answer
  its questions in the app as usual.
- **Sleep a session by hand.** The session menu has **Sleep**: it frees the
  agent's process now, as auto-sleep would after its wait, and the session
  resumes when you open it.

### Changed

- **Smaller, faster release build.** The app is built with link-time
  optimization and without debug symbols.
- **Less memory over a long day.** A session put to sleep keeps only its
  last screen rather than its whole scrollback (`--resume` shows the
  conversation again when you open it),
  and a session started in the background that you haven't opened yet holds
  at most 1 MB of output.
- **Sidebar.** It is now just the session list of whatever the rail has
  selected — the same header in every scope (name, count, + for a new session
  there, ⋯ for the project) — instead of switching into a tinted project mode
  with a "‹ All" button. The second search field is gone: ⌘K in the title bar
  is the one search, and it finds projects as well as sessions.
- **Title bar.** The centre holds the search; the session details toggle moved
  to the right corner, matching the sidebar toggle in the left one.
- **Tab strip.** Split and Transcript are labelled buttons; the ⋯ and the
  details icon left the strip.
- **Session details.** The name is edited in the panel's header, what the
  session is reads as one line, folder and id copy with a click, tokens fit on
  one line, and repeated writes fold into one row with a count. Its action
  list is replaced by the session menu.

### Fixed

- **A session you haven't written to isn't put to sleep.** Asleep, it came
  back as "No conversation found": there was nothing yet to resume.
- **Windows: a slept or exited session resumes when you come back to it.**
  In a tall window it could sit on "Resume this session with…" forever: its
  new terminal was started smaller than the screen it was drawn on, and
  Windows waited for a cursor position it couldn't accept. Closing or
  putting such a stuck session to sleep also froze the whole window.
- On macOS and Linux, opening the first session no longer freezes the
  window while the login shell's PATH is read: it is read at launch.
- **Windows: quitting the app ends every session.** It could hang closing
  one terminal, stay running without a window, and leave the agents of the
  other sessions running — so the next launch couldn't resume them. It now
  ends every session's processes first.
- **Opening a session whose agent has exited resumes it.** It used to show
  only the agent's last line ("resume with claude --resume …") until the app
  was restarted.

## [0.32.0] - 2026-11-17

### Added

- **See what a session changed outside your machine.** A session that posted
  to Jira, pushed a branch, opened an MR or made an MCP call that sends or
  updates gets a small pencil and a count on its sidebar row. The inspector's
  new Activity section lists each of those writes with its time, counts reads,
  shell calls and edits, and shows the session's tokens and cache-hit rate.
  Denied or failed calls don't count.
- **A waiting session says what it's asking.** Its row and its desktop
  notification read "Permission · running api jira POST …" instead of a bare
  "Needs your input".
- **One ticket, one session.** Typing a Jira key in New session that an open
  session already carries lists those sessions: Enter resumes the latest,
  ⌘↵ (Ctrl+↵) starts a new one anyway.
- **Prompt templates per Jira project.** Settings › Integrations › Jira takes a
  prompt per project key, e.g. `/inmn-ticket-analysis {key}`, pasted into
  every session started from that project's issues. `{key}`, `{summary}` and
  `{url}` are filled in.
- **Paths in a transcript's tool calls are links.** A Bash command shown in the
  transcript (`cd /Users/me/repo && cat notes.txt`) links the files and folders it
  names that exist, with the same hover card, click-to-pin and ⌘-click as the
  terminal. A leading `cd` sets where the rest of the line resolves.

### Changed

- **Home is a token dashboard.** KPI tiles (total tokens, cache hit, tokens per
  turn, sessions) with daily sparklines and a change vs the previous window, a
  stacked per-day Token flow chart (input / cache / output), tokens per project,
  the largest and the latest sessions, and a few derived insights — beside the
  activity calendar, the live rate limit, models, commands and rhythm. A 90-day
  range joins 7 / 30 / All.
  Sessions in Largest sessions and Recent activity open on click.
- **Rename is now Edit session.** Double-click a session (or ⋯ › Edit…) opens a dialog
  with its name, Jira issue, project and pin in one place — link a ticket to a session
  that started without one, or unlink it, without retyping the name.

### Fixed

- **Sessions are no longer named after an apology.** When the auto-namer
  answers "I can't help with this…" (a prompt that is only a link or a
  screenshot), the session takes the first words of your prompt instead. IDE
  context like `<ide_opened_file>` no longer leaks into names, and a ticket
  key in the prompt now leads the name. A prompt that itself starts with
  "I can't…" still names its session, and HTML you typed stays in the prompt.
- **Fewer false "writes outside the machine".** `get_issue`-style MCP reads,
  browser tabs, `grep DELETE`, `gcloud config set` and `az account set` no
  longer count; `git -C dir push` now does. A subagent's calls are left out of
  the badge, and the badge follows the inspector's Activity count.
- **New session and My issues offer only Claude sessions for a ticket**, never a
  shell tab named after it.
- **Jira finds a token kept in the macOS Keychain.** Besides the environment and
  `~/.claude/settings.json`, the token variable is now looked up in the login-Keychain
  item `claude-env` (a JSON object of name → secret), so My issues and hover cards
  work after moving tokens out of `settings.json`. Settings now says where the token
  was found ("found in Keychain (claude-env)").
- **Home's Rate limit panel no longer says "unavailable" while the title-bar meter
  shows your limits.** Both now read the same poll instead of Home fetching once.

## [0.31.1] - 2026-11-06

### Changed

- **Library is now History.** The panel lists every past session by day, so it is
  named for that, with a clock icon.

### Fixed

- **Resuming a session that is already open no longer duplicates it.** Resume in
  History or the reader opens the existing sidebar row instead of adding a second
  one on the same transcript, waking, unarchiving or restarting it as needed.
- **Enter in History search no longer resumes the wrong session.** While the
  transcript search runs, the list is hidden behind a loader, so nothing can be
  picked from a half-searched list. Enter in the search field moves to the list,
  and a second Enter resumes.

## [0.31.0] - 2026-11-02

### Fixed

- **Path links in the terminal work on every hover on Windows.** A slow existence
  check used to lose the link if the pointer moved while it ran, so a path
  underlined only every other time. Visible lines are now checked ahead of the
  hover and answered from the cache at once.
- **Git Bash paths link on Windows.** `/c/Users/...` from Claude Code's Bash tool
  is read as `C:\Users\...` instead of a folder under the session's drive.
- **Ctrl+V pastes a screenshot into Claude Code on Windows.** With no text on the
  clipboard, the terminal sends Claude Code's image-paste key instead of nothing.

## [0.30.0] - 2026-11-02

### Added

- **Paths are links.** A file or folder path in a terminal or a transcript code
  span that exists on disk is underlined. Hover it to see a card with a preview:
  the first lines of a text file, an image, or a folder's contents. A click pins
  the card so you can use its buttons. ⌘-click (Ctrl-click) opens the path:
  text files as a tab, images and folders with the OS. The card can also open a
  text file in its default app, reveal the path in Finder/Explorer or copy it. Paths with spaces link when they're
  quoted. The switch is in Settings › Integrations › Path links (on by default).
- **Charcoal Orange theme**, matching the new app icon.

### Changed

- **New app icon**: a charcoal tile of grey panes with one orange pane.
- New installs start on **Charcoal Orange**. Deleting the selected custom theme
  also falls back to it. The previous default is still there, renamed **Original**.
- Links (Jira chips, git marks) take the theme's own color instead of a fixed
  light blue.
- In a theme with an orange accent, the "needs you" status moves toward red, so
  it doesn't read as the pinned mark.
- The Split menu lists the transcript splits first and the shell splits below
  them.

## [0.29.0] - 2026-10-30

### Added

- **Git at a glance.** When a session's folder is a git repo, its sidebar row
  and the title bar show the branch, a dot when something is uncommitted, and
  how far it is ahead of or behind its upstream; the file explorer marks
  changed files and the folders they're in. Read-only, and one `git status`
  per folder however many sessions share it.
- **Changes panel.** The file explorer gets a Changes tab: what this session
  changed (uncommitted files, then its own commits), the working tree, or a
  branch graph that shows how branches fork and merge. Any file opens as a
  diff beside the session.

### Fixed

- **Status colors tell apart in every theme.** Done, working and needs-you
  keep to their own hues — green, amber, red-orange — whatever the theme's
  palette, so Gruvbox, Solarized and friends no longer paint all three in
  yellows. Theme cards preview them; the terminal keeps the theme's colors.

## [0.28.1] - 2026-10-29

### Fixed

- The usage meter in the title bar shows the time until each limit resets
  again, instead of only in its tooltip.

## [0.28.0] - 2026-10-29

### Added

- **Fifteen new themes, light ones included.** Catppuccin Mocha and Latte,
  Tokyo Night, Gruvbox Dark, Nord, Rosé Pine and Dawn, Dracula, Solarized Dark
  and Light, GitHub Dark and Light, One Dark, Kanagawa Wave and Everforest
  Dark, from each project's own palette. The picker groups them Dark and Light,
  and light themes now work end to end: row highlights, the terminal's
  black/white, Markdown and diagrams all follow.
- **Import a theme.** Paste a color scheme from Windows Terminal, Ghostty,
  kitty or Alacritty and it becomes a custom theme you can tweak.
- **My issues.** With Jira on, a My issues item in the navigation lists the
  open issues assigned to you, in progress first: one line each with a
  priority glyph, a session dot when a session already carries the key, and
  the status only when it's unusual. A click opens details on the right —
  description, latest comment, reporter — with Open session or New session;
  double-click or Enter does it straight away. One request when opened,
  reused for five minutes; Refresh asks again. An issue whose latest comment
  is someone else's gets a reply chip with their name, and the header counts
  them, so you see where it's your move.

### Changed

- Themes have a separate ansi blue instead of reusing the accent, so a
  scheme like Gruvbox keeps its orange accent and its own blue.
- **Settings are grouped.** The rail now reads General (Interface,
  Notifications, Sessions, Appearance), Claude Code (Global files) and
  Integrations, where each integration is its own page with its own switch and
  an on/off dot in the rail. Jira can now be turned off without clearing its
  URL; an existing Jira setup stays on after the upgrade.

## [0.27.0] - 2026-10-28

### Added

- **Jira issue keys are links.** Set a Jira URL in Settings › Integrations and
  keys like `PROJ-4821` link in session names, tabs, terminal output and
  transcripts, lifted into a chip so the name gets its words back. Hover shows the
  issue's title, status, assignee, reporter, priority and dates (read-only; the token stays in your
  environment or `~/.claude/settings.json` — the app stores only its variable name).
- **Start a session from a ticket.** New session takes a Jira key or link: the
  session is named after the ticket and Claude's prompt is pre-filled with it.
- **Claude Code's global files from Settings.** Settings › Claude Code opens
  `~/.claude/settings.json`, `CLAUDE.md` and `keybindings.json` in the editor.
- **Click the usage meter to open the logbook** as a tab of its own, beside your
  sessions, instead of only seeing it when nothing is open.
- **⌘⇧U** jumps to the session that most recently started waiting on you;
  **⌘1…⌘9** pick a tab (macOS); **⌘,** opens Settings.

### Changed

- **A tab is a session, and its splits live inside it.** Split right / down
  (⌘D / ⌘⇧D) open a new shell beside Claude in the same tab instead of adding
  another tab; switching tabs brings each session's own layout back.
- **New tabs open at the left edge**, newest first (Settings › Interface can put
  them after the current tab instead).
- **Navigation is in one place.** Search, Sessions, To-Do, Library and Settings
  sit together at the top of the sidebar (and in the folded rail); the title bar
  shows where you are and your usage.
- **Larger type and softer corners.** 13px rows with nothing below 10.5px, taller
  rows, 6px corners.

## [0.26.0] - 2026-10-15

### Added

- **The session list is grouped by day.** Now (working, waiting on you, or
  pinned), then Today, always open; Yesterday, This week and Earlier fold away
  with a count. Nothing is closed or archived to move between them, and an old
  session comes back to the top as soon as it does anything.
- **Go into a project.** Click a project to see only its sessions, under a header
  in its colour with a way back to all of them. New session and ⌘N start there,
  a line tells you if a session in another project is waiting on you, and a
  project with nothing open shows its own page to start or pick up from.
- **The Library.** "Past sessions" is now a three-column browser: filters for Today /
  Yesterday / This week / This month and by project, one dense list by day, and the
  picked session with Resume / Read / Export / Delete beside it.
- **New session is a dialog.** Pick where (Inbox or a project), what (Claude,
  Shell, or both side by side) and, if you like, a name — a name given here is
  kept instead of being replaced by the auto-generated one. ⌘N opens it on
  Inbox + Claude, so Enter or a second ⌘N starts a session as before.
- **Show in Finder from the file explorer.** Right-click a file or folder to open
  the folder that holds it, with it selected (Explorer on Windows).

### Changed

- **Anything that deletes asks first.** Closing a session, removing a project,
  and deleting a Library transcript, a task or a custom theme now confirm in a
  dialog that says what goes and what stays. Cancel has the focus, so Enter
  never destroys anything by reflex.
- **Projects no longer expand under their name.** Going into one replaces the
  long expanded groups. The Recent group is gone — closed sessions are in the
  Library.

### Fixed

- **Scrollbars on macOS are dark and thin again.** With a mouse connected, lists showed
  a wide light-grey system scrollbar: the macOS webview drops custom scrollbar styling
  once the standard `scrollbar-width` property is set, and nothing told it the app is
  dark.

## [0.25.1] - 2026-09-30

### Fixed

- **Markdown Preview works for Inbox sessions.** A scratch session lives in
  `~/.tmt/scratch/<id>`, and Claude Code turns that dot into a hyphen when it
  names the transcript folder; we kept the dot, looked in the wrong place, and
  found nothing. The folder name now follows Claude Code's rule exactly, which
  also fixes History, export and search for any folder with a dot, underscore
  or space in its path. Moving a session between the Inbox and a project keeps
  its preview.
- **The window can be dragged again on macOS.** The mode row became the title
  bar in 0.25.0 and was marked as a drag region, but the capability that lets a
  drag region actually start a drag isn't part of Tauri's default window
  permissions — so the markup was right and the grant was missing, and the
  window simply didn't move.

### Changed

- **Session status reads as a traffic light.** Green is a session that's alive
  with nothing to do, amber is one that's working, red-amber is one that has
  stopped to ask you something. This is the mapping the design notes always
  described; the code had drifted to grey-for-idle and reused amber for both
  working and asking, which are the two states most worth telling apart.
- **The macOS title bar row has room to breathe.** It's taller, so its contents
  sit on the same line as the traffic lights the way a native toolbar does
  rather than jammed against the window edge, and there's a wider gap before the
  first control so nothing butts up against the window buttons. ⌘K and the
  sidebar toggle sit together at the leading edge, which leaves the whole
  trailing half of the row free to grab the window by. ⌘B is unchanged.

## [0.25.0] - 2026-09-22

### Added

- **Sessions are organised, not just listed.** The tab strip is gone. Sessions
  live in a sidebar under **Inbox** (anything unfiled) and **Projects**, each
  with its own status dot and age, and the workspace shows one session's tools —
  Claude, Shell, Files — laid out on the pane grid. Selecting a session opens an
  inspector on the right rather than a row of buttons on every row.
- **Scratch sessions.** ⌘N starts a session immediately in a temporary
  directory, with no folder to choose first; file it into a project later, or
  never.
- **To-Do**, the app's second mode. A plain developer to-do list stored beside
  your workspace: due dates, projects, tags, priority. It knows about Claude —
  a task can start a session or be handed to a running one — but those live in
  the ⋯ menu, because most of a real list is not work for Claude.
- **A Completed filter in To-Do.** Finished tasks were written out of every
  view — the `Done` group existed but nothing could reach it — so ticking one
  off made it vanish. They now collect under **Completed**, most recently
  finished first.
- **Search inside your past sessions.** The history panel's search box now reads
  the full text of every transcript on disk, not just each session's first
  message, and covers every project rather than only the folders you have open —
  a hit from a project you closed months ago is carried into the list with the
  matching text and a count. Matching happens in Rust and takes about half a
  second over a couple of hundred megabytes, with a `Searching transcripts…`
  status row while it runs.

### Changed

- **The interface has a second typeface.** Chrome moved to the system sans;
  the terminal — and anything that lines up in a column, so timestamps, counts,
  durations, paths and key hints — stays monospace. Making the terminal the only
  monospaced surface is what marks it as the content. Nothing about terminal
  rendering changed.
- **A new default palette.** Darker ground (`#0a0a0c`), violet accent
  (`#8b7df7`). The blue palette the app shipped with through 0.24 is still
  there as the **Classic blue** preset in Settings → Customize, and any theme
  you made yourself is untouched.
- **On macOS the mode row is now the title bar.** Sessions/To-Do sit centred in
  it, with the sidebar toggle on the left and ⌘K on the right, so the window
  spends one 32px row on chrome instead of two. The traffic lights stay native.
  Windows and Linux keep their normal window frame.
- **The chrome reads as three tiers instead of one.** Session and task names now
  sit a step above their own timestamps, counts and status text, so a long list
  scans by name rather than as a wall of equal-weight text. The row states that
  carry selection and hover were fourteen slightly different shades of white
  across the app; they're four now, shared by every row, button and tab, and
  they follow whichever theme you have on.
- **Empty To-Do lists answer the filter you're looking at** — "Nothing due
  today" under Today, "No unassigned tasks" under No project — instead of
  reading the filter's own name back at you. The state sits centred in the list
  with one way out.
- **The active mode is marked, not just tinted.** Sessions and To-Do carry an
  accent underline when they're the one you're on; a background tint alone
  looked like one more hover state.
- **Scrollbars stay out of the way.** Thin and nearly invisible until you're
  over the list they belong to, so a sidebar of forty sessions stops
  advertising its own scrollbar.

### Fixed

- **Keyboard focus is visible again throughout.** Custom buttons and rows drew
  no focus ring at all, which made the app unusable without a mouse in places;
  everything now gets the accent ring unless it deliberately styles its own.
- **Muted text meets contrast minimums.** Metadata, counts and section labels
  were drawn at opacities that fell as low as 1.7:1 against the background.

## [0.24.0] - 2026-09-14

### Added

- **Split the window into up to four panes.** Drag a tab onto the edge of a
  pane to split it — left, right, top or bottom — or drop it in the middle to
  move it into that pane's strip. Right-click a tab for **Split right** /
  **Split down** if you'd rather not drag. Each pane keeps its own tab strip
  and its own active tab, so you can watch two Claude sessions work at once, or
  put a file next to the session editing it.
- **Files drag out of the explorer into a pane.** From the tree or from search
  results, onto whichever pane edge you want it opened against.
- **Drag the seams to resize.** Both rows share one vertical seam and both
  columns share one horizontal seam, clamped so no pane can be squeezed away.

### Changed

- **The session list is ordered newest first.** A session you just opened, and one
  that is working right now, both sit at the top; everything else falls back by
  how long ago it was last touched, using its transcript's date for sessions
  restored from a previous run. Status no longer has a ranking tier of its own —
  it didn't need one, and it couldn't express "I just opened this". What you
  pinned still sits above everything.
- **Markdown no longer rebuilds itself on every render.** The renderer handed
  react-markdown a fresh set of components each time, so React threw away the
  whole document and built it again — losing any text you had selected, and
  resetting every mermaid diagram, which flashed its own source and jumped the
  page while you tried to select around it. Diagrams also show a quiet
  placeholder until they have actually been drawn, instead of their source.
- **A live transcript no longer re-reads while you are selecting text in it.**
  Re-reading rebuilds the document, and WebKit drops a selection as soon as the
  nodes under it are replaced, so copying out of a running session's preview was
  close to impossible on macOS. The transcript body also skips re-rendering
  entirely when a re-read finds nothing new.
- **The tab strip is per-pane**, not one bar across the top. Closing a pane's
  last tab collapses the pane and hands its space to a neighbour; the grid
  never leaves a hole.
- **Only the focused pane shows the cyan active-tab rule**, and other strips
  dim — with four terminals on screen, which one takes your next keystroke is
  the thing worth marking.
- **A session visible in any pane is never auto-slept.** Previously only the
  one tab you were typing into counted as on-screen.
- Home, History, Settings and the session reader now cover the whole grid
  rather than leaving a tab strip above them.

## [0.23.1] - 2026-09-08

### Added

- **A link in a Markdown preview opens the file it names.** Clicking
  `docs/architecture.md` in a preview opens that file as a tab, resolved
  against the file the link was written in — no more finding it by hand in the
  explorer. `#anchor` links jump within the document; web links still go to the
  browser.
- **`mermaid` fences render as diagrams** in the preview. A diagram that
  doesn't parse shows its own source instead of blanking, and `mermaid` only
  loads the first time one actually appears.
- **Ctrl/Cmd+F in the file preview**, the same find bar the session reader has,
  and **Ctrl/Cmd+Shift+V** to flip Source/Preview.
- **A copy button on every fenced code block.**

### Changed

- **Markdown now renders as full CommonMark + GitHub extensions.** Headings
  past `###`, task lists, strikethrough, ordered lists that keep their start
  number, and — the reason for the change — links that survive punctuation:
  parentheses inside a URL, `]` inside link text, and `[a](x "title")` titles
  all used to break the link or the line around it.
- **The Markdown preview keeps its place.** It stays mounted across a
  Source/Preview switch instead of scrolling back to the top, remembers which
  half you were last on across restarts, and sits on a reading measure instead
  of the full panel width.

## [0.23.0] - 2026-09-08

### Added

- **Files keeps up with the disk.** An open file tab and every expanded folder
  now re-read themselves while they're on screen, so a file being written by a
  session in the next pane updates in place instead of needing the tab closed
  and reopened. Unsaved edits are never overwritten: the header says the file
  changed on disk and offers to load it. Nothing polls while the window is
  unfocused.
- **Files can be peeked at instead of docked.** An 8px strip at the right edge
  brings the panel up over the terminal — hover it, or click it — and it closes
  on Escape, on a click outside, or by itself once you open a file. Pin it from
  the panel header to dock it the old way. Peeking doesn't resize the terminal,
  so it no longer rewraps every visible line each time you glance at your
  files.
- **The rail spells out its folders.** Hovering the folder squares (or tabbing
  onto one) opens a panel of every open folder's full name, flush against the
  rail: click a name to filter to that folder, or add a folder from the same
  list. One letter stops being enough the moment two projects share it —
  `clients/api` and `internal/api` are both "A" — and a tooltip can only ever
  show one name at a time, which is exactly what makes two of them impossible
  to compare. Hovering a name lights its square, and vice versa.

### Changed

- **The collapse toggle moved to the top of the rail**, in both the folded and
  unfolded states. It was at the bottom of both; what matters is that the two
  agree, so clicking it never moves it.

### Fixed

- **The collapsed sidebar obeys the filter.** Folding the sidebar away used to
  drop whichever folder, status chip or search you had set and show every
  session again, back in the order the tabs were opened. It now shows the same
  list the expanded sidebar would, in the same order — minus sessions that have
  been auto-slept, which at 44px are a glyph that has nothing to report. Shells
  and exited sessions keep their square, and so does the session you're looking
  at. Each square is tinted with its folder's color, so two sessions of the
  same status are no longer identical dots.

## [0.22.0] - 2026-09-07

### Added

- **A "New session" row above the list.** The one control in the sidebar that
  creates rather than filters now gets its own row, in the list's own rhythm,
  and it names where the session will land — "New session · api" — so clicking
  it is never a guess. The old `+` at the end of the folder row is gone; the
  rail's dashed `+` still adds a folder.
- **Compact session list** (Settings → Interface). Drops the search field and
  the status chips, leaving the sessions under a 4px spectrum: one segment per
  live state, its width the share of sessions in it. For when you know your
  sessions by name and filter from the command palette.

### Changed

- **Picking a folder fades the others.** The unselected squares in the rail
  drop to 35% opacity so the one you filtered to is unmistakable; hovering
  any of them brings it straight back, so switching folders never means
  aiming at something greyed out.
- **Folders and navigation moved to a rail.** The sidebar is now two columns:
  a 44px rail on the left holding every open folder as a colored square, plus
  Home, Search, History, Files, Settings and the collapse toggle — and the
  session list beside it. Folder pills used to wrap, so the chrome above the
  list grew every time you opened another project and the list jumped down the
  screen. A column doesn't wrap.
- **The search field got the whole width.** It used to share 32px with four
  status chips, which left 92px — not enough for one word. Search and the
  chips now have a band each, and the chips' band disappears entirely when
  nothing is running, waiting or pinned.
- **Usage says what it is measuring.** The footer's `⚡ 42%  📅 18%` is now two
  labeled rows — Session and Week, each with a bar, its percentage and the
  countdown to reset, all in the open instead of behind a "⋯" menu. Each bar
  carries a mark for where the clock stands in that window: fill past the mark
  means you're burning the limit faster than the window is passing. When
  neither window is available the band renders nothing at all.

### Fixed

- **The collapse toggle stopped jumping.** It sat at the bottom of the rail
  when the sidebar was open and at the top when it was collapsed, so every
  click threw the button the full height of the sidebar. Both are at the
  bottom now — collapse and expand happen under the cursor.

## [0.21.0] - 2026-09-04

### Changed
- **A new sidebar, built for a lot of sessions.** Folders are no longer
  collapsible groups you scroll through — every session now sits in one flat
  list, ordered by what it is doing: pinned first, then waiting on you, running,
  idle, and finally everything asleep. Thirteen sessions are thirteen rows,
  where before they cost nineteen.
- **Folders became a filter.** Each open folder is a pill under the search box,
  with its own color, session count and right-click menu. Click one to see just
  that folder, click it again for all of them. The selected pill is painted in
  the folder's own color, scrolls itself into view, and the line above the list
  always names what you are looking at.
- **Session names get the whole row.** The folder, what Claude is doing, and the
  time moved to a smaller second line underneath, so names stop truncating to
  "Commit to ma…". That second line only appears when it has something to say.
- **Sessions show when they were last used** — "3d 4h ago", read from the
  session's own transcript, so it is right even for one restored from a past
  run.
- **One row of chrome instead of three.** The title bar is gone; the search box
  and the status counts share a single line, and Home, Files and the collapse
  toggle moved into the footer next to the usage percentages. Search sessions
  joined History and Settings in the footer menu.
- The counts row (waiting / running / just finished / pinned) replaced the three
  stacked strips that used to list those sessions a second time above the folder
  list.

### Fixed
- A finished session no longer reads as asleep. Sessions that were idle but not
  freshly-finished were sorted and colored as if nothing had happened, next to
  their own row showing a green check.

### Removed
- **Show folder paths** setting — the breadcrumb it controlled lived on the
  folder headings that no longer exist. Two folders with the same name now show
  their parent automatically, which is what the setting was for.
- Dragging sessions to reorder them. The list sorts itself by status now, so
  there is no manual order to keep. Folders are still reorderable by dragging
  their pills.

## [0.20.0] - 2026-08-14

### Changed
- **Real tab management up top.** The tab strip used to hold only your open
  files plus a single slot for the last session you touched. Now every session
  you go into is *added* to it and stays: click a session in the sidebar and it
  appears up there, click another and both are there to switch between.
  Sessions, shells and files share the row, in the order you opened them.
  Drag tabs to reorder the strip, middle-click to close, and the active tab is
  always scrolled into view. Closing a session's tab up here only takes it out
  of the strip — it keeps running and stays in the sidebar; files still close
  for real.

### Added
- **Hand a session to another machine.** Export a Claude Code session to a file
  (the upload button on a Session History row) and import it on another computer
  (right-click a folder → Import session…) to resume it there — so a colleague
  can pick up your shift where you left off. The transcript is re-homed under the
  importing machine's path; the code travels separately via git. See
  docs/features/session-transfer.md.

## [0.19.0] - 2026-08-13

### Added
- **A calendar of when you worked.** Session History now opens with a three-month
  grid above the list: one square per day, filled by how many sessions ran that
  day and tinted with the colour of the folder that ran most of them. Click a day
  to see only that day's sessions, click again (or the date chip, or Esc) to clear
  it; `c` hides and shows the grid. Hovering a day reads out its date, session
  count and folders.

- **Find in the transcript reader** — press Ctrl/Cmd+F in the Preview pane or the
  Session History reader to search the rendered (or raw) transcript. Every match
  is highlighted, the active one accented, with an `n/total` count; Enter jumps
  to the next match, Shift+Enter the previous, Esc closes.

### Changed
- **Home's cadence is now that same calendar** instead of a strip of day columns,
  so weekdays line up and month boundaries are visible — with the day's tokens in
  the hover readout. The time range switch now sets how many months are drawn.

### Fixed
- **Session names now survive closing a tab.** History read names off the open
  tabs, so closing a session stripped its title and left a row of raw preview
  text you couldn't match to the session you meant — the transcript was never
  lost, but you couldn't tell which row to resume. Names are now kept per
  session id in the workspace file, so History and the sidebar always call a
  session the same thing.
- **Resuming a session keeps its name** instead of renaming the tab after the
  transcript's opening line, which was the other half of the same mismatch.
- **Scrolling in a down-split** — the transcript half of a top/bottom split
  wouldn't scroll; it now scrolls like the side-by-side split does.

## [0.18.0] - 2026-08-13

### Changed
- **Home is now a metrics dashboard** instead of the night-skyline session
  picker. The idle screen reads your own Claude Code history — sessions, turns,
  tokens and cache-hit rate up top; a per-day **cadence** of every session
  tinted by its folder; **top shell commands**, sessions per folder, your
  daily rhythm and streaks, session depth and model split; plus the live 5h/7d
  rate-limit gauges. A **7 days / 30 days / All** switch rescopes everything.
  All of it is read locally from the transcripts Claude Code already writes —
  offline, nothing uploaded.

### Added
- A live session's tab context menu now has **Open in VS Code**, handing it
  off to the native Claude Code VS Code extension — both tools read the same
  transcript file, so there's nothing to migrate.
- A folder's right-click menu can now spawn a **New Claude session** or shell
  directly, whether the folder is expanded or collapsed — previously the
  "New session" menu only rendered in the expanded body.
- A `requires_response` row now shows how long it's been waiting ("5m",
  "2h"), on the row itself and in the Waiting-on-you strip.
- A `working` row now shows a second line underneath it with what Claude is
  actually doing ("editing Sidebar.tsx", "running pnpm test"), read from the
  PreToolUse hook's own tool call — the target is highlighted, the verb
  stays muted.
- A folder with a live session inside it gets a soft activity tint (amber for
  working, orange for needs-you) whether expanded or collapsed; collapsed, it
  also gets a small status glyph next to the chevron, since collapsing a
  folder otherwise hides every child row's own status dot. A folder just
  holding the currently-selected tab gets the same tint treatment, neutrally,
  when nothing else is happening in it.
- The collapsed sidebar rail's expand button now carries a count badge when
  sessions are waiting on you.
- A new **"Just finished"** strip lists Claude sessions that just went from
  working to idle and haven't been looked at yet — selecting one (or it going
  back to work) clears it.
- Interrupting a Claude session (Escape/Ctrl+C) now flips it to "waiting on
  you" instead of leaving it stuck on "working" forever — Claude Code's Stop
  hook doesn't fire on a user interrupt, so the app now notices the
  keystroke itself instead.

### Changed
- The **Files** panel toggle moved out of the sidebar's "⋯" (History/Settings)
  menu into its own always-visible header button, next to Search — unlike
  History/Settings it's a workspace-wide panel that's open by default, not an
  occasional detour.
- Sidebar decluttered: **Search sessions** folded into a header icon button
  (was its own full-width row), and a folder's **Remove folder** action moved
  from a hover icon into its right-click menu, next to how every other rare
  per-item action already works.
- A folder's header now leads with a neutral `Folder` glyph instead of its
  colored hue dot — the name already identifies the folder, so the dot was
  decoration there. The hue still marks a folder in the Pinned/Attention
  strips' cross-folder chips, where it disambiguates a mixed list.

### Fixed
- A folder's name in the sidebar could get truncated before its breadcrumb
  path did, or vice versa, since neither had a defined shrink priority — the
  name now always renders in full and the (already-secondary) breadcrumb
  yields space first.
- The folder breadcrumb now shows only the one ancestor nearest the project
  ("…/prog/vps") instead of two ("Desktop /prog/vps") — the nearer one is
  the useful one for telling folders apart, and showing just it means the
  breadcrumb is short enough to not need mid-path truncation at all.

## [0.17.0] - 2026-08-12

### Added
- Session bar replaced by two controls docked to the tab strip: a Markdown
  Preview toggle and a Split menu (right/down), instead of one three-way
  Terminal/Split/Markdown switch. Markdown's own controls (Rendered/Raw,
  copy, refresh) moved onto the markdown pane itself.
- The sidebar shows up to two parent folders before each project's name
  (e.g. `Desktop / prog / too-many-terminals`), so folders that share a name
  stay easy to tell apart at a glance. Toggle with **Show folder paths** in
  Settings → Interface (on by default).

### Fixed
- Markdown links in the transcript reader now open in the default browser
  instead of navigating the app's own window.

## [0.16.1] - 2026-08-04

### Fixed
- A folder's file listing now re-fetches when you collapse and re-expand it,
  instead of showing a stale snapshot.

## [0.16.0] - 2026-08-04

### Added
- The transcript reader now renders pipe tables, nested/checkbox lists,
  italics, autolinks, and horizontal rules.

[Unreleased]: https://github.com/Exorsky/too-many-terminals/compare/v0.39.0...HEAD
[0.39.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.37.1...v0.39.0
[0.37.1]: https://github.com/Exorsky/too-many-terminals/compare/v0.37.0...v0.37.1
[0.37.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.36.0...v0.37.0
[0.36.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.35.0...v0.36.0
[0.35.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.34.1...v0.35.0
[0.34.1]: https://github.com/Exorsky/too-many-terminals/compare/v0.34.0...v0.34.1
[0.34.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.33.0...v0.34.0
[0.33.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.32.0...v0.33.0
[0.32.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.31.1...v0.32.0
[0.31.1]: https://github.com/Exorsky/too-many-terminals/compare/v0.31.0...v0.31.1
[0.31.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.30.0...v0.31.0
[0.30.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.29.0...v0.30.0
[0.29.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.28.1...v0.29.0
[0.28.1]: https://github.com/Exorsky/too-many-terminals/compare/v0.28.0...v0.28.1
[0.28.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.27.0...v0.28.0
[0.27.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.25.1...v0.26.0
[0.25.1]: https://github.com/Exorsky/too-many-terminals/compare/v0.25.0...v0.25.1
[0.25.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.23.1...v0.24.0
[0.23.1]: https://github.com/Exorsky/too-many-terminals/compare/v0.23.0...v0.23.1
[0.23.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.22.0...v0.23.0
[0.22.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.16.1...v0.17.0
[0.16.1]: https://github.com/Exorsky/too-many-terminals/compare/v0.16.0...v0.16.1
[0.16.0]: https://github.com/Exorsky/too-many-terminals/compare/v0.15.0...5054537
