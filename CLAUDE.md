# Too Many Terminals

Lightweight cross-platform (Windows/Linux/macOS) desktop terminal for Claude Code.
Tauri 2 (Rust backend + system webview) + React 19 + Tailwind v4 + xterm.js.

## Documentation

Feature and architecture docs live in `docs/` — **keep them updated when features change**:

- [docs/architecture.md](docs/architecture.md) — process model, IPC design, module boundaries
- [docs/design.md](docs/design.md) — visual/interaction design system: color and type
  vocabulary, shape rules, the status vocabulary, and when to reach for a tab strip vs. a
  left rail vs. a menu vs. a context menu
- [docs/features/terminals.md](docs/features/terminals.md) — sidebar (folders, pinning, drag-reorder), tabs, PTY spawning per OS
- [docs/features/panes.md](docs/features/panes.md) — the split-pane grid's history; panes now live inside each session tab (see session-workspace.md)
- [docs/features/session-workspace.md](docs/features/session-workspace.md) — session tabs that own their splits, the right side (Transcript/Changes/Files/Recap/Details), shortcuts, focus mode
- [docs/features/file-explorer.md](docs/features/file-explorer.md) — file tree + CodeMirror editor, the right side's Files tab
- [docs/features/markdown-preview.md](docs/features/markdown-preview.md) — the shared Markdown renderer: file-opening links, anchors, mermaid diagrams
- [docs/features/home-screen.md](docs/features/home-screen.md) — idle Home: a metrics dashboard built from your session history
- [docs/features/attention-inbox.md](docs/features/attention-inbox.md) — the session ledger: live counts that filter the list (waiting / running / just finished / pinned)
- [docs/features/jira-links.md](docs/features/jira-links.md) — Jira issue keys as links + hover cards in names, terminals and transcripts; My issues
- [docs/features/path-links.md](docs/features/path-links.md) — file/folder paths in terminals and transcripts as links + hover cards with a preview
- [docs/features/git.md](docs/features/git.md) — read-only git: branch on rows and breadcrumb, file-tree marks, the Changes panel (session changes, branch graph, diffs)
- [docs/features/command-palette.md](docs/features/command-palette.md) — Ctrl+Shift+P fuzzy jump to any open terminal
- [docs/features/session-activity.md](docs/features/session-activity.md) — what a session wrote outside the machine (badge + inspector Activity), what a waiting session asks, tokens per session
- [docs/features/notifications.md](docs/features/notifications.md) — desktop notifications when an unfocused session needs you
- [docs/features/session-history.md](docs/features/session-history.md) — past-session browsing/resume
- [docs/features/vscode-handoff.md](docs/features/vscode-handoff.md) — hand a live session off to the VS Code Claude Code extension
- [docs/features/session-transfer.md](docs/features/session-transfer.md) — export/import a session to hand a shift to another machine
- [docs/features/recap.md](docs/features/recap.md) — the Recap line in the session strip and the right side's Recap tab: what a session did, where it stands, its topics
- [docs/features/session-reader.md](docs/features/session-reader.md) — reading a past session as rendered Markdown
- [docs/features/usage-meter.md](docs/features/usage-meter.md) — official 5h/7d rate-limit percentages
- [docs/features/workspace-persistence.md](docs/features/workspace-persistence.md) — restoring folder/tabs across restarts
- [docs/features/tab-status-and-naming.md](docs/features/tab-status-and-naming.md) — Claude Code hooks: live status + auto-naming
- [docs/features/qwen.md](docs/features/qwen.md) — Qwen Code sessions beside Claude (server picker, agent tag) and own-branch worktrees
- [docs/features/agent-control.md](docs/features/agent-control.md) — agents use the app through `tmt`: sessions, recaps, To-Dos, and what they may not do
- [docs/features/providers.md](docs/features/providers.md) — OpenRouter models: the key in the OS's store, `tmt ask`/`tmt models`, daily limit, approval modes
- [docs/features/env-loading.md](docs/features/env-loading.md) — a folder's `.env` handed to the session at spawn
- [docs/features/settings.md](docs/features/settings.md) — Settings view (grouped left rail: General / Claude Code / Integrations, one page and switch per integration)
- [docs/features/themes.md](docs/features/themes.md) — theme presets + custom theme editor
- [docs/development.md](docs/development.md) — dev/test/build commands, release process

## Commands

- `pnpm tauri dev` — run the app in dev mode
- `pnpm test` — frontend tests (vitest)
- `pnpm test:rust` — Rust tests (cargo test)
- `pnpm tauri build` — release bundles

## Conventions

- **Branches:** `main` holds released code only. New work branches off the open `release/X.Y` (currently `release/0.38`, check `git branch -r --list 'origin/release/*'`) and merges back into it with `--no-ff`; never branch off or commit to `main`. Several updates ship together: the release is cut on `release/X.Y`, merged into `main` and tagged there. See [docs/development.md](docs/development.md#branches-features-gather-in-a-release-branch).
- **Conventional commits** (`feat:`, `fix:`, `docs:`, `test:`, `chore:`, `build:`); scope by area (`pty`, `ui`, `tabs`, `history`, `usage`).
- **SemVer** `Major.Minor.Patch`. The version source of truth is `src-tauri/tauri.conf.json`; keep `package.json` and `src-tauri/Cargo.toml` in sync when bumping (see docs/development.md).
- **`CHANGELOG.md`** — every user-facing `feat`/`fix` gets a line under `## [Unreleased]` (Added/Changed/Fixed) when it's committed, not deferred to release time. Cutting a release retitles `[Unreleased]` to the new version + date and opens a fresh empty `[Unreleased]` above it — never skip this step when bumping the version.
- All frontend↔backend calls go through `src/lib/ipc.ts` — never import `@tauri-apps/api` elsewhere. Tests mock this one module.
- Rust modules keep Tauri types out of core logic (`pty.rs`, `session_history.rs`, `session_usage.rs`, `shell.rs` are plain Rust; `commands.rs` is the thin Tauri adapter) so they stay unit-testable.
- New features need tests (vitest for frontend logic/components, cargo test for Rust) and a doc page under `docs/features/`.
- **New features land in Settings too**: a switch to turn the feature off and its options (which model, when it shows…), on the Settings page where it belongs (see [docs/features/settings.md](docs/features/settings.md)). A feature with nothing to configure still gets its on/off switch.
