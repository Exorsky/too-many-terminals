# Settings

The Settings item (the square at the foot of the project rail, or
⌘,) swaps the main
pane to `SettingsView`, mirroring how the History button swaps in
`SessionHistoryPanel` — terminals stay mounted but hidden underneath. Opening one
of History/Settings closes the other; selecting or spawning a tab closes both.

`SettingsView` owns its own category state with a left rail — no router, no
top tab strip. The rail has three groups:

| Group | Pages |
|---|---|
| General | Interface, Notifications, Sessions, Recap, Appearance (themes, see [themes.md](themes.md)) |
| Claude Code | Global files |
| Integrations | one page per integration — Path links, Jira |

Each page is one focused screen instead of one long scrolling list; the rail
uses the same active-row look (left accent bar) as the sidebar's own tab rows.
An integration's row carries a dot — accent-colored when it's on and configured
(never green: that's a session status) — so the rail answers
"what's connected" without opening anything. Adding the next integration is a
row in `GROUPS` and its own page, not more fields on a shared one.

## Interface

Switches and one dropdown, persisted in `settings.json`:

- **Right side open for new sessions** (`rightSideOpen`, default `true`) — a
  session seen for the first time shows its
  [right side](session-workspace.md#the-right-side) beside the terminal;
  off, it starts folded to the window edge. Each session then remembers its own.
- **Show the right side on hover** (`rightSideHover`, default `true`) — resting
  the pointer on the folded edge for 300ms lays the right side over the
  terminal; off, only a click does.
- **Transcript button** (`showMarkdownToggle`, default `true`, opt-out) — the
  Transcript button in [`SessionControls`](session-reader.md#session-controls)
  that opens the right side on its Transcript tab. The tab itself is always
  there; there is no switch to bring back the old separate panels.
- **Compact session list** (`compactList`, default `false`) — drops the
  sidebar's search field and status chips, leaving the session list under a 4px
  [spectrum](attention-inbox.md#the-compact-list). Not a second sidebar: it is
  the same layout with `SidebarSearch` and `LedgerStrip` simply not rendered.
- **New tabs open** (`newTabPosition`, default `start`) — at the left edge of
  the session tab strip (newest first, ⌘1 is the one you just opened) or
  `afterCurrent`, as most terminals do. See
  [session-workspace.md](session-workspace.md#tabs-and-splits).

## Notifications

One switch — **Notify when a session needs you** (`notificationsEnabled`,
default `true`) — gating the desktop notifications described in
[notifications.md](notifications.md), plus a "Send a test notification"
button.

## Sessions

Three switches and two dropdowns:

- **Let agents use the app** (`agentControl`, default `true`) — agents are told
  about `tmt` and may list sessions, read recaps, keep To-Dos and open sessions.
  See [agent-control.md](agent-control.md).
- **Show background work as watching** (`watchingStatus`, default `true`) — a
  turn that ends with background shells or agents still running shows as
  `watching`, and Finished / `tmt wait` come when the last one ends.
- **Show usage limits as limited** (`limitedStatus`, default `true`) — a turn
  stopped by a limit shows as `limited` with the reset time, not as needing you.
  Both: [tab-status-and-naming.md](tab-status-and-naming.md#background-work-watching).

- **Auto-sleep idle sessions** (`autoSleepMinutes`, default `15`) — how long
  an idle, off-screen Claude session may run before its process is freed.
  **Off** (0) disables it. See the auto-sleep section of
  [workspace-persistence.md](workspace-persistence.md).
- **Usage refresh interval** (`usageRefreshSeconds`, default `300` (5
  minutes), options 5m/15m/30m) — how often the sidebar's usage meter
  re-fetches your rate-limit percentages. Nothing faster is offered because
  Anthropic's usage endpoint rate-limits and the backend enforces its own
  5-minute floor. See [usage-meter.md](usage-meter.md).

## Recap

One switch — **Show recaps** (`recapEnabled`, default `true`) — for the
recap section in the tab strip, left of Split. Off: no section, no model
calls, and the controls below it are disabled.

- **Use Claude Code's own recap** (`recapUseAwaySummary`, default `true`) —
  the summary Claude Code writes into the transcript when you come back.
  Free: nothing is called.
- **Detail** (`recapDetail`, default `explain`) — *Explain*: what your choices
  do, how the thing works, what was verified and what wasn't, with Ask for the
  rest. *Short*: where the session stands.
- **Write our own recap** (`recapOwn`, default `missing`) — *When Claude's
  is missing or old* (at a turn's end) / *When you open the session or the
  recap* (`onOpen`, the cheapest) / *After every turn* / *Never*.
  Qwen sessions have no recap of their own, so they need this. With *Explain*
  the choice is only *When you open the recap* or *Never*.
- **Recap model** (`recapModel`, default `sonnet`) — Claude Sonnet 5.5, Haiku 5.5, or any of
  the user's own models from `~/.qwen/settings.json`; one that's down shows
  "(not answering)" but stays selectable.
- **Recap language** (`recapLanguage`, default `''`) — what our recaps are
  written in: the language you write in, or one picked from the list.
- **Topics** (`recapTopics`, default `true`) — split a session into the
  separate questions asked in it, each open or done.
  Reanalyze reads the whole session again on demand, with the recap model.

## Integrations › Path links

One switch (`pathLinksEnabled`, default `true`): file and folder paths in
terminals and transcripts become links with a preview card. It reads only the
local disk, so it's on out of the box. See [path-links.md](path-links.md).

## Integrations › Jira

A switch first (`jiraEnabled`), then the base URL, project keys and the *name*
of a token variable. Off keeps the fields but links nothing, asks Jira nothing
and hides My issues. Settings files from before the switch existed load with
it on if a URL was set, so upgrading doesn't silently turn Jira off
(`settings::load_settings`). Below them, one *Prompt for KEY issues* field per
project key (`jiraPromptTemplates`): what a session started from that
project's issue is handed. Empty removes the entry and pastes the ticket
itself. See [jira-links.md](jira-links.md#starting-a-session-from-a-ticket).

## Integrations › Providers

OpenRouter models for sessions and for agents' `tmt ask` (`providers`): the
key (kept in the OS's credential store, shown masked), the models with an
**Agents** switch and a pinned provider each, **Before an agent calls a model**
(`mode`: `ask`, `app`, `free`; default `ask`), **Daily limit for agents**
(`dailyLimitUsd`, default `2`) and **Qwen sessions may call models**
(`qwenMayCall`, default `true`). The rail's dot is on while any model is on
for agents. See [providers.md](providers.md).

## Claude Code › Global files

Claude Code's global files in `~/.claude` — `settings.json`, `CLAUDE.md`,
`keybindings.json` — each with **Open**, which puts it in the workspace's editor
beside the session you're in, plus a button that opens the folder in Finder.
A file that doesn't exist yet says so instead of opening an empty editor.

## Settings store

All settings reads/writes go through `src/lib/settings-store.ts` — a small
in-memory mirror of `AppSettings` with `loadSettings` (once), `patchSettings`
(merge-then-save, so a theme write can't drop a UI pref or vice versa), and a
`useSettings` hook. `main.tsx` loads it before first paint (for the theme);
`CustomizeTab` and the other categories all write through `patchSettings`.

## Files

- `src/components/SettingsView.tsx` — the view + left-rail categories +
  Interface/Notifications/Sessions preferences
- `src/components/CustomizeTab.tsx` — theme picker/editor (Appearance page)
- `src/lib/settings-store.ts` (+ tests) — shared settings state
- Wiring: `App.tsx` (`showSettings` state, mutual exclusion with `showHistory`;
  reads `showMarkdownToggle`/`autoSleepMinutes` via `useSettings`),
  `Sidebar.tsx` (`showSettings`/`onToggleSettings` props, the rail's Settings
  square, and `compactList` via `useSettings`)

  A **Show folder paths** toggle used to live here, gating a breadcrumb on the
  folder-group header. That header is gone with the folder tree, and folder pills
  disambiguate two same-named folders on their own (`pillLabel`), so the setting
  was removed rather than left as a switch that changed nothing.
- `src-tauri/src/settings.rs` — persisted `AppSettings` (incl. `auto_sleep_minutes`,
  `usage_refresh_seconds`)
