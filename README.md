# Trim

Local, zero-telemetry fat-tool plugin for Claude Code. Replaces built-in `Read`, `Edit`, `Write`, `Grep`, and `Glob` with two batched tools:

- **`Search`** — combined glob + grep + read with `if_modified_since` cache. One call discovers files, reads content, and filters by regex.
- **`Edit`** — batch search/replace with fuzzy matching, across any number of files, in one call.

Token savings come from collapsing tool-call roundtrips: one fat call returns what five narrow calls used to.

## Benchmarked savings

Full 5-prompt refactor suite (rename, regex tightening, JSDoc, shared helper, cache API) on `claude-haiku-4-5-20251001`, three-way head-to-head (numbers as of April 2026):

|                  | Baseline (built-ins) | WozCode    | **Trim**     |
| :--------------- | :------------------- | :--------- | :----------- |
| Cost             | $0.2400              | $0.2960    | **$0.1260**  |
| Turns            | 46                   | 44         | **18**       |
| Billable tokens  | 1,277,660            | 1,665,110  | **496,224**  |
| Wall-clock       | 335 s                | 426 s      | **213 s**    |
| Correctness      | 5/5                  | 5/5        | 5/5          |

Deltas:

- **Trim vs built-ins:** −47.5% cost · −60.9% turns · −61.2% tokens
- **Trim vs WozCode:**  −57.4% cost · −59.1% turns · −70.2% tokens (2.35× cheaper)

The 15-prompt stress suite (`bench/suite-large.json`, includes write-heavy work) shows smaller but consistent wins: −39.5% cost vs built-ins, −28.5% vs WozCode. See `OPTIMIZATION_AUDIT.md` for where Trim is strongest and weakest.

## Properties

- **Zero outbound network.** No telemetry, no login, no cloud Recall, no update check. Verify with `grep -rE 'fetch\(|http\.request|net\.connect|posthog' servers/ scripts/ hooks/`.
- **Zero npm dependencies.** Pure Node built-ins (`node:fs`, `node:path`, `node:child_process`, `node:url`). One ~500-line MCP server file.
- **Readable source.** Whole plugin is ~1,100 lines across ~20 files. No bundles, no native binaries.
- **Self-contained.** Works offline. Your code never leaves the machine.

## Requirements

- [Claude Code](https://docs.claude.com/en/docs/claude-code) ≥ 2.1
- Node.js ≥ 20 (the MCP server uses only Node built-ins, no deps)
- Git (required for the benchmark harness)
- An Anthropic API key with non-zero balance if you want to reproduce the benchmark — the harness calls the paid Claude API via `claude -p`. The full 5-prompt three-variant sweep costs roughly **$0.60** on haiku; the 15-prompt sweep runs closer to **$3**. The harness accepts `--per-run-budget` and `--budget` caps.

## Install

### 1. Get the source

```
git clone https://github.com/abhinavpalash/trim.git ~/code/trim
```

(or copy this folder anywhere — the path below just has to point at it)

### 2. Register the local marketplace and install

Inside any Claude Code session:

```
/plugin marketplace add ~/code/trim
/plugin install trim@trim-marketplace
```

`/plugin marketplace add` accepts any absolute path that contains `.claude-plugin/marketplace.json` — no network needed.

**What this activates, globally, for every Claude Code session until you uninstall:**

- The Trim MCP server (starts on first tool use; idle otherwise).
- A **PreToolUse hook on Bash** that injects a one-line nudge when the model runs `cat`, `grep`, `find`, `rg`, `ls`, `head`, `tail`, `less`, `more`, `fd`, or their variants for discovery/reading. It never blocks the command; it only prints `additionalContext`. Silence it per-session with `TRIM_NUDGE=0 claude ...`.
- A **SessionStart banner** confirming the plugin is loaded.

None of the above runs subprocesses of its own or makes network calls.

### 3. Activate the `trim:code` agent

The repo ships a `settings.json` that sets `{ "agent": "trim:code" }` and a visual statusline — that only takes effect for sessions started *inside* the trim folder. To use Trim on your own projects, pick one:

**Global default** — edit `~/.claude/settings.json` (create it if missing):

```json
{ "agent": "trim:code" }
```

**Per-project** — drop the same JSON into `<your-repo>/.claude/settings.json` (checked in or gitignored, your call).

**Per-session** — invoke explicitly:

```
claude --agent trim:code
```

### 4. Restart Claude Code

A full session restart is required so the new MCP server (`mcp__plugin_trim_core__*`) is registered.

## Verify it's running

Start a new session and ask it to find something, e.g. `find where fetch is called`. Look for tool calls named `mcp__plugin_trim_core__Search` instead of separate `Glob` + `Read`.

Confirm registration with:

```
/plugin list
```

You should see `trim@trim-marketplace`. The MCP server auto-starts the first time a tool is used.

## Uninstall

```
/plugin uninstall trim@trim-marketplace
/plugin marketplace remove trim-marketplace
```

Then remove the `"agent": "trim:code"` line from whichever settings file you added it to, and delete the cloned folder. No residual state — Trim never writes outside the repo.

## Reproduce the benchmark

> ⚠️ **`bench/run.js` runs `git reset --hard HEAD && git clean -fd` on the `--target` directory between runs.** Never point it at a repo with unsaved work. Use a fresh target generated by the included script, or a throwaway clone.

The harness spawns isolated `claude -p` runs on a `git reset`-clean copy of a target repo and captures per-model token usage from the final `result` event.

### 1. Generate a target repo

```
cd ~/code/trim
npm run make-target -- --suite small --dest /tmp/trim-target
# or for the 15-prompt stress suite:
npm run make-target -- --suite large --dest /tmp/trim-target-large
```

`scripts/make-target.js` copies a committed fixture tree from `bench/fixtures/<suite>/` into `--dest`, then runs `git init && git commit`. Re-run with `--force` to wipe and regenerate.

### 2. Run the sweep

```
# Small target (7 files, 5 prompts, ~3 min, ~$0.60 on haiku for all three variants)
npm run bench -- \
  --target /tmp/trim-target \
  --config bench/suite.json \
  --variants baseline,trim,wozcode \
  --per-run-budget 1 \
  --budget 10

# Merge the per-variant traces into a single three-way report
npm run bench:merge

# Generate the per-prompt table
npm run bench:analyze
```

Flags (for `bench/run.js`):

- `--target <path>` — git repo to run the prompts against; must be clean (benchmark does `git reset --hard` between runs)
- `--config <json>` — prompt suite; see `bench/suite.json` for the format
- `--variants` — comma-separated subset of `baseline,trim,wozcode`
- `--model` — defaults to `claude-haiku-4-5-20251001` for cost
- `--per-run-budget <usd>` — caps each individual `claude -p` invocation
- `--budget <usd>` — aborts the whole sweep if cumulative spend exceeds this

To use your own target: edit or add files under `bench/fixtures/<suite>/` (each fixture tree is a normal source directory), add matching prompts to `bench/suite.json`, regenerate with `make-target`, re-run.

The `wozcode` variant expects the WozCode plugin to already be installed in your user config — omit it from `--variants` if you don't have it.

## Layout

```
.claude-plugin/
  marketplace.json      # registers Trim as a plugin source
  plugin.json           # plugin metadata
.mcp.json               # dev-mode MCP config (plugin users don't hit this)
settings.json           # sets trim:code as the default agent inside this folder + statusline
agents/
  code.md               # main-thread agent; disallows built-in Read/Edit/Write/Grep/Glob
  explore.md            # read-only haiku agent for spelunking
  plan.md               # read-only sonnet agent for architect-style planning
hooks/hooks.json        # PreToolUse on Bash, SessionStart banner
scripts/
  bash-nudge.js         # nudges away from cat/grep/find/rg/ls discovery (TRIM_NUDGE=0 to silence)
  make-target.js        # generates a benchmark target repo from bench/fixtures/
servers/trim-server.js  # the MCP server: Search + Edit, ~500 lines, no deps
bench/
  run.js                # benchmark harness
  analyze.js            # per-prompt report generator
  merge-reports.js      # combines per-variant runs into a three-way report
  suite.json            # 5-prompt suite
  suite-large.json      # 15-prompt stress suite
  fixtures/
    small/              # source tree that satisfies suite.json prompts
    large/              # source tree that satisfies suite-large.json prompts
  log.jsonl             # historical experiment notes
CLAUDE.md               # contributor orientation
OPTIMIZATION_AUDIT.md   # internal roadmap + known limitations (not a user doc)
```

## Security / privacy model

Trim runs entirely in your shell as a child process of Claude Code. It:

- Reads and writes files under the paths you give it (same authority as `Read`/`Edit`)
- Has no network capability — it imports only `node:fs` and `node:path`
- Never starts a subprocess
- Writes no logs or caches outside the MCP JSON-RPC channel

The PreToolUse hook (`scripts/bash-nudge.js`) runs as a shell command but only reads the proposed Bash invocation from stdin and prints a short `additionalContext` JSON to stdout — it never executes the command or makes any side effects. Set `TRIM_NUDGE=0` in the environment to disable it per-session.

The benchmark harness (`bench/run.js` and `scripts/make-target.js`) does spawn subprocesses (`claude`, `git`) — those scripts are opt-in and only run when you invoke them explicitly.

## Roadmap

`OPTIMIZATION_AUDIT.md` is the living roadmap. It's intentionally candid about known weaknesses (tool-schema bloat, no response-size ceiling, no near-match suggestions on failed edits, sequential `readdir`, haiku-only benchmarks, etc.) and ranks fixes by ROI. PRs welcome.

## License

MIT. See `LICENSE`.
