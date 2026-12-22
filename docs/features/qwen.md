# Qwen Code sessions and own branches

A session can run [Qwen Code](https://github.com/QwenLM/qwen-code) instead of
Claude Code, and a project session can run in a git worktree of its own. Both
serve the same goal: Claude and Qwen working in one project, and you can see
at a glance which one is doing what.

## One session, one agent

A session runs one agent for its whole life. Switching agents mid-session
isn't offered, and neither is a single session holding two agents side by
side. Both would muddle the one thing the row is for: what state *this*
process is in. T3 Code (one provider per thread) and Orca (one agent per
worktree) took the same line. To put two agents on one project, open two
sessions.

## The model

`Tab.kind === 'claude'` means "an agent's terminal". `Tab.agent` says which
agent: `'qwen'`, or absent for Claude. Absent rather than `'claude'` means no
saved workspace needs migrating, and a Claude tab saves exactly what it always
did. `agentOf(tab)` (`lib/sessions.ts`) is the one reader of the field.

| Field | Set for | Meaning |
|---|---|---|
| `agent` | Qwen sessions | `'qwen'`; absent is Claude |
| `model` | Qwen sessions | the server, as `qwen --model` takes it |
| `worktree` | own-branch sessions | `{ path, branch }`; `cwd` is then `path`, and `projectDir` is the project it was made from |

Rust's `SavedTab` passes every field it doesn't know through untouched
(`#[serde(flatten)] extra`), so these three, and anything added later, are
frontend-only.

## Spawning

`pty_spawn` takes `agent`, `model` and `env_dir`. For Qwen it runs
`qwen [--model <id>] [--resume <id>]` through the same `cmd.exe /c` wrapping
as `claude` (`claude.rs::cli_command`, `qwen_flags`). It doesn't start the
transcript poll, which is Claude's alone: Qwen reports its session id in
SessionStart, and that is all `--resume` needs.

`MSYSTEM` is removed from a Qwen session's environment. When it is set (the
app was started from Git Bash), Qwen runs hooks and shell commands through the
first `bash.exe` on PATH, which is often WSL's in System32; that one can't run
the hook exe, and every hook then fails without a word. Without `MSYSTEM` Qwen
uses `cmd.exe`, as it does when the app starts from the Start menu.

A Qwen session an agent opened (`tmt start`, so it has a parent) runs without
Qwen's memory subagents: after every answer they read and write its memory
for minutes, holding a local server's one slot, and their tool calls make the
finished session look busy again. The session gets
`QWEN_CODE_SYSTEM_DEFAULTS_PATH` → `~/.tmt/qwen-worker-defaults.json`
(`memory.enableManagedAutoMemory` and `enableManagedAutoDream` off). Those
are system *defaults*, below the user's own settings, and nothing else is
touched: Qwen sessions you open, in the app or outside it, keep their memory.

Through `cmd.exe` the hook command can't quote the exe: Qwen runs it as
`cmd /d /s /c <command>` via Node, which escapes the quotes as `\"`, and cmd
then finds no such program. So Qwen's hooks name the exe unquoted, by its
short 8.3 path when the real one has a space (`hooks::qwen_exe_path`,
`build_qwen_hook_command`).

A session opened in the background has no xterm yet, and the ConPTY (made with
INHERIT_CURSOR) waits for an answer to its cursor query before it starts the
program. `terminalCache.writeToTerminal` answers it for such a session and
drops the query from the buffer, so xterm doesn't answer it again later.
Until it's opened, its output waits in that buffer, which keeps only the
newest 1 MiB (`PENDING_CAP`): the agent's TUI keeps redrawing, and it
redraws the screen once the session is shown.

## Hooks

Qwen Code has the same hook events under the same names as Claude Code, the
same entry shape (`matcher` / `hooks[]` / `command`) and the same stdin
fields. The hook client (`hooks::run_hook_client`) and the pipe server are
therefore shared, StopFailure included: a turn that ends on an API error
(Basalt's "RAM low … request stopped", after Qwen's three retries) fires it
instead of Stop, and the row turns to waiting on you with the error, rather
than looking busy or idle with nothing to show why. Three things differ:

- **Where the hooks live.** Qwen runs a project's own hooks only in a trusted
  folder, while the user's settings apply everywhere. So
  `hooks::install_qwen_hooks` merges our entries into `~/.qwen/settings.json`
  once per launch (`lib.rs` setup), not into each project. The file is the
  user's own: if it doesn't parse, it is left alone rather than replaced; key
  order is kept (`serde_json`'s `preserve_order`); nothing is created when
  `~/.qwen` doesn't exist. These hooks fire for every `qwen` run, including
  ones outside this app. The hook client finds no `TOO_MANY_TERMINALS_TAB_ID`
  there and exits at once.
- **Notifications.** Both agents tag a Notification with `notification_type`.
  Only `permission_prompt` and `elicitation_dialog` mean "waiting on you". Qwen
  sends `auth_success` on every start, which would otherwise have flagged every
  new Qwen session as waiting (`hooks::asks_for_input`).
- **Tool names.** `tool_summary` reads Qwen's `read_file`, `edit`,
  `write_file`, `run_shell_command`, `grep_search`… like their Claude
  counterparts, and unwraps Qwen's `tool_call` wrapper to the tool it calls.
  `activity::write_label` treats `run_shell_command` like Bash, so writes
  outside the machine are counted for Qwen too.

Checked against Qwen Code 0.29.9 before writing any of this: hooks inherit
the pty's environment, so the tab id reaches them, and `--session-id`,
SessionStart's `session_id` and the transcript name all agree.

Auto-naming stays on Claude's Haiku (`namer.rs`) for both agents: it only
needs the first prompt's text.

## Picking a model

New Session has one **Model** list: Claude, then every model the user set up
for Qwen Code. Nothing in it is about Qwen in particular: Qwen Code is the
harness that drives any OpenAI-compatible model, so a local server, OpenRouter
or any other provider shows up once it's an entry in `modelProviders.openai[]`
(`baseUrl`, `envKey` naming the key's variable, `id` as the provider names the
model). OpenRouter's `/models` answers without a key, so it shows as up.

The app keeps no list of models. `qwen.rs` reads `modelProviders.openai[]`
from `~/.qwen/settings.json` and asks each server `GET <baseUrl>/models` with a
2s timeout, all at once. That route exists on every OpenAI-compatible server,
so no server-specific health check is needed. New Session asks on every
opening, in the background, and lists Claude at once. One that's down shows
"not answering" and can't be picked. The app never starts a server
itself: each one takes the whole GPU.

When the last pick was one of these models, the preselected one is that model
if it answers, else Qwen's own `model.name`, else the first that answers
(`pickModel`); with none answering, Claude. The last agent and
server are kept in `localStorage`, so ⌘N starts the agent you last picked.

Availability is plain text, not a colour: green, yellow and orange belong to a
session's status (see [design.md](../design.md#status-vocabulary)).

## Seeing who's who

`AgentTag` is a letter in a 1px frame, in `dim` grey: **C** or **Q**. It's
shape rather than colour because Claude's brand orange reads as the
`attention` status, and the status dot beside it already owns colour.

- **Sidebar rows and the command palette** tag every agent session, but only
  once a Qwen session exists. A Claude-only list looks as it always did.
- **The title bar and Project Home** tag Qwen sessions.
- **Its tab** (where Claude's says Claude) names the model ("Basalt", "openai/gpt-5"), not the CLI
  (`agentLabel`).
- **Notifications** read "<model> · <name>", because they're read away from the app.
- **The inspector** has Agent (with the server's short name, the part of its
  label in parentheses) and Branch.
- **The palette** matches "qwen" and "claude".

The ledger counts per agent from the original proposal were dropped: the
ledger itself was removed in v0.25 for showing one fact three times (see
[attention-inbox.md](attention-inbox.md)).

## Own branch

New Session's **Own branch** checkbox, for a project session: the app runs
`git worktree add -b tmt/<slug> ~/.tmt/worktrees/<repo>/<slug>` from the
project's HEAD (`worktree.rs`) and starts the agent there. The app does it
rather than the agents' own worktree flags, so Claude and Qwen behave the same
and neither CLI asks about it on exit. The worktree is outside the repo, so
`.gitignore` never needs it. A taken slug gets `-2`, `-3`… rather than
reusing someone else's work.

- **On by default** when another agent session is already live in that
  project. Two sessions in one folder is exactly when agents edit the same
  files.
- **Only in a git repo.** A project folder outside any repo (the existing git
  status says so) doesn't show the checkbox, the same as the Inbox. `worktree.rs`
  refuses it too, before git runs, so `tmt start --branch` there gets
  "<folder> is not a git repository" rather than git's own message.
- **`.env`** is read from the project (`env_dir`), because a worktree has none
  of its own (it's git-ignored). Installed dependencies (`node_modules`…)
  aren't copied: the agent installs them.
- **The branch** shows on the row and in the inspector through the existing git
  status, which reads `cwd`.
- **Closing** the session (not archiving: an archived session is still
  resumable, and resuming needs its folder) removes the worktree and its
  branch. If it holds uncommitted changes or commits no other branch has,
  you're asked first, and "keep" leaves both for you to merge.
  `has_work` runs `rev-list <branch> --not --exclude=<branch> --branches`.

Known limits:

- A project that is a subfolder of a repo gets a worktree of the whole repo,
  and the session starts at its root.
- A Claude transcript is keyed by working directory, so an own-branch
  session's history sits under the worktree path. History doesn't yet map it
  back to the project.
- Merging from the app (Changes panel: compare with main, merge) is planned for
  the next stage.

## One agent starting another: `tmt`

An agent in a session can open another session, wait for it and read its
answer, so Claude can hand a task to Qwen (or another Claude) and you still
see the whole thing in the app. The app's own exe is the command; every agent
session gets its path in `$TMT`, and a `tmt` command on its PATH. The rest of
what `tmt` does, and its limits, are in [agent-control.md](agent-control.md):

```bash
"$TMT" start --agent qwen [--model <id>] [--branch] [--name <name>] <prompt… | ->
"$TMT" wait <session> [--timeout S]  # {"outcome":"done"|"needs_input"|"exited"|"timeout", …}
"$TMT" read <session>   # its last answer, as text
"$TMT" send <session> <text… | ->   # a follow-up, typed in and submitted
```

- **start** opens the session in the caller's project (the Inbox if it has
  none), in the background: you stay where you are. It pastes the prompt and
  submits it once the agent is ready, and prints `{session, agent, branch, cwd}`.
  For Qwen, "ready" needs two waits (`App.tsx`, `QWEN_INPUT_DELAY_MS` and
  `QWEN_ENTER_DELAY_MS`). Qwen fires SessionStart from inside
  `config.initialize()`, and its input only takes keys once that returns:
  a paste sent on SessionStart is dropped. So the paste waits 1.5 s, against
  the ~0.1 s that gap usually takes. And on Windows Qwen ignores an Enter
  that comes within 500 ms of a paste (its `pasteWorkaround`), so Enter
  follows 1 s after it. `-i <prompt>` would avoid both, but `cmd.exe /c`
  cuts an argument at its first newline and would interpret `&`, `|` and `%`
  in it.
  If no turn has started 5 s after Enter (`PROMPT_RETRY_MS`), Enter goes once
  more: an agent that turns input on later than usual (a slow MCP server,
  a cold disk) drops the first one. On an empty prompt the second does
  nothing.
  `--branch` gives it an own branch (above); in the Inbox that's an error.
- **wait** blocks until the session's turn ends: it stopped (`done`), it asks
  you something (`needs_input`, with the question), or it quit (`exited`). If
  the turn already ended it answers at once. Each end is reported once, so
  waiting again waits for the next turn instead of returning the old one.
  It gives up after `--timeout` seconds (3600 by default) with `timeout`, so
  an end that never arrives (a hook that didn't run) can't hold the caller
  forever. If the app goes away mid-wait, the command fails (exit 1). Permission prompts are answered
  by you, in the app; the calling agent only learns that one is waiting.
  Claude runs `wait` as a background command, so its end wakes Claude.
- **send** types a follow-up into a session the caller opened and submits it, so the
  caller can answer what it read: "now fix the second one". Only while the
  agent is at its prompt — not while it works, not while it asks for a
  permission (the text would answer the prompt), not before it reported
  ready, not after it exited; each is refused with the reason. The last
  turn's end is dropped, so the next `wait` is for the answer to this text.
  The paste and its Enter go straight to the pty from the hook server, a
  second apart (Qwen on Windows ignores an Enter right after a paste).
- **read** returns the last assistant text of the session's transcript (Claude:
  `content[]` text; Qwen: `parts[]` that aren't thoughts) — the answer to
  the latest prompt only: the agent reports its turn's end a moment before
  the answer reaches the file, so while a prompt has no answer after it,
  `read` retries for up to 5 s rather than return the previous one.

The sidebar nests a session an agent opened under the one that opened it,
joined by a small elbow. A family stays in one group, the most urgent of its
members' (`familyGroups`): a working parent keeps its finished children
under it in Now, and a working child brings its quiet parent up to Now with
it. Before, each sat in its own group, so a family split into rows saying
"from <name>" whenever one of them started or stopped. That line is left for
a child whose parent is archived or in another project's list. The link
(`Tab.parentId`) is saved with the workspace.

How it travels: the CLI writes one JSON line on the hook pipe
(`TOO_MANY_TERMINALS_PIPE`, as the caller's tab) and reads one line back —
the hook server answers `cli:*` events on the same connection. `start` goes
to the frontend as a `cli-start` event and comes back through `cli_reply`
(60 s limit). Turn ends come from the hooks: a prompt or `working` starts a
turn; `idle`, a question, or the pty exiting ends it (`cli.rs`, `turn_of` in
`hook_server.rs`). A tab is known to `wait`/`read` once its agent reported
ready.

## Not yet

These are the next stages of the integration: Qwen transcripts in History and
the reader (`~/.qwen/projects/<path>/chats/*.jsonl`, `message.parts[]`), Qwen
tokens on Home (`ui_telemetry` records), a server line in place of the usage
meter, per-file authorship in Changes, "hand to Qwen", and "start in both".

## Files

- `src-tauri/src/claude.rs`: `cli_command`, `qwen_flags`
- `src-tauri/src/hooks.rs`: `QWEN_HOOK_EVENTS`, `install_qwen_hooks`,
  `asks_for_input`, Qwen names in `tool_summary` (+ tests)
- `src-tauri/src/qwen.rs`: server list + availability check (+ tests)
- `src-tauri/src/worktree.rs`: create / has_work / remove (+ tests on a real repo)
- `src-tauri/src/workspace.rs`: `SavedTab.extra` pass-through
- `src/lib/agents.ts`: labels, `pickModel`, last agent/server (+ tests)
- `src/components/AgentTag.tsx`, `NewSessionDialog.tsx` (Agent, servers, Own branch)
- `src/App.tsx`: spawn wiring, `dropWorktree` on close, notification title, `tmt start` handling
- `src-tauri/src/cli.rs`: the `tmt` CLI, turn tracking, `last_reply` (+ tests)
- `src/lib/sessions.ts`: `nestChildren` for the sidebar (+ tests)
