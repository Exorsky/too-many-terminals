# Terminals

> The tab strip described here is now **per pane** — the window can hold up to
> four, each with its own strip and active tab. The app-wide `barTabIds` list is
> gone; a pane's `tabIds` is its strip. See [panes.md](panes.md).


## The session list

One shape in every scope: the [project rail](#the-project-rail) picks **all sessions**, the
**Inbox** or **one project**, and the list beside it shows that scope's sessions.

### Grouped by when

Every scope groups the same way (`sessionGroup` in `src/lib/sessions.ts`):

- **Now** — pinned, working, or waiting on you, however old. Only shown when
  something is in it.
- **Today** — touched today, by the calendar. Hidden when empty: a heading over
  "nothing" pushed the real sessions down for no information.
- **Yesterday / This week / Earlier** — folded, one row with a count each. A day
  opens when you click it, when it holds the session you're looking at, or when the project is small
  enough (≤ 8 sessions) to read as one list.

Today is explicit on purpose. The first cut had a "desk" of everything touched in
the last twelve hours; that window was invisible, so the list rearranged itself
for no reason you could see. Nothing is moved, archived or killed to change
group — a session comes back to Now or Today the moment it does anything.

### The header

A 40px header names the scope (**All sessions**, **Inbox** or the project's folder name,
full path in its tooltip), its open-session count, a dashed **`+`** — "New session in
<project>", ⌘N, opening the New session dialog pointed there — and, for the Inbox or a
project, **⋯** with the [project menu](#the-project-menu). The header is the same in every
scope on purpose: no colour band, no `‹ All`. Where you are is the rail's job.

In **All sessions** a row's second line names its project; inside one project it doesn't.

If none of a project's sessions is on screen when you pick it, the main area shows the
project's page (`ProjectHome.tsx`): New Claude session / Shell / Open folder and the three
most recent sessions to pick up. It goes away as soon as a session opens. The open
session's panes stay mounted underneath, so the pane grid is its own stacking context
(`isolate`): xterm's layers carry z-indexes of their own, and without it its transparent link
canvas sat over the page and took every click.

This replaced "going into" a project: the sidebar switched to a mode with a tinted header in
the project's colour, a 2px stripe, `‹ All`, its own ⋯, the folder path and a filter, while
the projects themselves sat at the bottom of the All list. Switching projects went through
the root, and the mode read as a separate place rather than as the same list narrowed.

### Order

**Newest first.** `recencyOf()` (`Sidebar.tsx`) dates every row from whichever of three
clocks is freshest, and the list runs descending:

- `createdAt` — when you opened it in this run.
- `statusChangedAt` — its last status change, so a session working right now keeps
  bumping itself to the top.
- the mtime of its transcript (`useLastUsed`), for a session restored from a previous run.

A tab restored at launch deliberately gets **no** `createdAt`: stamping them all with the
same instant would bury the real order, so those fall back to their transcript's date.
`sort` is stable, so rows with no clock at all keep the order you opened them in.

**Pinned still sits above everything.** Pinning is the one explicitly manual thing in a list
that otherwise derives its own order, and a pin that aged out of view would mean nothing.

Status no longer has a ranking tier of its own. It didn't need one: a session that is
waiting on you or working has just changed status, so recency already floats it. What the
old ranking couldn't express was "I just opened this" — a brand-new session sorted below
week-old idle ones because `new` ranked as quiet.

There is no manual ordering to preserve, so dragging a session doesn't do anything;
`tabsReducer`'s `reorderTab` action was removed with the folder groups that gave it meaning.

`segOf()` survives for the row spine and the ledger buckets, mirroring `TabIndicator`'s
[status vocabulary](../design.md#status-vocabulary) one-for-one.

### A row is two lines

The name gets the whole first line. Everything else — folder, activity, time — goes on a
second, smaller line beneath it (`RowMeta`). Cramming the folder chip onto the same line as
the name left names reading "Commit to ma…" at 260px, which is no name at all.

The second line renders **only when it has something to say**, so with one folder open and
nothing happening, rows stay one line tall. It can carry:

- **The folder** — hue dot plus name, shown only when the visible rows can actually come from
  different folders (more than one folder open *and* no folder filter active).
- **What Claude is doing right now** — `Tab.statusDetail` from the PreToolUse hook, split by
  `splitActivityDetail` into a muted verb and a `warning`-colored target ("editing
  **Sidebar.tsx**"). See
  [tab-status-and-naming.md](tab-status-and-naming.md#the-activity-caption).
- **Time**, right-aligned: how long a `requires_response` session has been waiting, or
  otherwise **last used**.

### Last used

A tab carries no date of its own — one restored from a past run comes back with nothing but a
session id — so `useLastUsed()` reads the same transcript mtimes History reads
(`ipc.listSessions`, one call per open folder, re-read when the session count changes) and
keys them by session id. The row shows whichever clock is fresher: a status transition this
run (`statusChangedAt`) or that mtime, formatted with `SidebarFooter`'s `formatDuration`
("3d 4h ago"). A session mid-turn shows nothing — it was last used *now*, and the activity
summary already says so.

### Row spine

A 2px bar down a row's left edge, drawn only for `requires_response` (`attention`) and
`working` (`warning`), so live sessions form one readable column of color down an otherwise
flat list. Quiet rows have no spine, which is what makes the ones that do have one worth
looking at. `spineClass()` gives the bar to a live status ahead of the selected row's own
`primary` bar: the row you're looking at is already obvious from its background tint, whereas
a session that needs you is exactly what the column exists to surface.

## The project rail

`ProjectRail.tsx` — a 48px column at the window's left edge, always shown (except in focus
mode). Top to bottom:

- **All sessions** (with the open-session count) and **Inbox** (with a live dot when an Inbox
  session is running or waiting on you).
- **Pinned projects**, in the order you pinned them (`settings.pinnedProjects`).
- Below a hairline, the **live and recent** projects (`railProjects` in `src/lib/rail.ts`):
  any project with a session running or waiting on you, or touched in the last three days —
  live first, then newest, at most six — plus the project you're in, so where you are always
  has a square.
- **⋯ N** — every other project, by last use, and Add a project folder…; ⌘K finds them by
  name too.
- A dashed **`+`** that adds a project folder.
- At the foot: **To-Do** (open count), **My issues** (with Jira on), **History**, **Settings**.

A project square is two letters (`monogram`: the first letters of its first two words,
`flight-tracker` → FT), a dot in the project's hue in one corner and a live dot (running or
waiting) in the other. The active square carries the 2px primary edge a selected row has.
Its tooltip gives the full name and path.

**Why recent, not "has sessions".** Sessions pile up: in one real workspace 24 of 26 projects
had open sessions, while 3 had been touched that day and 5 in three days. A rail of every
project with sessions would scroll; a rail of what's live or recent fits and answers "where
is something happening".

### The project menu

Right-click a square (or ⋯ in the sidebar header): **New Claude / Shell / Claude + Shell**,
**Pin to rail** / **Unpin from rail**, **Open directory**, **Import session…**, **Remove
project** (asks first; its sessions move to the Inbox). The Inbox's menu has only the three
New items. `ProjectMenuItems` is the one list both places render.

## Starting a session

The dashed **`+`** in the sidebar header, ⌘N, or the `+` at the start of the tab strip opens
the New session dialog, pointed at the scope the rail has selected. ⌘N twice starts Claude
there. A session can be:

- **Claude** — runs the `claude` CLI (Claude Code) in a pty.
- **OS shells** — provided by `src-tauri/src/shell.rs` per platform:
  - Windows: PowerShell, Command Prompt
  - macOS: Zsh, Bash
  - Linux: Bash, Zsh, Fish

  The list is static per platform (a shell may not be installed; spawning then fails and
  the tab is marked exited).

## Pinning a session

Any session can be pinned from its menu (**Pin** / **Unpin**, `Tab.pinned`). A pinned session
sorts above everything else in its group and carries a small pin glyph on its row. Pin state
persists like the rest of the workspace (see [workspace persistence](workspace-persistence.md)).

## Searching

One search: the field in the centre of the title bar, or ⌘K, opens the command palette
(see [command-palette.md](command-palette.md)). It finds sessions by name, project, folder or
status, and — once you type — projects too. The sidebar no longer has a filter field of its
own: two search boxes one above the other, with the same ⌘K hint, did two different things.

## Sidebar collapse

⌘B, or the toggle in the title bar's left corner, hides the session list. The project rail
stays, so where you are and where you can go are still one click away.

## The session menu

Everything you can do to one session is one menu, `SessionMenu.tsx`: **Edit…**, **Pin**,
**Move to project…**, **Create To-Do…**, **Open beside current**, **Open directory**,
**Open in VS Code** and **Export session…** (Claude sessions with a transcript), **Archive**,
**Close session**. It opens from:

- the ⋯ that appears on a sidebar row's hover, or a right-click on the row;
- the ▾ on the current session tab, or a right-click on any tab;
- ⋯ in the session details panel's header.

The actions themselves are one `SessionActions` object built in `App.tsx`. There used to be
three hand-kept copies — the row's ⋯, a ⋯ at the tab strip's end, and an Actions list in the
inspector — in three different orders, with Edit and Pin in only one of them.

## Editing a session (rename, Jira issue, project, pin)

Double-click a session row — or pick **Edit…** from its ⋯ menu — to open the **Edit
session** dialog (`SessionEditDialog.tsx`): Name, Jira issue (a key or a link, shown only
when Jira is on), Project (Inbox or a project folder) and Pinned. Enter or **Save** applies,
Escape or Cancel discards; a name that ends up empty isn't saved.

The Jira issue isn't a separate field: it's written into the name as `KEY · name`, the same
shape New session gives a session started from a ticket, so the chip, the hover card and
"one ticket, one session" keep reading it from the name. Clearing the field unlinks it;
text that isn't a key from Settings › Jira's projects disables Save rather than being
dropped. Each changed field goes through the action it always used (`rename`, project move,
`pin`), and persists like anything else in the workspace (see
[workspace persistence](workspace-persistence.md)). The session inspector's name field
still renames in place.

The dialog is built on `src/components/ui/dialog.tsx` (`ModalDialog`), the shell New session
uses too: overlay, titled header with ✕, body, footer bar and the two footer button styles.

## Flow

1. `App.tsx` `spawnTab()` creates a `Tab` (id = `crypto.randomUUID()`), dispatches `add`,
   and calls `ipc.spawnPty()` with a per-tab channel whose callback routes bytes into
   `terminalCache.writeToTerminal`.
2. `commands.rs::pty_spawn` builds the command (`claude.rs` for Claude tabs incl.
   `--resume <sessionId>`, `shell.rs` lookup for shells), spawns via `pty.rs`
   (portable-pty), and starts a reader thread streaming raw bytes over the channel.
3. `Terminal.tsx` lazily creates one xterm instance per tab, cached in
   `terminalCache.ts` across React unmounts so hidden tabs keep buffering output.
   Fit-on-resize (ResizeObserver → `pty_resize`), Ctrl+V paste (with no text on the
   clipboard, e.g. a screenshot, it sends Claude Code's image-paste key instead:
   Alt+V on Windows, Ctrl+V elsewhere), links open externally via
   the opener plugin.
   A pty starts at 120×40, or — respawned into an xterm that already exists (woken
   from sleep, resumed after exiting) — at that xterm's size (`spawnSize`). On
   Windows the ConPTY asks the terminal where its cursor is before it starts the
   program, and an answer below its own last row leaves it waiting for good.
4. Closing a tab calls `pty_kill` (Windows: `taskkill /T`), disposes the xterm instance,
   and removes the tab. Backend `pty-exit` events mark tabs whose process died on its own.
   The pty itself is closed on a thread of its own (`pty.rs` `release`): closing a
   ConPTY blocks until its host lets go, which a stuck one never does.

## Files

- `src/App.tsx` — scope, the `SessionActions` / `ProjectActions` objects, the title bar
- `src/components/ProjectRail.tsx` — the rail, `ProjectMenuItems`
- `src/components/SessionsSidebar.tsx` — the session list, `SessionRow`, `StatusDot`
- `src/components/SessionMenu.tsx` — the one session menu
- `src/lib/rail.ts` — `railProjects`, `projectRecency`, `monogram`, `groupWrites`
- `src/lib/sessions.ts` — `recencyOf`, `sessionGroup`, `sessionState`
- `src/components/Terminal.tsx`, `src/components/terminalCache.ts`, `src/lib/tabs.ts`,
  `src/lib/utils.ts` (`folderName`, `parentPath`), `src/main.tsx` (global contextmenu suppression)
- `src-tauri/src/pty.rs`, `shell.rs`, `claude.rs`, `commands.rs`; `settings.rs` (`pinned_projects`)

## Tests

- `src/lib/rail.test.ts` — which projects get a square (pinned order, live and recent, the
  cap, the current project), monograms, folding repeated writes
- `src/App.test.tsx` — picking a project on the rail and back to All sessions, the project
  menu's Remove, ⌘N inside a project, ⌘K finding a project, and the tab, row and inspector
  opening the same session menu
- `src/lib/tabs.test.ts` — tab state transitions, including `rename` and `pin`
- `src/lib/sessions.test.ts` — order, groups and states
- `src/components/SessionEditDialog.test.tsx` — the Edit session dialog
- `cargo test settings::` — `pinned_projects` round-trips through settings.json
- `cargo test shell::` / `claude::` — per-platform shell lists and claude command shape

Manual PTY verification checklist: docs/development.md.

See also: [workspace persistence](workspace-persistence.md) for how open tabs survive
an app restart, and [file explorer](file-explorer.md) for `TabBar` — the strip above the
content pane holding every tab you've gone into (sessions, shells and files).
