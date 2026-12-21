# The session workspace

> **A tab is a session; its splits live inside it.**
> The model every terminal teaches — iTerm2, Ghostty, Warp: a window has tabs,
> a tab has panes.

```
┌──┬─ ◧ ─────────── [ Search sessions and projects…  ⌘K ] ──── Session ▬ 42%  Week ▬ 18% ────┐
│≡ │ api        3 ⊕ ⋯ │ + │ ● Fix alert noise ▾ × │ ● VPN … │ Recap · now… │ ⫴ Split ▾ 🗎 Transcript ◨ │
│⌂ ├──────────────────┼────────────────────────────────────┬─────────────────────────────────┤
│──│ Now              │                                    │ Transcript Changes Files ▣Recap Details │
│FT│ ● Fix alert noise│                                    ├─────────────────────────────────┤
│AP│ ● VPN drops      │         T E R M I N A L            │  Now  Raising alert thresholds  │
│⋯ │ › Yesterday   4  │                                    │  Done …                         │
│+ │                  │                                    │  Topics …                       │
│☑ │                  │                                    │                                 │
│⚙ │                  │                                    │                                 │
└──┴──────────────────┴────────────────────────────────────┴─────────────────────────────────┘
```

## Tabs and splits

`TabsState` (`src/lib/tabs.ts`) holds `open` — the session ids on the strip,
in order — `current`, and `layouts`: **one pane grid per open session**.
Switching tabs swaps the whole grid; switching back brings its splits back.

- **New tabs land at the left edge** by default, beside the `+` that made them,
  so the strip reads newest → oldest like the sidebar's Today and ⌘1 is always
  the one you just opened. *Settings › Interface › New tabs open* switches to
  "after the current tab", which is what most terminals do: newest-left shifts
  every other tab's position and ⌘-number on each open, and that trade-off is
  the user's to make.
- **Clicking a session that's already a tab** focuses it where it is. Moving it
  would shuffle the strip under the pointer.
- **Closing a tab** (×, or middle-click) takes it off the strip. The session
  keeps running in the sidebar; closing *the session* is the session menu's
  Close (▾ on the tab, or right-click it).
- **One Split menu** at the strip's trailing end puts shells beside the
  terminal: *Shell to the right* / *Shell below* (⌘D / ⌘⇧D on macOS,
  Ctrl+Shift+D / Ctrl+Shift+Alt+D elsewhere — Ctrl+D is EOF). The transcript
  isn't in it any more: it is a tab of [the right side](#the-right-side), and
  the **Transcript** button beside Split opens the right side on it. The
  menu and the 2×2 grid stay until step 2 of the H2 layout replaces them with
  drag-to-split. A shell split opens a **new shell** in the session's cwd
  beside the focused pane. Each split is its
  own pty, numbered (`<id>::shell:1`, `:2`…; `nextShellNumber`), so a second
  split is a second shell, never the first one moved.
- **Closing a split's shell kills that shell** — closing a split in any terminal
  does. Closing Claude, Files or another session's pane only takes it off the
  screen. A tab whose last pane closes leaves the strip.
- **A lone pane has no header** — the tab above already names it. Once a tab is
  split, each pane gets a 28px header naming its tool ("Claude", "Shell 2") or,
  for another session placed beside this one, that session.
- **Another session beside this one** ("compare"): *Open beside current* in its
  session menu, or drag its sidebar row onto a pane's edge.
- **The strip's trailing end is only about the view** — the Recap line, Split,
  Transcript and the right side's toggle (◨), labelled or with a tooltip. What you can do *to* the session is its menu: the ▾ on the current
  tab, right-click on any tab (see
  [terminals.md](terminals.md#the-session-menu)).
- **A file** opened from the explorer joins a pane already showing a file, else
  splits off the focused pane. With no tab open it opens on Home.

Up to four panes per tab; a fifth split degrades to a tab in the focused pane
rather than an error (`splitPane`). The pane algebra in `lib/panes.ts` is the
v0.24 one — only *where* the layout lives changed. Layouts aren't persisted;
open tabs start empty after a restart, like before.

## What stays on screen

Only the current tab's grid renders. A terminal's xterm lives in
`terminalCache` outside React, so unmounting a background tab's panes doesn't
cost its scrollback; it re-attaches on the way back. Auto-sleep and
notifications treat the sessions painted in the current grid as "on screen".

## Shortcuts

| Keys (macOS) | Does |
|---|---|
| ⌘N | New session (dialog; ⌘N again starts Claude) |
| ⌘D / ⌘⇧D | Split right / down with a new shell |
| ⌘1…⌘9 | Go to tab by position |
| ⌘⇧U | Jump to the session that most recently started waiting on you |
| ⌘I | The right side on Details (again: fold it) |
| ⌘J | Fold or restore the right side (Ctrl+Shift+J on Windows/Linux: Ctrl+J is the terminal's line feed) |
| ⌘, | Settings |
| ⌘B | Hide the session list (the project rail stays) |
| ⌘⇧F | Focus mode |

## The right side

One column per session, right of the pane grid, holding the session's views
as tabs: **Transcript · Changes · Files · Recap · Details**. One view at a
time. It replaced three panels that could all be open at once (the Recap
panel, the Inspector, the Files/Changes edge panel) and the Transcript toggle,
which together could squeeze the agent to a third of the window. The agent
keeps the left at full height; the right side never covers it unless you ask
for a look (below). State lives in `src/lib/right-side.ts` (a pure reducer,
tested on its own); the column is `RightSide.tsx`.

**Each session remembers its own** tab, width and open/folded state, for the
app's run (not across restarts yet). A session seen for the first time starts
as *Settings › Interface › Right side open for new sessions* says, on Recap.

**Tabs.** A 28px strip; the active tab is raised (the `raised` overlay), not
orange — the accent on screen belongs to the focused terminal. Changes carries
its count of changed files. There is no × on any tab: these five views always
live here, and folding the whole side is the toggle's job. Below 340px the
inactive tabs drop to their icon (with the name as tooltip), so six or more
fit at 280px. The strip is a list (`RIGHT_TABS`), so step 2's Shell tab is one
entry. The views stay mounted while the side is up, so the file tree keeps
what you expanded when you look at Changes and come back.

| Tab | What it is |
|---|---|
| Transcript | The session read as Markdown, following it live while on screen ([session-reader.md](session-reader.md)) |
| Changes | The session's git changes ([git.md](git.md)); a file opens its diff in the grid |
| Files | The tree and search, scoped to the session's folder ([file-explorer.md](file-explorer.md)); a file opens in the grid |
| Recap | What the session did and where it stands ([recap.md](recap.md)) |
| Details | Today's inspector: name, menu, facts, tokens, activity, To-Dos, model calls |

**Width.** Drag its seam: at least 280px, and it stops where the agent would
drop below 520px (about 64 columns). Drag the seam to the window edge (closer
than 140px) and the side folds; the last width comes back with it.

**Folded,** the side is an 8px strip at the window edge with a notch.
Resting the pointer on it for 300ms, or clicking it, lays the right side
**over** the terminal at its remembered width, without resizing anything —
no rewrap for a quick look. The look leaves when focus does: Escape, or a
click outside it (a menu opened from inside it doesn't count). Picking a
tab inside the look keeps it a look; opening a file from it ends it. Dragging
the strip leftwards pulls the side back open at that width.
*Show the right side on hover* (Settings) turns the 300ms hover off; a click
still works.

**Ways in.** Each opens the right side on its tab, or folds it if that tab is
already in front — the toggles these used to be:

| | Opens |
|---|---|
| ◨ at the strip's right end, ⌘J | the side as it was (filled icon: open; hollow: folded) |
| ⌘I | Details |
| the Recap line in the strip | Recap |
| the Transcript button | Transcript |
| a topic's turn range in Recap | Transcript at that turn (opens; never folds) |
| a `tmt ask` row under a session in the sidebar | Details |

The title bar's ◨ (which opened the Inspector), the Files edge strip and its
pin are gone: the session strip's toggle and the folded edge replace them.

## Focus mode

⌘⇧F. Hides the title bar, the sidebar and the right side; the session tab strip
stays, without its trailing controls, because it is what still says which session
you are in. Escape leaves (unless the
terminal has focus, where Escape belongs to Claude Code as an interrupt).

What's left is the session's identity and its terminal, which is the point.

## What this replaced

Before v0.25 the same list of sessions appeared in three persistent places at once:
a project icon rail, the sidebar list, and a tab strip above every pane. Opening a
session put it in a *fourth*. See [panes.md](panes.md) for the pane grid that went
with it, and [../design.md](../design.md) for the rule it broke.
