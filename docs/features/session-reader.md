# Session reader

Reads a Claude Code session as a rendered document instead of resuming it in a
terminal. Two surfaces, one shared body (`TranscriptDocument`):

1. **Beside the terminal, in the right side's Transcript tab** (primary).
   Every session's [right side](session-workspace.md#the-right-side) has a
   **Transcript** tab (`TranscriptView` in `RightSide.tsx`); the
   **Transcript** button at the end of the session tab strip
   ([`SessionControls`](#session-controls)) opens the right side on it, and
   folds it again if it is already there. The terminal never gives way to the
   transcript any more: before H2 step 1 the button swapped the pane for the
   transcript (Preview) and a Split menu item put them side by side, with its
   own seam. Now the transcript is always the right side's view, at the right
   side's width. Readable for a Claude session once its session id is known
   (`tab.resumeSessionId`, set for resumed sessions and learned via
   `claude-session-resolved` for fresh ones); before that the tab says there is
   no transcript yet.

   The markdown pane (`MarkdownPane`) owns its own header — turn count,
   Rendered/Raw, Copy all, Refresh — since those controls only ever act on it;
   there's no separate bar carrying them. It **opens scrolled to the bottom** and
   **live-follows** the session: while it's on screen it re-reads the transcript
   every `LIVE_FOLLOW_MS`, so new turns appear as Claude answers — including
   plain-text replies, which never flip the tab to `working`. A re-read that
   returns identical content is skipped (`useTranscript` fingerprints it), so a
   quiet session doesn't re-render or flash; and re-reads keep the current turns
   visible instead of blanking to a loading state. It only tails the bottom while
   you're already there — scroll up to read history and it stays put until you
   return to the end. It reads only while its tab is on screen; the terminal
   beside it stays a live process, as it always is on screen.
2. **Full-pane overlay, via Session History** (`SessionReader`). A
   [history](session-history.md) row's `▤` action, or `Space`, opens a past
   session as an overlay with its own toolbar.

Read-only and offline; both parse the same `~/.claude/projects/<enc>/<id>.jsonl`
transcript the CLI writes. For a live session the read is a snapshot — **Refresh**
re-reads the still-growing file.

## Session controls

`SessionControls` sits in the session tab strip's `trailing` slot (not a second
row — the tab strip is the only place a tab's identity needs to show; see
[docs/design.md](../design.md)):

- **Split** (dropdown) — shells only now: *Shell to the right* / *Shell below*.
- **Transcript** (`FileText` icon + label) — opens the right side on its
  Transcript tab, pressed while that tab is on screen. Shown for a readable
  Claude session while *Settings › Interface › Transcript button*
  (`showMarkdownToggle`) is on; the tab itself is always there.
- **◨ Right side** — folds or restores the right side (⌘J; Ctrl+Shift+J on
  Windows/Linux). Filled while open, hollow while folded.

Rendered/Raw (`mdView`) is a single window-level preference, not per session:
it's "how I like to look at things" rather than session state.

## What it shows

- **Turns** in order down a left thread gutter (round node = Claude, square =
  you), with the role header shown only when the speaker changes.
- **Claude replies** rendered as Markdown — headings, fenced code (monospace,
  language-labelled), nested/checkbox lists, bold, italic, inline code, links
  (incl. bare URLs), pipe tables, horizontal rules — in a proportional reading
  face, deliberately unlike the monospace terminal.
- **Your messages** kept as quiet monospace blocks (they were typed input).
- **Tool calls** render as a labelled chip: tool name + its key argument (the
  file read, command run, pattern searched). A multi-line command keeps its line
  breaks and wraps instead of being clipped to one line, so it reads like code.
  Tool *results*, thinking, and images are dropped by the parser to keep the read
  clean.

## Controls

- **Rendered ⇄ Raw** segmented toggle — Raw shows the whole conversation as
  Markdown source (`## You` / `## Claude`, tool chips as `>` blockquotes),
  selectable and copyable as-is.
- **Copy on hover** — each Claude reply shows a Copy button on hover that copies
  just that turn as Markdown. **Copy all** copies the whole document. **Refresh**
  re-reads the transcript (useful for a live session).
- In-place, these controls live in `MarkdownPane`'s own header; the overlay adds
  **Resume** (opens a live Claude tab) and **Esc** / ✕ to close.
- **Find** — `Ctrl`/`Cmd`+`F` opens a find bar (`FindBar`) scoped to the reader's
  scroll pane. Every match is highlighted (CSS Custom Highlight API), the active
  one accented, with an `n/total` count; Enter = next, Shift+Enter = previous,
  Esc closes, and the current match scrolls into view. Matching is
  case-insensitive and per-text-node — a phrase split across inline tags won't
  hit (`ponytail:` in `FindBar.tsx`). Where the Highlight API is unavailable
  (older WebKitGTK) the count and scroll-to still work; only the paint drops out.

## Parsing rules (`read_transcript`)

Per JSONL line: only `type: "user" | "assistant"` are turns. `message.content`
is normalized (string, or an array of `text` / `tool_use` blocks) into
`TranscriptBlock::{Text, Tool}`. Synthetic user text (slash-command echoes, hook
caveats — same `looks_synthetic` rule as the preview) is skipped, as are
tool-result-only user lines. Empty turns are dropped; malformed lines are
skipped rather than failing the whole read. A tool block's `detail` is its key
argument with intra-line whitespace collapsed but **line breaks kept** (blank
lines dropped), capped at `TOOL_DETAIL_MAX_CHARS`, so multi-line commands stay
readable. Session ids are validated (`[A-Za-z0-9_-]+`) before touching the
filesystem, and turns are capped at `TRANSCRIPT_MAX_TURNS` as a guard.

## Files

- `src-tauri/src/session_history.rs` — `read_transcript`, `message_blocks`,
  `summarize_tool_input`, `TranscriptTurn`/`TranscriptBlock` (+ unit tests).
  Command adapter in `commands.rs` (`read_transcript`), registered in `lib.rs`.
- `src/lib/transcript.ts` (+ tests) — turns → Markdown for Raw view and copy.
- `src/lib/use-transcript.ts` — the fetch/reload hook, shared by both surfaces.
- `src/components/TranscriptDocument.tsx` — the shared rendered/raw reading body.
- `src/components/MarkdownPane.tsx` (+ tests) — the scrolling pane in the
  right side's Transcript tab; owns the open-at-bottom behaviour and its own header
  (turn count, Rendered/Raw, Copy all, Refresh).
- `src/components/FindBar.tsx` (+ tests) — Ctrl/Cmd+F find bar mounted in both
  readers.
- `src/components/TranscriptStates.tsx` — shared loading/error/empty placeholders.
- `src/components/Markdown.tsx` (+ tests) — Markdown → React elements
  (`react-markdown` + `remark-gfm`); see [markdown-preview.md](markdown-preview.md).
- `src/components/CodeBlock.tsx`, `src/components/Mermaid.tsx` — fenced code and
  `mermaid` diagrams.
- `src/components/CopyButton.tsx` — copy-with-feedback button.
- `src/components/RightSide.tsx` (+ tests) — `TranscriptView`: the reading and
  live-follow behind the Transcript tab.
- `src/components/SessionControls.tsx` (+ tests) — the Transcript button, the
  Split menu and the right side's toggle.
- `src/components/SessionReader.tsx` (+ tests) — the History overlay reader.
- Triggers in `SessionHistoryPanel.tsx` (history rows) and `SessionControls`.
  Wired in `App.tsx`: `mdView` and `goTo` state, the right side's
  `showRight('transcript')`, `readerTarget` (overlay).

## Follow-ups

- Export to a `.md` file (currently copy-only).
- Optional expandable tool results / thinking, off by default.
- Promote the reader to a real non-terminal tab so it survives tab switches and
  workspace restore.
