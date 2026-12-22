# File explorer

A file browser and editor for the session on screen: its **Files** tab, next to
**Changes** ([git.md](git.md)). Browse the session's folder, open a file, and edit
it in place.

## Where it lives

`SessionFiles` (`SessionReading.tsx`) puts the tree and search
(`FileExplorerPanel`, scoped to the session's own folder, `tab.cwd`) beside the
open files, with a seam between them; when the tab is narrower than 640px the tree
sits above. With nothing open the tree has the whole tab. Open files have a small
strip of their own, each with an × (or middle-click). They all stay mounted, so an
unsaved edit survives a look at another file or another tab, but not going to
another session or closing the file.

A file opened from elsewhere (a path in the terminal, a changed file) brings Files
up beside Claude when Claude is on screen. See
[session-workspace.md](session-workspace.md#the-tabs).

It used to be a panel at the window's right edge that could be hidden, peeked at
or pinned.

## Keeping up with the disk

A file open in a tab is usually a file the session beside it is busy
rewriting, so **both the tree and the open file re-read themselves while they
are on screen** — no more closing a tab and opening it again to see a change.

- **The tree.** An expanded directory keeps re-listing (`FileTree`); a listing
  that comes back identical is discarded rather than handed to React, so an
  unchanged folder never re-renders its subtree. Collapsed directories poll
  nothing.
- **The open file.** The visible file tab re-reads its own path (`FileViewer`)
  and swaps the text into CodeMirror through `EditorHandle.replaceText`, which
  keeps the scroll position and clamps the caret instead of dropping it, and
  doesn't report the change back as an edit.

Both go through `usePollWhileFocused` (`src/lib/use-poll.ts`), which owns the
one rule they share: **nothing polls while the window is unfocused.**

**Unsaved edits always win.** If the file changes on disk while the tab is
dirty, nothing is overwritten — the header says *"Changed on disk, and you have
unsaved edits"* and offers **Load the file**, or Ctrl+S to keep yours.

### Why polling and not a watcher

`usePollWhileFocused` carries a `ponytail:` note saying as much. A `notify`
watcher means a recursive watch per project plus ignore rules for
`node_modules`/`.git`/`target` plus a debounce, all to learn about changes the
UI mostly isn't showing. Re-reading what *is* on screen costs one directory
listing per expanded folder and one read of one already size-capped text file,
every two seconds, only while you're looking. The watcher earns its keep the
day Files has to react to something it isn't already displaying.

## Behavior

- **Show in Finder** (Explorer on Windows, "file manager" on Linux): right-click
  any file or folder in the tree. It opens the folder that holds the item with
  the item selected — reveal rather than open, so a file and a folder behave the
  same and you land on *where it is*. `ipc.revealInFileManager`, the opener
  plugin's `revealItemInDir`, allowed by `opener:default`.
- **Tree.** One lazily-loaded tree for the session's folder. A directory fetches
  its own children (`list_dir`) the first time it's expanded — opening a
  project with a large `node_modules` never walks it up front. Collapsing a
  directory drops its cached listing, so the next expand re-fetches instead of
  showing a stale snapshot — the way to pick up a file that appeared on disk
  (e.g. written by a running Claude session) without reopening the whole panel.
  Everything starts collapsed, including the project root row itself —
  nothing auto-expands.
- **Find files.** Typing in the search box switches the panel to a flat,
  breadth-first filename search across the session's folder (`src/lib/file-search.ts`),
  skipping the usual noisy directories (`node_modules`, `.git`, `dist`, …) and
  capped at 4000 scanned entries / 200 matches so a huge or pathological tree
  can't hang the UI. This is a filename search, not a content search — there's
  no index, just bounded `list_dir` calls.
- **Opening a file.** Clicking a file (in the tree or in search results) opens
  it as a tab of `kind: 'file'` — the same `Tab`/`tabsReducer` every Claude and
  shell tab uses, just with `path`/`dirty` fields and no pty behind it. Clicking
  a file that's already open reuses that tab instead of duplicating it.
- **Editing.** Every open file tab gets its own `FileViewer`/`Editor`
  (CodeMirror 6) instance that stays mounted the whole time the tab is open —
  hidden via `display:none` when it isn't the active tab, exactly like
  `Terminal.tsx` does for xterm. Switching tabs never re-fetches from disk or
  drops in-progress edits; undo history and cursor position survive a tab
  switch too. Language highlighting is auto-detected from the filename via
  `@codemirror/language-data`, loaded on demand.
- **Saving.** **Ctrl/Cmd+S** while the editor is focused, or the same chord
  fires from CodeMirror's own keymap (`Prec.highest`, so it isn't shadowed by
  the browser's save-page binding). Writes through `write_file`, which refuses
  to write outside the project folder the file was opened from — the one path
  in the app that overwrites arbitrary files, so that boundary is enforced on
  the Rust side, not trusted to the UI. A small header strip above the editor
  shows *Saved* / *Unsaved changes* / a save error.
- **Closing a dirty tab** (the `×`, or removing its project folder) asks for
  confirmation via `window.confirm` before discarding the edit — the one
  confirmation dialog in the app, reserved for the one action that can silently
  lose typed work.
- **Markdown** (`.md`/`.mdx`) gets a small Source/Preview toggle in the header
  strip (or **Ctrl/Cmd+Shift+V**), refreshed ~300ms after you stop typing.
  Preview renders through the same `Markdown.tsx` component the session reader
  uses — where a link to another file **opens that file as a tab** instead of
  sending you back to the tree, `#anchors` jump within the document, and
  `mermaid` fences draw. The half you were last on is remembered across tabs
  and restarts, the preview stays mounted so switching back keeps your place,
  and Ctrl/Cmd+F searches it. See
  [markdown-preview.md](markdown-preview.md).
- Files over 4 MB or that aren't valid UTF-8 are refused (read *and* write)
  with a message instead of being opened.
- **Width**: drag the seam between the tree and the open file.

## Files

- `src-tauri/src/files.rs` (+ tests) — `list_dir` (one level, folders first,
  case-insensitive), `read_text` (size/UTF-8 guarded), and `write_text`
  (canonicalizes both sides and checks containment so `../` or a symlink can't
  escape the open project folder). Plain Rust, no Tauri types.
- `src-tauri/src/commands.rs` — thin `list_dir` / `read_file` / `write_file` adapters.
- `src/lib/ipc.ts` — `DirEntry`, `listDir`, `readFile`, `writeFile`.
- `src/lib/file-search.ts` (+ test) — the bounded breadth-first filename search.
- `src/components/FileTree.tsx` (+ test) — the recursive, lazily-loaded tree node.
- `src/lib/session-view.ts` (+ test) — which files a session has open.
- `src/components/FileExplorerPanel.tsx` (+ test) — the Files tab's body: search
  box, and the folder's tree or search results.
- `src/components/SessionReading.tsx` — the tree beside the open files, and Changes
  beside a diff.
- `src/components/Editor.tsx` (+ test) — the CodeMirror 6 instance: creates once
  per `path`, exposes an imperative `save()` handle, Ctrl+S keymap, async
  language loading.
- `src/components/FileViewer.tsx` (+ test) — one per open file tab: load, dirty/
  save state, the Source/Preview toggle, the preview's find bar and link →
  open-a-tab wiring, hides via `display:none` when inactive.
- `src/lib/paths.ts` (+ test) — resolving a preview link's target against the
  file it was written in; see [markdown-preview.md](markdown-preview.md).
- `src/components/PaneFile.tsx` — one open file, as the `Tab` that `FileViewer` takes.

## Scope / follow-ups

Deliberately left out — see the design notes for why each was cut:

- **Persistence.** Open files don't survive a restart, or an unsaved edit a
  switch to another session.
- **File watching.** No live reload while a file tab is open; re-open the tab
  to see external changes.
- **File creation/deletion/rename from the explorer.** Only edits existing
  files opened from the tree or search.
- **Content search, git status letters, tabs-within-the-explorer.** All
  plausible Orca-style additions; none were needed to browse, read, and edit a
  project's files, so none were built.
