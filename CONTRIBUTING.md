# Contributing to Trim

Thanks for considering a contribution. This guide covers the essentials for filing issues and pull requests.

## Filing issues

- **Bug reports** — use the bug template. Include your OS, Node version, Claude Code version, and a minimal reproduction. If a bench prompt is involved, share the relevant suite entry.
- **Feature requests** — use the feature template. Trim's value prop is *zero-dep, zero-network, readable source* — proposals that require a network call, native module, or new npm dependency will not be accepted.

## Development setup

1. Install [Claude Code](https://docs.claude.com/en/docs/claude-code) ≥ 2.1 and Node ≥ 20.
2. Clone this repo, then in any Claude Code session run:
   ```
   /plugin marketplace add <path-to-this-repo>
   /plugin install trim@trim-marketplace
   ```
3. Edit `servers/trim-server.js` or `agents/*.md`, then restart Claude Code so the manifest re-registers.
4. Verify a trivial query routes to `mcp__plugin_trim_core__Search` rather than built-in `Grep`+`Read`.

Enable the local pre-push hook after cloning:

```
git config core.hooksPath .githooks
```

See `CLAUDE.md` for an architectural overview of every file in the repo.

## Running tests and benches

```
npm test                                                          # unit tests for the MCP server
npm run make-target -- --suite small --dest /tmp/trim-target      # generate a benchmark target repo
npm run bench -- --target /tmp/trim-target --config bench/suite.json
```

The benchmark calls the paid Claude API. Use `--per-run-budget` and `--budget` to cap spend.

## House rules

- **Zero runtime deps.** Stay on `node:fs`, `node:path`, `node:child_process`, `node:url`. No `npm install` step at runtime.
- **Zero network.** No telemetry, no auto-update, no cloud calls. Verify with `grep -rE 'fetch\(|http\.request|net\.connect' servers/ scripts/ hooks/`.
- **Fuzzy-matching in `Edit`** normalizes smart quotes, em-dashes, and whitespace runs — preserve that behavior.
- **`if_modified_since` contract.** Changing the Search response format requires preserving the `Results as of <ts>` header the model parses back on subsequent calls.
- **Keep the source readable.** The whole plugin should fit in someone's head in an afternoon.

## PR checklist

- [ ] `npm test` passes
- [ ] No new runtime deps added to `package.json`
- [ ] No new network calls (verified with the grep above)
- [ ] Search/Edit response-format changes (if any) are reflected in `agents/code.md`
- [ ] If perf-relevant, a quick bench delta (small or large suite) in the PR description

By submitting a PR you agree to license your contribution under the project's MIT license.
