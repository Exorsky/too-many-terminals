# The session workspace

> **One session on screen, with one strip of its own tabs.**
> Sessions are switched in the sidebar and with ⌘K, never in a strip.

```
┌──┬─ ◧ ● Fix alert noise [PROJ-12] ▾ ── [ Search…  ⌘K ] ──── Session ▬ 42%  Week ▬ 18% ──┐
│≡ │ api        3 ⊕ ⋯ │ ●Claude  Transcript  Shell 1  Changes 4  Files  Recap  Details   × │
│⌂ ├──────────────────┼──────────────────────────────────┬───────────────────────────────┤
│──│ Now              │ ⠿ Claude                       × │ ⠿ Transcript                × │
│FT│ ● Fix alert noise│                                  │                               │
│AP│ ● VPN drops      │                                  │                               │
│⋯ │ › Yesterday   4  ├──────────────────────────────────┤                               │
│+ │                  │ ⠿ Shell                        × │                               │
│  │                  │ $ npm test                       │                               │
└──┴──────────────────┴──────────────────────────────────┴───────────────────────────────┘
```

## The title bar: which session

Its status dot, name, ticket and menu (▾, or a right-click;
[terminals.md](terminals.md#the-session-menu)). With the sidebar hidden there is
also a `+`, since New session went with it. In focus mode the title bar is gone
and the same title sits at the start of the strip (`SessionTitle.tsx`).

## The tabs

| Tab | What it is |
|---|---|
| Claude (or the Qwen model) | The agent's terminal. The dot is its status |
| Transcript | The session read as Markdown, following it live ([session-reader.md](session-reader.md)) |
| Shell | All the session's shells; the number is how many |
| Changes | Its git changes ([git.md](git.md)) and one file's diff; the number is changed files |
| Files | The folder's tree and search ([file-explorer.md](file-explorer.md)), and the files open from it |
| Recap | What it did and where it stands ([recap.md](recap.md)) |
| Details | Name, facts, tokens, activity, To-Dos, model calls |

They are fixed, so none has an ×. A **shell session** has Shell, Changes, Files
and Details, and its shells take Claude's part below.

**One view, or as many as fit.** The content area is a tree of splits, the one
shells use inside Shell (`lib/split-tree.ts`), so Claude top left with Shell under
it and Transcript at full height on the right is three views and two seams.

- **A click** on a tab that isn't up opens it in place of the view you were last
  in, never of Claude. With one view up it opens at full width. On a tab that is
  up, a click gives it the keyboard.
- **⌥-click** (Alt-click) opens it beside and replaces nothing. It shares the other
  views' room before Claude's, in the first place that fits.
- **Every view on screen has its tab raised**; the one with the keyboard has the
  brighter name, on its tab and its header, and a primary grip in the header.
- **×** at the strip's right end goes back to Claude alone.

**Headers.** With two or more views up each has a 24px header: grip, name, ×. The ×
takes the view off the screen and its neighbour gets the room; Claude and the
shells keep running. Shell has no header of its own, each shell's is the only row
above it: a single shell's moves the whole view, several shells' move that shell
(the view then moves by its tab). There the × ends the shell, and the eye, in the
top right shell, takes Shell off the screen. One shell alone on the screen has no
header: its split and × buttons are at the strip's right end.

**Dragging** a tab, or a view by its header:

| Dropped on | Does |
|---|---|
| a side of a view | splits that view there |
| the outer 20px of the content | a full-width row or a full-height column |
| the middle of a view | replaces it (not Claude: its middle takes nothing) |
| the strip | reorders the tabs |

A view is on screen once, so dragging one that is up moves it. While you drag, the
box it would fill is painted: `viewReducer` is asked for the state the drop would
make, and `viewRect` for the box in it, so the preview is the result.

**What fits.** Claude keeps about 520px of width, or what a narrow window leaves
beside a 280px view; the others need 280×140. Seams move just enough to give
everyone that (`settle`). A drop that can't fit shows no preview and does nothing.
The limits hold when you drop and when you drag a seam; making the window smaller
shrinks every view in proportion.

**Finding out.** A grip on a tab's hover, the grab cursor, the tooltip, and in the
tab's or header's right-click menu **Open right**, **Open below** and **Take off
screen** (the first two take the whole side, as a drop on the outer edge does). A
tip under the strip says it in words once, until the first drag that lands or its
× (`tmt.dragHintDone` in `localStorage`).

**A file or a diff** opened anywhere (a path in the terminal, a file in Changes)
comes up in its tab, beside Claude if Claude was alone, else in place of the view
you were last in. Inside Files and
Changes the list and what you picked from it sit side by side, or one above the
other when the tab is narrow (`SessionReading.tsx`). With no session on screen a
file opens in Home's place.

**Who has the keyboard.** When you open a view while Claude is up, the keys stay
with Claude, unless what you opened is a shell.

## Shells

⌘D adds a shell to the right and ⌘⇧D one below (Ctrl+Shift+D and
Ctrl+Shift+Alt+D on Windows/Linux, where Ctrl+D is EOF), splitting the focused
shell; the two buttons in a shell's header do the same. From another tab they
open Shell with a new shell. Opening Shell with none in it starts one.

- **Move** one by dragging its header to the left, right, top or bottom of
  another; the preview is where it lands.
- **Rename** by double-clicking the name, or the pencil.
- **×** ends that shell, and asks first while a command runs in it (not on Windows,
  and not for jobs in the background: `PtyManager::busy`). The last one gone, you are back at Claude. In a shell
  session the first shell *is* the session, so its × asks, as Close session does.
- **A shell that exited** keeps its last output on screen until you close it.

The layout is a tree of two-way splits (`lib/split-tree.ts`), with no limit of
four. Each shell is its own pty, `<session id>::shell:<n>`; `n` only grows, so a
late exit event of a closed shell can't hit a new one.

## When Claude needs you and is off screen

A bar along the bottom shows what it asks, with **Go to Claude**
(`ClaudeBar.tsx`). It never answers: a permission prompt is read and answered in
Claude's own terminal. While Claude is merely working there is only the dot on
its tab. *Settings › Interface › Bar when Claude needs you* turns it off.

## What is remembered

Each session has its own views, where they are, their sizes, and tab order. They
are saved with it in `workspace.json` (`view`, see
[workspace-persistence.md](workspace-persistence.md)); its shells and open files
are kept only while the app runs. A session shown for the first time takes the
arrangement last used, from any session; the very first shows Claude alone.
*Settings › Interface › New sessions keep your layout* off: always Claude alone.

**Recap is never restored or carried over**: opening it may call a model, so it
opens only when you open it.

## What stays mounted

Claude's terminal and every shell stay mounted whatever is up and wherever you
move it, so nothing restarts one, and a hidden one keeps the size it had
(`Terminal.tsx` doesn't fit a box of size zero). Transcript, Changes, Files,
Recap and Details mount when first opened and then stay, so the tree keeps what
you expanded. Settings, To-Do and the logbook cover the workspace without
unmounting it. Going to another session does unmount its views: terminals live
in `terminalCache` and re-attach, but an unsaved edit in an open file is lost.

The session on screen counts as on screen (auto-sleep, notifications) whichever
of its tabs is in front.

## Shortcuts

| Keys (macOS) | Does |
|---|---|
| ⌘N | New session (dialog; ⌘N again starts Claude) |
| ⌘1…⌘7 | The session's tabs, in strip order. **Ctrl+Shift+1…7** on Windows/Linux: Ctrl+3…7 are control characters there (Ctrl+4 is SIGQUIT) |
| ⌘D / ⌘⇧D | New shell to the right / below |
| ⌘⇧U | Jump to the session that most recently started waiting on you |
| ⌘I | Details (again: take it off) |
| ⌘, | Settings |
| ⌘B | Hide the session list (the project rail stays) |
| ⌘⇧F | Focus mode |

## Focus mode

⌘⇧F hides the title bar and the sidebar. The strip stays, with the session's
title at its start. Escape leaves, unless the terminal has focus, where Escape
belongs to Claude Code as an interrupt.

## What this replaced

The strip of open sessions, the Split menu, another session beside this one, the
2×2 grid, and the right side (one column of tabs with a folded edge, never
released). Why: the strip listed the sessions the sidebar already lists, and with
it on top the session's own views had nowhere to be tabs. See [panes.md](panes.md).

| The old strip's | Is now |
|---|---|
| `+` | `+` in the sidebar, ⌘N; `+` in the title bar while the sidebar is hidden |
| a session's tab, ⌘1…9 | its sidebar row, ⌘K |
| ▾ and right-click: rename, pin, move, archive, close… | the title bar's ▾ and right-click |
| × and middle-click (off screen, keeps running) | **Take off screen** in that menu |
| Split menu | ⌘D / ⌘⇧D, and the buttons in a shell's header |
| Transcript, the Recap line, the right side's toggle | tabs |
| the pane count on a tab | the number on Shell |
| the Logbook tab | the usage meter opens it as a screen, × closes it |

## Files

- `src/lib/session-view.ts` (+ test) — the state: the views on screen, what a drop means and whether it fits, shells, open files, what is saved
- `src/lib/split-tree.ts` (+ test) — the splits, for views and for shells
- `src/lib/tabs.ts` (+ test) — which session is on screen, and each one's view
- `src/components/SessionWorkspace.tsx` (+ test) — the views and their headers, the drop target, the tip, the bar
- `src/components/SessionTabs.tsx`, `ViewMenu.tsx`, `ShellGrid.tsx`, `SplitLayout.tsx` (preview and seams of both), `SessionReading.tsx`, `SessionTitle.tsx`, `ClaudeBar.tsx`, `TranscriptView.tsx`
