# Session recap

With many sessions open it's easy to lose track of what each one did. The
**Recap** section in the session tab strip, left of Split and Transcript and
set off from them by a hairline, says it in one line, and in a few more in
the **Recap** tab of the session's
[right side](session-workspace.md#the-right-side), where clicking it takes you.

## What you see

- **The strip** shows `Recap`, the session's "now" line (what it's doing or
  just finished), a primary dot when there is a recap you haven't opened yet,
  and `N topics` when the session has more than one open thread. A session
  with nothing to say yet has no section: the empty state is absence. An
  explained recap is only written when you open it, so the section is there
  from the first turn, and `+2` says its line is two turns old.
- **The Recap tab** is where the right side opens for a session seen for the
  first time, and where the strip's Recap line takes you (pressed again while
  it's in front, it folds the right side). You read it and answer in the
  terminal beside it. The tab is always there; with recaps off in Settings it
  says so, and with nothing to say yet it says that. Focus mode hides the right
  side. Its top line says how many newer turns the recap lacks, with
  **Update** when the agent isn't in the middle of a turn. A topic's
  `turns 4–5` opens the right side's Transcript tab at the first of them, so
  you can see what a claim rests on.
- With **Detail: Explain** (the default) it is for
  answering the agent knowingly instead of just pressing Enter:
  - **Now** — where things stand, and what this is about for someone lost;
  - **Waiting for you** — the question, and what each choice does and doesn't do;
  - **How it works** — three to five steps: who calls what, with whose access;
  - **Why this way**;
  - **Verified** — what was really run or read, with the link, file or command
    where you can see it yourself (a web link opens);
  - **Not verified** — what is inferred or was never tested;
  - **Ask** on each of these (see below), then Topics as in a short recap.
- With **Detail: Short** it has:
  - **Now** — one line;
  - **Done** — up to three items;
  - **How it works** — up to two sentences on how the result works now;
  - **From you** — what the session waits for from you, when anything;
  - **Topics** — the separate questions asked in the session, each open or
    done, with the turns it spans, and **Reanalyze**;
  - which model wrote it and how many turns it covers.

## Where the text comes from

1. **Claude Code's own recap.** Claude Code writes a short summary into the
   transcript when you come back to a session (a `system` record with
   `subtype: "away_summary"`). It costs nothing; TMT only reads it. Qwen Code
   writes none.
2. **Our own recap.** When a turn ends, TMT asks the model picked in Settings
   for an updated recap: the last recap (as JSON) plus the turns after it,
   capped at ~24K characters. The answer is
   a JSON object (`now`, `done`, `how`, `yours`, `topics`), parsed leniently
   and stored in the app's data folder as `recaps/<session id>.json`.
   An explained recap has `idea`, `options`, `steps`, `why`, `checked` and
   `unchecked` in place of `done` and `how`; recaps saved before it existed
   still open, and are rewritten when you open them.
   **Reanalyze** reads the whole session again instead of the last recap plus
   new turns. That catches a conversation that drifted into separate topics,
   which an incremental update tends to miss.

The model is Claude Sonnet 5.5 or Haiku 5.5 (through `claude -p`, as auto-naming
does) or any of your own models in `~/.qwen/settings.json` `modelProviders.openai[]`, called
directly on its OpenAI-compatible `/chat/completions` with the key named by
its `envKey`. That covers a local server (Basalt, Strata, Ollama) and any
hosted API such as OpenRouter.

### What the model is shown

The latest turn nearly whole (the last 8000 characters of its answer) with its
steps: the description each tool call carries, else the tool's name. Older
turns share what is left, and a cut answer keeps its **end**. Agents put the
plan first and the outcome, and the question to you, last: cut to its first 600
characters, a finished analysis came back as "the check has started" and the
question was missed.

### Ask

A recap is written before you ask, so it can't foresee every question. **Ask**
puts a `/btw` line about that section in the session's input, not sent, for
you to edit. `/btw` is Claude Code's side question: it sees the whole
conversation and adds nothing to it, but has no tools, so it can't look up
anything new. There is no Ask in Qwen sessions, in an ended one, nor while a
turn is running: a permission prompt can come up at any moment of it, and text
put in the terminal then would answer the prompt.

### When the model is called

**Explain**: when the Recap tab comes on screen and turns happened since, and
when you press Update. Since the right side opens on Recap by default, that
is when you first look at a session. A Recap tab left on screen isn't rewritten at a turn's end: it would
change under you and cost a call each turn. The exception is a session with
no explained recap yet, whose first is written as soon as no turn is running. Nothing else calls it, whatever Claude Code's own recap
covers, since that one explains nothing. The rest of this section is **Short**.

Only for the session you're looking at: when you open it, and when its turn
ends. Never mid-turn (a permission prompt counts as mid-turn), never when no
turn has happened since the last recap,
and one call at a time per session. A recap of the other kind (Short, when
Explain is on) isn't built on: the whole session is read. In the default mode ("when Claude's is
missing or old") no call is made while Claude Code's own recap already covers
the latest turn. The strip shows whichever of the two recaps is newer.

The cheapest mode, "when you open the session or the recap", skips the call
at a turn's end: the model runs when you switch to the session or open its
Recap tab, and only if the recap is behind. The line of the session you're
watching waits for that.

A turn is a prompt you typed. Claude Code also records as user messages
things nobody typed: compaction summaries, background tasks' notices,
interrupt markers, slash commands and their output. Those don't count.

### Long sessions

Each turn before the latest is cut to 400 characters of the question and the
last 600 of the answer; when the session is too long even for that, every one
gets an even share of the budget (the question 2/5 of it, its steps 1/5), so **all** turns are shown, shorter:
the old ones hold the topics a session drifted away from. Reanalyze has a
48K-character budget (~12-15K tokens). Measured on real transcripts up to
91 MB / 53 turns: reading and counting takes under 100 ms; a Reanalyze takes
~14 s on Haiku and ~10-18 s on a local Qwen.

A model answers with at most 8 topics; an answer cut off by its token limit
keeps its complete fields and topics instead of failing.

To try it on any transcript:

```sh
cd src-tauri
RECAP_TRANSCRIPT=<path.jsonl> RECAP_MODEL=sonnet cargo test --release --lib try_recap -- --ignored --nocapture
```

(`RECAP_MODEL` also takes `haiku` or a model id from `~/.qwen/settings.json`;
`RECAP_SHORT=1` asks for a short recap; `RECAP_DRY=1` prints only the sizes.)

### What it costs, how well it answers

Measured on 15.12.2026 with a draft of the explain prompt, two recaps per
model, at API prices: Sonnet 5.5 $0.010-0.019 in 9 s, Haiku 5.5 $0.003 in
19-21 s, Haiku 4.5 (used until then) $0.026-0.075 in 35-133 s.

On 17 moments of real sessions where the person went on to ask how, why or
what if, a blind judge said the old recap already answered fully 0 times,
partly 3, not at all 14; an explained one (drafted with more fields than now)
1, 13 and 3. Hence Ask. On the nine moments both drafts were tried on, the
shorter one answered 2 fully and the longer none, so keep the prompt short. Its rule
against added consequences stays: without it Haiku 4.5 said twice that opening
a merge request would build the image.

## Settings

Settings › General › **Recap**:

| Setting | Default | |
| --- | --- | --- |
| Show recaps | on | Off hides the section and makes no model calls. |
| Use Claude Code's own recap | on | Read the free `away_summary`. |
| Detail | Explain | Or Short: where the session stands. |
| Write our own recap | when Claude's is missing or old | Or only when you open the session or its recap (cheapest), after every turn, or never. Qwen sessions need it. With Explain: when you open the recap, or never. |
| Recap model | Claude Sonnet 5.5 | Or Haiku 5.5, or one of your own models. |
| Recap language | the one you write in | Or a fixed one (English, Russian…). |
| Topics | on | Topics and Reanalyze in the panel. |

## Code

- `src-tauri/src/recap.rs` — turns and the away summary from both transcript
  formats, the prompt, lenient parsing, storage. Plain Rust.
- `src-tauri/src/recap_model.rs` — runs the prompt on Sonnet, Haiku or an
  OpenAI-compatible model.
- `src-tauri/src/commands.rs` — `session_recap` (reads only the disk) and
  `refresh_recap`.
- `src/lib/recap.ts` — when to call the model (`needsRefresh`), which line the
  strip shows (`nowLine`), `useRecap`, the Ask questions (`askPrompt`).
- `src/components/RecapSection.tsx` — the strip's section, and the Recap tab's
  body, portaled into the right side's Recap view (`recapSlot` in `App`).
- Fork: `recap::brief_prompt` and the `topic_brief` command; `--fork-session`
  in `claude.rs`; `forkable` and `forkPrompt` in `src/lib/recap.ts`;
  `handleForkTopic` in `App.tsx`.

## Fork a topic

An open topic the session has moved on from (not the one its latest turns are
about) gets **Fork ▾** in the panel, with two ways to take it to a session
of its own. The new session sits under its session in the list and starts
with its first message in the input, not sent, so you can look it over.

- **With the whole session**: `--resume <id> --fork-session`, a copy of the
  whole session under a new id (Claude and Qwen both take it), with a first
  message naming the topic to keep to. It knows every detail, and every turn
  re-reads the whole context.
- **From a short brief**: a fresh session. The recap model reads every turn
  of the session (40K characters in all: the topic's turns and the last three
  fuller, marked, and the three right after it, where its results tend to
  land; the rest shortened) with the recap for context, and writes
  a handover of up to ~2500 characters: DONE (with exact names), DECIDED (and
  rejected), OPEN, NEXT, "work only on this". It reads them all because work
  on a topic often goes on in turns the recap didn't file under it. TMT then
  adds where the earlier transcript is and the topic's turns, so the new
  session can read more. Several times cheaper, but it knows only what the
  brief says.

Until a copy reports an id of its own it holds its parent's; the tab is
saved as a fork (`Tab.fork`), so a restart in that window forks again rather
than resuming the parent, and it shows no recap of the parent's.

A fork is yours, not an agent's: a Qwen fork keeps its memory. A fork of a
session in a worktree runs in the same worktree, on the same branch.

Once a topic has its fork open in the strip, the panel shows a link to it —
the fork session's name in place of the Fork button — so the topic is not
forked twice and the session is one click away. The fork tab remembers the
topic it came from (`Tab.fork.topic`: title and first turn, saved across
restarts); the recap model may retitle a topic between recaps, so the first
turn is the fallback when the title no longer matches.

### Which one

Measured on three topics of two long real sessions (`try_recap` plus a
script in the session's scratchpad): Haiku continued each topic once with the
whole session's dialogue and once with only the brief; a Qwen judge scored
both blind against the real turns, and a Claude judge checked that verdict.
The whole session scored 19/30 both times; the brief 13 and, after the
handover rewrite, 11, held back by topic ranges drawn too narrow (now it
reads every turn) and by details the small model made up. In tokens the
brief is 7-13x cheaper in that test and ~2.5-7x over ten turns of a real
fork, whose parent context is 145-210K tokens. So **With the whole session**
is first in the menu; the brief is for a session near its context limit.

## Not yet

- **Explain a permission prompt or a question dialog**: a recap is never
  written mid-turn, so it can't say what the command the agent wants to run, or
  each answer in the dialog, would do.
- **A permission prompt you refuse** ends the turn without Claude Code saying
  so: the recap waits for your next message.
- **Pin** the recap beside the terminal as a pane.
- Recaps of sessions you're not looking at: they catch up when you open them.
