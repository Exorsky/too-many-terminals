# Providers: other models for sessions and agents

> "Draw the hero image with Nano Banana", "ask DeepSeek for a second opinion":
> an agent in a session calls another model, on your OpenRouter key, within
> the limits you set; and a session can run on one of those models too.

Two paths, one setup (Settings › Integrations › Providers):

- **A session on another model.** An OpenRouter model that can call tools runs
  a session through Qwen Code, like a local Qwen server does
  ([qwen.md](qwen.md)). Adding it from the catalog writes it into
  `~/.qwen/settings.json`'s `modelProviders.openai[]`, so New session lists it
  under **OpenRouter**.
- **An agent calls a model mid-task: `tmt ask`.** The app itself makes the
  call and hands back the answer, the files and the cost. The key never
  reaches an agent this way.

**But a session that runs on an OpenRouter model holds the key**: Qwen Code
calls the API itself, so the key is in that session's environment, and its
agent can read it and call OpenRouter around `tmt ask`, the daily limit and
the approval card. Hence: give TMT a key of its own with a limit set at
openrouter.ai, which is the real cap. (A local proxy that keeps the key in
the app would close this; not done.)

## The key

Kept in the OS's credential store (Windows Credential Manager, macOS
Keychain, Secret Service on Linux) under the service `too-many-terminals`, the
account being the variable's name, `OPENROUTER_API_KEY` (`providers::key_get`,
crate `keyring`). Never in a file of the app's; the frontend only ever sees a
mask (`sk-or-…3cd`). Looked up in this order (`qwen::key_with_source`): the
credential store, the app's environment, the `env` block of
`~/.qwen/settings.json`.

A Qwen session on such a model gets the key in its own environment at spawn
(`pty_spawn`), as the variable its model entry names, so Qwen Code finds it;
no other session does.

The settings row shows what OpenRouter's `GET /key` says: the key's limit,
what's left, when it expires. A key of its own for agents, with a limit set at
openrouter.ai, is the real cap; the daily limit below is the app's.

## Models

Settings › Providers lists the OpenRouter models in your Qwen list. Each has:

- **Agents** — whether `tmt ask` may call it (`providers.models[id].agents`).
- **Provider** — pin one of OpenRouter's providers for it (`wafer/mxfp4`), from
  `GET /models/{id}/endpoints`; sent as `provider.order` with
  `allow_fallbacks: false`. Empty: OpenRouter picks.
- `makesImages`, `tools` — from the catalog. A model that can't call tools
  can't run a session, so New session leaves it out.

**+ Add from the OpenRouter catalog** opens `GET /models` (kept for an hour),
searchable, with filters for models that make images or can run a session.

## `tmt ask` and `tmt models`

```
tmt models
tmt ask --model ID [--provider TAG] [--image FILE]… [--out FILE] [--max-usd N] <prompt… | ->
```

`tmt models` lists the models agents may call, what each makes, an estimate
per call, the mode and what was spent today. `tmt ask` returns
`{answer, files, cost_usd, seconds, model, provider}`, or `{error}` with the
provider's own words.

What a call goes through (`hook_server::ask_model`), in order:

1. **Who asks** — the frontend gives the caller's folder and agent (op
   `caller`). Qwen sessions are refused when **Qwen sessions may call models**
   is off.
2. **The model** — must be in the Qwen list and switched on for agents.
3. **Files** — `--image` and `--out` must be inside the caller's folder once
   links are followed (`providers::input_file`, `output_file`): `~/.ssh` stays
   where it is whoever asks. Images are png, jpg, webp or gif, at most 10 MB.
   `--out` writes a new or plain file in an existing folder, never through a
   link.
4. **Cost** — the estimate (`providers::estimate`) is the catalog price with
   a 1000-token answer, or the dearest of the model's last five calls if more;
   neither known (the catalog didn't answer, no calls yet): refused. A
   picture counts 1290 output tokens (measured: Nano Banana's 1024×1024 came to
   1290 × $0.00003 = $0.0387). Over `--max-usd`: refused. For a text model
   `--max-usd` also sets `max_tokens`, so the answer can't run past it.
5. **Daily limit** — spent today (local day, from the log) + calls under way +
   this one must fit under **Daily limit for agents** (default $2). The
   estimate is reserved under a lock (`providers::reserve`) until the call is
   logged, so two calls at once can't both squeeze under.
6. **The person** — by the mode (below).
7. **The call** — `POST /chat/completions`, 5-minute timeout, **never
   retried**: a call that failed on the way back may still have been billed,
   so it's logged at its estimate and counts toward the limit. A provider
   pinned in Settings can't be switched with `--provider`.
8. **Files out** — pictures go to `--out` (then `-2`, `-3`…) or
   `ask-<time>.png` in the folder; a text answer goes to `--out` when given.
   Every name is checked again as it's written. Pictures sent are read once,
   when checked: what the card showed is what goes out.
9. **The log** — one line in `~/.tmt/asks.jsonl`: time, session, model,
   provider, cost (`usage.cost` from OpenRouter, else the estimate), seconds,
   the prompt's first 80 characters, the files, the error. The session
   inspector's **Model calls** shows a session's.

## Before a call: the mode

`providers.mode`, Settings › Providers › **Before an agent calls a model**:

| Mode | What happens |
| --- | --- |
| `ask` (default) **Agent asks in chat** | The guide tells the agent to name the model, the purpose and the cost, and wait for your yes. Nothing stops a call it makes without asking; the daily limit still does. |
| `app` **Ask me in the app** | The call waits (up to 10 minutes) on a card in the session: the prompt, the files it sends and writes, the cost, today's spend. The row shows it like a permission prompt, with a notification. **Allow**, **Allow … for this session** (until the app restarts), **Deny** (Esc). |
| `free` **Don't ask** | Agents call when the task needs it, within the daily limit. |

## A session on another model, started by an agent

`tmt start --agent qwen --model <id> <task>` opens a whole session on an
OpenRouter model: it runs in Qwen Code, with its tools, and works the task
like any agent, `wait`/`read`/`send` included. `tmt models` marks the models
that can (`session: true`: Agents on, calls tools, not a picture model), and
the guide says so only when there is one.

It is billed per request for as long as it works, so the daily limit can't
hold it; the same rules as a call apply instead (`hook_server::paid_session`):
the model must be on for agents, a Qwen caller needs **Qwen may call**, a
limit of 0 refuses it, and in **Ask me in the app** a card asks first, with
the task and the model's rates per million tokens. Its spend shows in the
OpenRouter chip (the key's spend), not in the calls' total. A local model
costs nothing and needs none of this.

## Balance

With the key's limits (`GET /key`) the app asks `GET /credits` and shows what
is left on the account, bought minus spent (`providers::key_limits`), in the
usage panel's OpenRouter section (amber under $5, red under $1) and next to
the key in Settings. An organization's non-admin key can't see the account's
credits (403), so the line just isn't there.

## Which provider

`providers.routing`, Settings › Providers › **Which provider**, for a model
with no provider pinned:

| Setting | `tmt ask` sends | A session runs on |
| --- | --- | --- |
| `balanced` (default) | nothing: OpenRouter's own routing, which weighs effective price, speed and reliability and sends most traffic to the providers close to the best | the model's id |
| `cheapest` | `provider: { sort: "price" }` | `<id>:floor` |
| `fastest` | `provider: { sort: "throughput" }` | `<id>:nitro` |

Qwen Code sends nothing but a model id, so a session takes OpenRouter's
suffix shortcut: the app adds a copy of the model's entry under that id to
`~/.qwen/settings.json` the first time (`qwen::routed_model`, named
"… (cheapest)"), keeps the copies out of its own lists, and removes them
with the model. A pinned provider still wins for calls; sessions can't pin
one.

## In the sidebar

A session's calls show under its row, in at most two lines however many it makes (`src/lib/model-calls.ts`, `forSession`):

1. What's happening now: the call waiting for you (with how many others run meanwhile), or the calls under way, as one line: `Nano Banana · drawing 0:12`, `12 × Nano Banana · drawing`, `4 calls · 3 models`.
2. What came of it: a call that finished in the last minute keeps its own line (its file and cost, or the provider's words if it failed); otherwise the session's total, `14 model calls · 1 failed · $0.41`.

A click opens the session and its inspector, which lists every call. The lines last for the app's life; the log keeps the rest. The backend announces a call when it leaves for the provider (`provider-call-start`, after any approval) and when it ends (`provider-call`), with the same id.

## What the agent is told

Only when at least one model is on for agents does the SessionStart guide get
one more paragraph (`cli::guide`): what `tmt models` and `tmt ask` do, that
it spends your money, and the mode's sentence. Sessions without providers pay
nothing for it. The guide stays under 3000 characters (tested).

## Not done yet

- Guardrails that need an OpenRouter management key (per-key model
  allow-lists, `limit_usd` policies).
- The row's second line showing the last call.
- A local proxy, so sessions on OpenRouter models don't hold the key.
- The estimate for a pinned provider uses the model's catalog price, not that
  provider's.
- `--max-usd` can't cap a picture's cost: its tokens can't be cut short. The
  estimate and the daily limit do.

## Files

- `src-tauri/src/providers.rs` — key store, catalog, log, estimate, limit,
  file rules, request body, answer parsing.
- `src-tauri/src/hook_server.rs` — `cli:models`, `cli:ask`.
- `src-tauri/src/cli.rs` — the `models` and `ask` verbs, `guide()`.
- `src-tauri/src/qwen.rs` — key lookup, adding and removing models.
- `src-tauri/src/commands.rs` — `provider_*` commands; the key into a Qwen
  session's environment.
- `src/components/ProvidersSettings.tsx`, `ApprovalCard.tsx`,
  `SessionInspector.tsx` (Model calls), `NewSessionDialog.tsx` (groups).
