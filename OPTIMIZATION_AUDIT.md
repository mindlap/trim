# Trim — Optimization Audit

> Expert review of the Trim plugin, benchmarked against vanilla Claude Code and WozCode.
> Compiled from: direct source read of `servers/trim-server.js`, `agents/*.md`, `hooks/hooks.json`, `scripts/bash-nudge.js`, `bench/*`; benchmark trace analysis of `bench/traces/2026-04-18T20-55-26-523Z/`; research on Claude Code internals and the WozCode / ToolSearch / LLMLingua ecosystem.

## TL;DR

Trim's 15-prompt stress-test numbers (haiku-4.5): **−39.5% cost vs vanilla, −28.5% vs WozCode**. Almost all savings come from the single axis `cache_read` (−54%) driven by turn-count halving. The plugin is already excellent — most remaining wins are in **five buckets**:

1. **Tool-schema slimming** (~400–800 tok/turn resident savings)
2. **Server-side response guards** (avoid the 75 K-char overflow that trips the harness)
3. **Write-heavy / greenfield path** (p14 LRU showed savings collapse to 1%)
4. **Robustness-driven turn reduction** (wozcode's p12 blew up on malformed `edits[]` — Trim can pre-empt the same failure class)
5. **Benchmark methodology holes** (no Sonnet/Opus, no ToolSearch-fair baseline, no large-repo stress)

Tiered by ROI below. Numbers in parentheses are rough estimates, calibrated against existing trace data (baseline cache_read ≈ 75 K tok/turn, trim ≈ 26 K tok/turn, so every resident-prompt byte is multiplied by turns).

---

## Tier S — biggest wins still on the table

### S1. Strip behavioral prose from MCP tool descriptions
**Est. savings: 300–600 tokens × 48 turns ≈ 15–30 K tok/session.** `TOOLS[0].description` and `inputSchema.properties.*.description` in `servers/trim-server.js` carry multi-sentence "how to batch" guidance. These are resident in the tool manifest *every turn*. The behavioral guidance already lives in `agents/code.md` (the system prompt), where it's loaded once per session.

Anthropic's own issue [anthropics/claude-code#26158](https://github.com/anthropics/claude-code/issues/26158) quantifies ~2–2.5 K tokens recoverable from doing exactly this in built-ins. Trim's two tools carry ~1.2 K tokens of schema prose — halve them.

**Action:** replace the 10-line `description` strings with ~2-line signatures; trim the `properties.*.description` fields to one short sentence each. Keep the "batch everything" rhetoric in `agents/code.md` only.

### S2. `ENABLE_TOOL_SEARCH=false` + opt tools out of deferral for Sonnet/Opus
MCP tools defer-load by default on Sonnet/Opus. For a 50-tool MCP ecosystem that helps. For Trim's **two** tools that are called on virtually every turn, deferral adds a per-session `tool_reference` round-trip with no savings — and the benchmark was done on Haiku which can't defer at all ([anthropics/claude-code#44290](https://github.com/anthropics/claude-code/issues/44290)), so the current numbers hide a regression that real users will hit.

**Action:** ship a recommendation in the README: set `ENABLE_TOOL_SEARCH=false` *for trim sessions* (or add `"defer_loading": false`-equivalent config to the MCP manifest when Anthropic exposes it). Document the Haiku vs Sonnet/Opus split.

### S3. Response-size budget in `searchTool`
This bites in practice: a broad search can come back at 75 K chars and get truncated to disk, costing an extra turn. For a tool whose value proposition is *cutting turns*, overflow kills the whole thesis.

**Add to `servers/trim-server.js`:**
- pre-emit a size projection (sum of file sizes × expected-content-mode) before reading.
- if projected output > N tokens (say 30 K), return a refinement hint: *"53 files, ~210 KB projected. Narrow with `content_regex=…` or `file_limit`"*. Then the caller refines in the *same* turn.
- add a hard `response_token_budget` param; default 25 K; default-cap even without the param.

**Est. savings:** 1 cascaded turn per overflow × overflow-frequency. Your p14 LRU and p12 probably hit this.

### S4. Honour `.gitignore` + expand `DEFAULT_IGNORES`
The current walker ignores 17 dirs — missing common ones: `coverage`, `.pnpm`, `vendor`, `bower_components`, `.parcel-cache`, `.nuxt`, `out`, `.terraform`, `.svelte-kit`, `.expo`, `.astro`, `android/build`, `ios/Pods`, `bazel-*`, `cmake-build-*`, `.direnv`, `.history`, `.metals`, `.bloop`, `packages/*/dist`, `.yarn/cache`, `.pnp.*`, `tmp`, `logs`, `*.min.js`, `*.map`.

More importantly, **parse `.gitignore`** (standard LLM-agnostic convention). Repos with custom `/artifacts/` or `/generated/` paths currently get walked even though they're guaranteed dead weight.

**Est. savings:** on noisy repos, cuts `resolveGlobs` match-set by 20–80%, which directly shrinks the tool-result size, which (via S3) shrinks subsequent-turn context.

### S5. Minified/lockfile/binary heuristic skip
One matched `package-lock.json` can spike a `**/*.json` search by 300 KB. Add:
- skip if avg line length > 500 chars (minified)
- skip if first 1 KB contains a NUL byte (binary)
- skip canonical lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `poetry.lock`, `Gemfile.lock`, `Cargo.lock`, `composer.lock`, `go.sum`) unless the user's glob mentions them explicitly.

### S6. Cross-query memoisation inside a session
Currently `if_modified_since` only works when the LLM *knows* to pass the prior timestamp. In practice it often re-searches with no timestamp, and Trim re-reads everything. Add an LRU in the MCP server keyed on `(absPath, mtime)` → content. Doesn't violate statelessness (memory-only, process-scoped). When the second search hits a cached tuple, the server emits `(already returned this turn, see <prev_call_id>)` instead of full content.

**Est. savings:** on research-heavy prompts (p0–p4 discovery category), often 30–50% of server-returned bytes are duplicates across calls within a session.

---

## Tier A — compound wins

### A1. Edit tool: bail when nothing changed, and surface near-matches
Two bugs in `editTool`:
- **Writes even when every edit failed** (`content` unchanged → mtime bump → every downstream `if_modified_since` misses). Compare pre/post hash; skip `writeFile` on no-op.
- **`old_string not found` is a dead end.** The LLM usually retries with the same (or worse) string. Return the top-3 nearest lines (Levenshtein against the first 200 chars of `old_string`) so the LLM can self-correct in one turn.

This is the class of bug that blew up wozcode on p12 (18 turns, $0.13). Trim dodged it this time; near-match suggestions make it systematically robust.

### A2. Edit tool: `position: "before"|"after"|"replace"` + `regex_edit: true`
- **Insert-after** lets the LLM shrink `old_string` to a *single anchor line* instead of including the anchor + the line below just to wedge an insert in.
- **`regex_edit`** collapses "rename foo→bar across 30 sites" from 30 entries in `edits[]` to one regex. p5 rename burned 3 edit calls already — trivial gains scale.

### A3. Edit tool returns an optional diff
`results.push('file.js (1 edit applied)')` tells the LLM nothing. Adding a `show_diff: "changed_lines_only"` mode that prints the 3 changed lines would eliminate most of the "re-search to verify" turns that still happen even in Trim's traces.

### A4. Shorten `scripts/bash-nudge.js` injected text
Nudge payloads are ~60 tokens each (`Trim nudge: \`grep\` used for discovery/reading. Use mcp__plugin_trim_core__Search with file_glob_patterns + content_regex to combine glob + grep in one call.`). Cut to ~18 tokens: *"Trim: prefer Search over `grep` (one-shot glob+grep)."*. Savings compound on Bash-heavy sessions (p14 fired Bash 4 times).

### A5. Cap regex recompilation via internal cache + ReDoS watchdog
`new RegExp(content_regex, …)` on every call. Cheap individually, but if an agent re-searches with the same regex (common), a 16-entry LRU avoids the recompile. More importantly: **wrap regex execution in a ReDoS watchdog** — a catastrophic backtracking regex from a hallucinated LLM pattern currently hangs the server, which kills the whole session.

### A6. Symlink-cycle guard in `walk()`
No `visited` set on inode+device; a symlink loop spins forever. Adds ≈10 LOC; prevents session death on projects with framework-style symlinks (e.g. `pnpm`'s `.pnpm` symlink graph, `node_modules/.package-lock.json`).

### A7. Parallel `readdir`
`walk()` is sequential. On a 10 K-file repo with cold cache, wall-clock dominates cost (`duration_ms` saved 227 s total vs baseline, but p2/p3/p14 still take 30–60 s). Using `Promise.all` over subdir entries speeds this 3–5×, and time → fewer user-aborted retries.

### A8. Search response: suppress per-file header metadata by default
Every file currently emits 4 lines (`path\n12.3KB\n2026-…Z\n---`). Size and mtime are rarely actionable. Make them opt-in via `show_metadata: true`. At ~8 tokens/file × 20 files/search × 20 searches/session ≈ 3 K tok/session saved — small but free.

### A9. Unchanged-file summary compression
Current behavior: 500 unchanged files → 500 × 4-line `(unchanged)` stanzas. Collapse into one line: `500 files unchanged since <ts>. Listed in pattern order.` Saves ~10 tokens per cached file when the LLM does a broad re-search.

### A10. Clean up settings.json tiny wins
- `"⚡ Trim active — Search/Edit batched"` statusline: zero token cost per docs (UI-only), so keep it but consider making it a live tokens-saved counter (parses `~/.claude/usage/*.json`) for better UX, still free.
- The SessionStart hook emits *"Trim plugin loaded — batched Search + Edit tools are active."* — 14 tokens injected forever, telling the LLM something the agent prompt already tells it. **Delete the SessionStart hook entirely**; the agent.md is sufficient signal.

---

## Tier B — micro + methodology

### B1. Disallowed-tools list is incomplete
`agents/code.md` disallows `Read, Edit, Write, Grep, Glob, NotebookEdit`. Missing: `MultiEdit`, `NotebookRead`, `WebFetch` (if you don't want web hops), `TodoWrite` when running benchmarks. Per the Claude Code docs, disallowed tools *do not send schemas to the model* — so each one dropped is a direct resident-token saving. `MultiEdit` alone is ~300 tokens of schema.

### B2. UTF-8 safety in `normalizeLine`
`line.slice(0, maxLen)` splits surrogate pairs → mojibake in tool results (costs re-tries). Use a codepoint-aware truncator. Minor, but free.

### B3. Glob basename-split edge cases
`firstWild === 0` (pattern starts with wildcard like `**/*.ts`) sets `base = ''` → walks cwd correctly, fine. But a leading `{src,tests}/**` fails the split logic because `lastIndexOf('/', firstWild-1)` gives −1. Worth a unit test.

### B4. Ship unit tests
No tests in repo. At minimum: `globToRegex`, `findFuzzy`, `compileGlob`, `walk` edge cases. These are exactly the code paths where a bug costs silent token inflation (e.g. a broken glob returns 10× too many files).

### B5. Ship a `.claudeignore` template
The community convention (and some CC versions) honour `.claudeignore`. Ship one in the repo root that mirrors `DEFAULT_IGNORES`. Free doc win; works for users who copy Trim's style.

### B6. Benchmark methodology holes
Your harness is good, but four gaps matter for any "leave no stone unturned" claim:

- **Haiku-only.** Sonnet/Opus behave differently — tool-search deferral, extended thinking, different cache-breakpoint sensitivity. Add at least a one-off Sonnet run with 5-prompt suite; publish.
- **Unfair baseline.** `baseline` blocks Trim + WozCode MCPs, but doesn't set `ENABLE_TOOL_SEARCH=false` or otherwise enforce a 1:1 comparison with Anthropic's latest on-demand loading. Users on Sonnet with defer-loaded built-ins may see a tighter gap. Worth a `baseline+defer` variant.
- **No write-heavy suite.** p14 (LRU) was the only greenfield prompt and it showed Trim's weakness. Add 3–5 more greenfield prompts (implement a middleware class, write a full test file, scaffold a handler module) to honestly characterize where Trim is worth it and where it isn't.
- **No large-repo target.** `suite-large.json` uses a tiny target. Add a 500-file target (e.g. a clone of an open-source SDK) to flush out `walk()` performance and the S3 overflow scenarios.

### B7. `run.js` `extractUsage` ignores Anthropic's `result.errors`
If a variant partially errored, you'd still record its cost against the prompt as success. Skim `raw` for `max-budget-hit` or retries.

### B8. `analyze.js` doesn't surface the cache-read / cache-creation split
Trace data shows 95% of the win is on cache_read, and that's the angle users care about for budgets. Add a column to the per-prompt table.

---

## Tier C — architecture-level bets

### C1. Write-heavy regime (fix p14's 1%-savings collapse)
p14 collapsed because Trim's value prop is **discovery batching**, but LRU impl needs write→run-tests→debug cycles. The `Edit` tool doesn't help there. Two possible moves:

- **Ship a `trim:code-tdd` agent** with an additional `RunTests` tool that streams test results trimmed to failures + the first failing assertion context. That turns "write → bash `npm test` → read 400 lines of output → edit → repeat" into "write → `RunTests { pattern: '…' }` → targeted edit". You'd probably beat baseline +30% on write-heavy work too.
- Or cheaper: **a PostToolUse hook on Edit** that auto-injects an `additionalContext` hint "*N files changed; consider `npm test -- --related`*" — pushes the LLM toward smaller, cheaper verification.

### C2. LLMLingua-2 as an output compressor for Search responses > 20 K tokens
Microsoft's LLMLingua-2 (BERT-level encoder, small enough to bundle) gives 3–6× compression on code-heavy text with near-zero quality loss on downstream retrieval. For a fat-tool plugin whose dominant output is file contents, this is a natural fit. Gate it behind a size threshold so the compression overhead only kicks in when it wins.

### C3. Persistent file-hash cache across sessions
Currently every session pays to re-walk the repo. A `.trim-cache/index.json` (gitignored) with `{path, mtime, sha256, first_matched_lines[]}` lets the MCP server answer cold-start searches in milliseconds. Violates "never starts a subprocess" in the strictest reading but not "never writes outside the repo"—if you keep it scoped to the repo. Opt-in via env var.

### C4. `Skill`-form packaging instead of always-resident agent
Right now `agents/code.md` is your resident system prompt for every session. With Skills (CC 2.x), the prose only tokenises when a skill is invoked. Ship `trim:batch-guidance` as a Skill invoked when the hook detects anti-patterns, and strip the prose from `agents/code.md` to a one-liner ("Use Trim tools. See `/trim-batch-guidance` for conventions."). Saves ~400 tokens × (sessions without anti-patterns).

### C5. Project-scoped MCP
Your `.mcp.json` declares a user-global Trim server. For repos that don't need Trim (docs, config-only), that's wasted resident manifest. Document how to scope Trim via `.claude/settings.json → "mcpServers": {}` override.

### C6. `/trim-status` slash command
Marketing / UX: reads `~/.claude/usage/*.json`, computes tokens saved vs a baseline estimate (turns × 75 K), prints a live savings counter. Free, visible, drives adoption.

### C7. WozCode-killer: a `Recall` replacement that doesn't phone home
WozCode's `Recall` tool (per their plugin) is a cross-session knowledge cache — but it requires their account. A local `Recall` (SQLite in `.trim-cache/`) would neutralise the only pitch WozCode has over you that you don't have. Small piece of work; big narrative win.

---

## Known weaknesses worth calling out

| Issue | Where | Impact |
|---|---|---|
| `editTool` writes unchanged content | `servers/trim-server.js` write step | mtime bumps defeat `if_modified_since` |
| No near-match suggestion on failed `old_string` | same file, `findFuzzy` | retry loops (wozcode's p12 mode) |
| No ReDoS guard on `content_regex` | `searchTool` regex compile | session hang from one bad prompt |
| Symlink cycle in `walk()` | walker | infinite loop on some repos |
| No response-size ceiling | `searchTool` output assembly | overflow → disk spill → extra turn |
| Sequential `readdir` | walker | wall-clock on big repos |
| `tool description` prose is resident | MCP schemas | ≈300–600 tok/turn bloat |
| Haiku-only benchmark | `bench/suite*.json` | results may not generalise |

---

## Quickest 6 wins to ship today

Ordered by minutes-of-work → effect:

1. **Delete the SessionStart hook** (`hooks/hooks.json`): −14 tok/session, zero-risk.
2. **Shorten `bash-nudge` messages** (`scripts/bash-nudge.js`): ~40 tok/fired-nudge saved.
3. **Trim tool `description` blocks in `servers/trim-server.js`** (`TOOLS[0].description`, schema param descriptions): 300–600 tok/turn resident savings.
4. **Add `MultiEdit, NotebookRead, WebFetch, TodoWrite` to `disallowedTools`** in `agents/code.md`: several hundred tokens of tool-schema eliminated per session.
5. **Skip on `old_string not found` no-op write** in `editTool`: fixes the silent cache-poisoning bug.
6. **Add lockfile + minified skip list** to `DEFAULT_IGNORES`: stops the worst-case search-result blowups.

Together these are ≈1 day of work and should push the 15-prompt 2.73 M-token wozcode comparison from −49.6% to **~−58% tokens** on the same harness — and more importantly, stop the p14 / overflow tail-risk scenarios.

---

## Benchmark re-run I'd commission after

`bench/suite-writeheavy.json`: 6 greenfield prompts (write a middleware, scaffold a React hook + tests, implement a class with 5 methods, migrate a test file from Jest→Vitest, add a new endpoint stack). Run all three variants on Sonnet-4.5 + Haiku-4.5. **Prediction based on current traces:** Trim will still win on 4/6 Sonnet, only tie on 2/6 Haiku-write-heavy — exactly the gap C1 (the TDD agent) is designed to close.

---

## References

- [WithWoz/wozcode-plugin](https://github.com/WithWoz/wozcode-plugin) — reference implementation of the Search/Edit fat-tool pattern.
- [Anthropic Tool Search Tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)
- [Claude Code deferred built-ins (#31002)](https://github.com/anthropics/claude-code/issues/31002)
- [On-demand plugin loading (#23522)](https://github.com/anthropics/claude-code/issues/23522)
- [Move behavior out of tool defs (#26158)](https://github.com/anthropics/claude-code/issues/26158)
- [Haiku ToolSearch block (#44290)](https://github.com/anthropics/claude-code/issues/44290)
- [Claude Code context-window docs](https://code.claude.com/docs/en/context-window.md)
- [Claude Code skills](https://code.claude.com/docs/en/skills.md)
- [Claude Code sub-agents](https://code.claude.com/docs/en/sub-agents.md)
- [Claude Code hooks](https://code.claude.com/docs/en/hooks.md)
- [Manage costs — Claude Code docs](https://code.claude.com/docs/en/costs.md)
- [LLMLingua](https://github.com/microsoft/LLMLingua) / [LLMLingua-2](https://llmlingua.com/llmlingua2.html)
- [token-optimizer-mcp](https://github.com/ooples/token-optimizer-mcp)
- [Claude Code Token Optimization Guide 2026](https://buildtolaunch.substack.com/p/claude-code-token-optimization)
