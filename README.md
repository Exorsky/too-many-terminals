<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" alt="Too Many Terminals icon">

# Too Many Terminals

**Every agent. Every shell. One window.**

All your Claude Code and Qwen Code sessions in one place: see which ones are working,
which are done and which are waiting on you.

**Runs on your Windows, Mac or Linux.**

[**Download**](https://github.com/Exorsky/too-many-terminals/releases/latest) ·
[Features](#features) ·
[Docs](docs/)

</div>

https://github.com/user-attachments/assets/befe53b0-17e4-4eec-9fe7-8c3484d78875

## Multi-model orchestration, led by Claude

Give Claude one task. It splits the work and hands each part to the model you choose: Claude on
your plan, DeepSeek or Nano Banana via API, or Qwen running locally for free. You watch the
helpers work, and get one answer back.

https://github.com/user-attachments/assets/95817e11-9213-4bef-96ec-14bb0c3a8f39

## Every session, at a glance

The sidebar shows what each session is doing: working, done, or waiting for your permission.
Answer it on the spot, and keep the terminal, a shell and the transcript side by side.

https://github.com/user-attachments/assets/c271c379-986c-40dd-bd29-c5e82e33b1a8

## You already did this. Find it.

Search all your Claude sessions by a word you remember, then resume right where you left off.
Or just ask Claude how you solved it last time.

https://github.com/user-attachments/assets/d8258d35-ee8c-44ec-ba6b-69a9bd0b2370

## Why

Working with [Claude Code](https://claude.com/claude-code) or
[Qwen Code](https://github.com/QwenLM/qwen-code) usually means juggling a pile of terminal
windows: one per project, one per session, and no easy way to tell which one is waiting on
you. Too Many Terminals puts them all in one window. Agent sessions and your own shells sit
side by side, each with a live status, so you know where you're needed without checking
every tab.

Built with Tauri 2, so the builds are small native binaries (about 10–25 MB) for
Windows, macOS and Linux.

## Download

Get the latest build from [**Releases**](https://github.com/Exorsky/too-many-terminals/releases/latest).

| Platform | File |
|---|---|
| Windows (x64) | `Too.Many.Terminals_<version>_x64-setup.exe` |
| macOS (Apple silicon) | `Too.Many.Terminals_<version>_aarch64.dmg` |
| macOS (Intel) | `Too.Many.Terminals_<version>_x64.dmg` |
| Linux | `.AppImage` or `.deb` |

You need [Claude Code](https://claude.com/claude-code) or
[Qwen Code](https://github.com/QwenLM/qwen-code) installed for the agent sessions. Native
shells work without either.

## Features

### Know who's waiting
- **Sessions with a live status.** Each session is a row with a status dot (idle, working,
  waiting on you) and its age. The list is grouped into Now, Today, Yesterday, This week and
  Earlier, and the project rail down the left edge picks which project you're looking at.
- **Desktop notifications** when an unfocused session finishes or needs your input.
- **Tabs name themselves** from your first message and show what the agent is doing right now.

### Claude, Qwen and your shells
- **Pick the agent per session.** New Session asks Claude or Qwen. A Qwen session gets the
  same live status, "what it's doing" caption, notifications and auto-naming, and you choose
  its server from the ones in your `~/.qwen/settings.json` — one that isn't answering can't
  be picked. Once a Qwen session exists, a small **C** or **Q** tags every session in the
  list and in the command palette.
- **A session is one row of tabs:** Claude, Transcript, Shell, Changes, Files, Recap and
  Details. Drag them to any side of each other to see several at once. The session's
  native shells split inside the Shell tab:
  PowerShell or CMD on Windows, Zsh or Bash on macOS, Bash, Zsh or Fish on Linux.
- **Read a session like a document.** The transcript renders beside the live terminal and
  follows along as the agent answers. It has Markdown with mermaid diagrams, a find bar and
  copy buttons.
- **An own branch per session.** For a project session, tick **Own branch** and it runs in a
  git worktree of its own on a `tmt/…` branch, so two agents in one project don't edit the
  same files. Closing the session removes the worktree — and asks first if it holds work.
- **Agents can use the app.** Ask a session "what's waiting for me?" or "put that in my
  To-Dos": through the `tmt` command it lists your sessions, reads where they stand and
  keeps your To-Do list. It can't complete a To-Do or write to a session it didn't open.
- **Other models through OpenRouter.** Add a key and pick models in Settings › Providers.
  An agent can call one with `tmt ask` (Claude asks for a picture, DeepSeek reviews a diff)
  within a daily limit, asking you first if you want; the call shows under its session.
  Models that use tools run whole sessions too, started by you or by an agent
  (`tmt start --agent qwen --model <id>`), on the cheapest or fastest provider if you like.
- **Agents can start each other.** From inside a session, `tmt start --agent qwen` opens
  a session in the same project and hands it your task; `wait` and `read` bring back its
  answer, `send` hands it a follow-up. The new session is listed under the one that started
  it, so you see who delegated what.

### Every path is clickable
- **Peek inside a file.** Hover any path in the terminal or the transcript to preview it as
  text, an image or a folder listing.
- **Jump to it.** Open the file in a tab or an app, show it in your file manager, or copy the
  path. A built-in file explorer and editor stay in step with what your sessions write.
- **Git at a glance.** Each session shows its branch and dirty state, and a Changes panel
  has diffs and a branch graph.

### Jira, built in
- **Issue keys are links everywhere.** A key like `PROJ-4821` links in session names,
  the title bar, terminal output and transcripts. Hover it for a card with
  the status, assignee, priority, dates and the sessions that already mention it.
- **My issues.** Your open issues, grouped In progress and To do, with a marker when someone
  else wrote the latest comment.
- **Start a session from a ticket.** Its first prompt comes from a template you set per
  project key (`{key}`, `{summary}`, `{url}`). If a session for that ticket is already open,
  the app offers it instead.
- **Light on your Jira.** Read-only, no polling: one request when a card opens, cached for
  ten minutes, and it backs off when Jira rate-limits.
- **Setup:** Settings › Integrations › Jira. Add the server URL, your project keys and the
  name of the environment variable holding a personal access token. The app finds the token
  in its environment, the macOS Keychain item `claude-env` or `~/.claude/settings.json`, and
  never stores it. Works with Jira Server and Data Center; Jira Cloud isn't supported yet.

### Know your limits
- **Usage meter.** The official 5-hour and 7-day rate-limit windows sit in the title bar,
  with reset countdowns.
- **Token dashboard on Home.** Tokens, cache hit rate, consumption per project and daily
  activity, all built from your own session history. Click a session to open it.

### Find and resume any session
- **History.** Full-text search across past Claude Code sessions in every open folder.
  Resume any of them with one click.
- **Export or import a session** as a single file, or hand it to the Claude Code extension
  in VS Code mid-conversation.

### And more
- **To-Do** list that can hand work to Claude.
- **`.env` loading.** A folder's `.env` reaches the session at spawn, so secrets never get
  pasted into the conversation.
- **Auto-sleep.** An idle, off-screen session's process stops and resumes when you return,
  and **Sleep** in the session menu does it at once.
- **Command palette.** `Ctrl+Shift+P` jumps to any open terminal.
- **Workspace persistence.** Your folders and tabs come back on the next launch.
- **Themes.** The Charcoal Orange default plus 15 popular presets (light ones included), a
  theme editor, and import from Windows Terminal, Ghostty, kitty or Alacritty.

## Development

```sh
pnpm install
pnpm tauri dev
```

Tests: `pnpm test` (frontend) · `pnpm test:rust` (backend).
Release build: `pnpm tauri build`.

Docs live in [docs/](docs/). Start with [architecture](docs/architecture.md); each feature
has its own page under [docs/features](docs/features/). Changes are listed in the
[changelog](CHANGELOG.md).
