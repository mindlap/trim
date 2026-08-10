# Trim — contributor guide

Local, zero-telemetry fat-tool plugin for Claude Code. See `README.md` for install and usage; this file is orientation for people editing the plugin.

## Architecture

- `servers/trim-server.js` — the MCP server (~500 LOC, no deps). Implements two tools over stdio JSON-RPC 2.0:
  - `Search` — glob + grep + read with `if_modified_since` cache
  - `Edit` — batched fuzzy search/replace, typography-normalized, supports creating files
- `agents/code.md` — the `trim:code` agent. Disables built-in `Read/Edit/Write/Grep/Glob/NotebookEdit` so the model must use Trim tools.
- `hooks/hooks.json` + `scripts/bash-nudge.js` — PreToolUse hook that nudges away from `cat/grep/find/rg/ls/…` toward Search. Respects `TRIM_NUDGE=0` for opt-out.
- `.claude-plugin/{plugin,marketplace}.json` — plugin + local marketplace manifests.
- `.mcp.json` — dev-mode MCP config for running `claude` inside this folder without installing the plugin. Production users install via `/plugin install` and this file is unused.
- `settings.json` — plugin-level default agent (`trim:code`) + statusline.

## Benchmark harness

- `scripts/make-target.js` — generates a benchmark target repo from `bench/fixtures/{small,large,webapp}/` and git-inits it. `walkFiles` skips `node_modules/.venv/__pycache__/.pytest_cache/dist` so installed deps never land in the fixture.
- `bench/fixtures/small/` — source tree that satisfies every prompt in `bench/suite.json` (5 prompts).
- `bench/fixtures/large/` — source tree that satisfies every prompt in `bench/suite-large.json` (15 prompts).
- `bench/fixtures/webapp/` — FastAPI + React/TS app (cross-imported, multi-file) for the **webapp** quality+token suite. Don't hand-edit; it is the tree agents see and edit.
- `bench/run.js` — spawns `claude -p` per prompt per variant per trial, captures token usage from the final `result` event. Suite entries may be bare strings (legacy) or task objects with `.prompt`. Defaults to `--model claude-sonnet-4-6`. `gitReset` keeps `node_modules/.venv/__pycache__/.pytest_cache/dist` across resets so deps survive.
- `bench/merge-reports.js` — merges latest per-variant runs into one report.
- `bench/analyze.js` — pretty-prints per-prompt deltas and tool-call patterns; leads with the resolved-rate column and breaks out `cache_read` vs `cache_creation`.
- `bench/report-md.js` — writes a deterministic `bench/REPORT.md` (2×2 summary, per-task table, calibration floor, headline rule) from `bench/report.json`.
- `bench/bench.sh` — single-click webapp runner: make-target → install deps once → sweep → analyze → REPORT.md. Uses the `claude` subscription via `claude -p` (no API key).
- `.githooks/pre-push` — opt-in fast smoke (1 backend + 1 frontend task, Haiku, `--trials 1`), warn-only. Enable with `git config core.hooksPath .githooks`.
- `bench/log.jsonl` — historical experiment notes, kept for reproducibility.

**Webapp suite — hidden-oracle / anti-leakage model.** Each task in `bench/suite-webapp.json` ships a HIDDEN grading test under `bench/oracles/webapp/<task-id>/`, whose path mirrors its destination relative to the target root. After the agent finishes, `run.js` copies the oracle subtree into the target, runs `test_cmd` (the new behavior) + `regression_cmd` (the visible PASS_TO_PASS guard), then `git`-resets it away. A task is **resolved** iff both exit 0. The prompt never mentions the oracle — it reads like a real ticket. `--trials N` (default 3) gives pass@1 = mean(resolved) with a Wilson 95% CI per task and per variant; budget-truncated runs are flagged `confounded` and excluded from token-win claims. Default model is Sonnet 4.6. **Headline rule: Trim wins only if resolved-rate does not drop while tokens fall.**

**Large suite — partial hidden-oracle coverage.** `bench/suite-large.json` uses the same task-object oracle fields for six graded tasks: `rename-getProfile`, `change-cache-ttl`, `tighten-phone-regex`, `fix-parseToken`, `add-healthz-route`, and `implement-lru-eviction`. Their hidden tests live under `bench/oracles/large/<task-id>/` and are copied into the large fixture target before `test_cmd` and the visible regression command run. The remaining large-suite tasks intentionally have no `oracle_dir` yet and continue to grade unresolved.

Live reports land in `bench/report.json`, `bench/REPORT.md`, and `bench/traces/` — all gitignored.

## Development flow

1. Edit MCP server (`servers/trim-server.js`) or agent prompts (`agents/*.md`).
2. Restart Claude Code so the plugin manifest re-registers.
3. Verify with a trivial query — e.g. "find where fetch is called" — and confirm the tool call is `mcp__plugin_trim_core__Search` rather than built-in `Grep`+`Read`.
4. Regenerate the benchmark fixture:
   ```
   node scripts/make-target.js --suite small --dest /tmp/trim-target --force
   ```
5. Run the benchmark:
   ```
   node bench/run.js --target /tmp/trim-target --config bench/suite.json --variants baseline,trim --budget 2
   ```

## Conventions

- **Zero runtime deps.** Stay on `node:fs`, `node:path`, `node:child_process`, `node:url`. Don't add an `npm install` step.
- **Zero network.** No telemetry, no auto-update, no cloud fetch. Verifiable with `grep -r 'fetch\|http\.request\|net\.connect' servers/ scripts/ hooks/`.
- **Fuzzy-matching in `Edit`** normalizes smart quotes, em-dashes, and whitespace runs — preserve that behavior.
- **`if_modified_since` contract** — changing the Search response format requires preserving the `Results as of <ts>` header the model parses back on subsequent calls.
