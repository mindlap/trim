# Trim — contributor guide

Local, zero-telemetry fat-tool plugin for Claude Code. See `README.md` for install and usage; this file is orientation for people editing the plugin.

## Architecture

- `servers/trim-server.js` — the MCP server (~500 LOC, no deps). Implements two tools over stdio JSON-RPC 2.0:
  - `Search` — glob + grep + read with `if_modified_since` cache
  - `Edit` — batched fuzzy search/replace, typography-normalized, supports creating files
- `agents/code.md` — the `trim:code` agent. Disables built-in `Read/Edit/Write/Grep/Glob/NotebookEdit` so the model must use Trim tools.
- `agents/explore.md` — read-only haiku subagent for spelunking.
- `agents/plan.md` — read-only sonnet subagent for architect-style planning.
- `hooks/hooks.json` + `scripts/bash-nudge.js` — PreToolUse hook that nudges away from `cat/grep/find/rg/ls/…` toward Search. SessionStart banner confirms activation. Both respect `TRIM_NUDGE=0` for opt-out.
- `.claude-plugin/{plugin,marketplace}.json` — plugin + local marketplace manifests.
- `.mcp.json` — dev-mode MCP config for running `claude` inside this folder without installing the plugin. Production users install via `/plugin install` and this file is unused.
- `settings.json` — plugin-level default agent (`trim:code`) + statusline.

## Benchmark harness

- `scripts/make-target.js` — generates a benchmark target repo from `bench/fixtures/{small,large}/` and git-inits it.
- `bench/fixtures/small/` — source tree that satisfies every prompt in `bench/suite.json` (5 prompts).
- `bench/fixtures/large/` — source tree that satisfies every prompt in `bench/suite-large.json` (15 prompts).
- `bench/run.js` — spawns `claude -p` per prompt per variant, captures token usage from the final `result` event.
- `bench/merge-reports.js` — merges latest per-variant runs into one report.
- `bench/analyze.js` — pretty-prints per-prompt deltas and tool-call patterns.
- `bench/log.jsonl` — historical experiment notes, kept for reproducibility.

Live reports land in `bench/report.json` and `bench/traces/` — both gitignored.

## Known limitations and roadmap

See `OPTIMIZATION_AUDIT.md` for the internal roadmap and known limitations. Items there are **not yet shipped** — the audit is intentionally candid about what could still improve.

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
