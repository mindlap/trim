# Search char-budget offload threshold investigation

Date: 2026-08-10

Claude Code version under test:

```text
$ command -v claude && claude --version
/usr/bin/claude
2.1.218 (Claude Code)
```

## Scope

Story #70 asked for an investigation report around the documented Claude Code MCP tool-output offload boundary for Trim `Search` responses. The relevant code is:

```js
// Kept comfortably below Claude Code's own MCP tool-output-to-file offload
// threshold (~120,000 chars trips it) so Search's own budget message is what
// the model sees, instead of an extra forced file-paging round trip.
const DEFAULT_SEARCH_CHAR_BUDGET = 80000;
```

No code behavior was changed for this investigation.

## Measurement Setup

The test generated known-size single-line files outside the repository and used the repository's real MCP server:

```text
$ node -e 'const fs=require("fs"); const dir="/tmp/trim-offload-measure"; fs.rmSync(dir,{recursive:true,force:true}); fs.mkdirSync(dir,{recursive:true}); for (const n of [10000,20000,40000,80000,100000,120000,150000]) fs.writeFileSync(`${dir}/size-${n}.txt`, "A".repeat(n)+"\n"); fs.writeFileSync("/tmp/trim-mcp.json", JSON.stringify({mcpServers:{core:{command:"node",args:["/workspace/code/servers/trim-server.js"]}}}, null, 2)); console.log("created /tmp/trim-offload-measure and /tmp/trim-mcp.json");'
created /tmp/trim-offload-measure and /tmp/trim-mcp.json
```

The intended live Claude Code probe was:

```text
$ claude -p --verbose --output-format stream-json --no-session-persistence --strict-mcp-config --mcp-config /tmp/trim-mcp.json --allowedTools mcp__core__Search --model claude-haiku-4-5 --max-budget-usd 1 'Use the mcp__core__Search tool exactly once. Read /tmp/trim-offload-measure/size-10000.txt with file_glob_patterns ["/tmp/trim-offload-measure/size-10000.txt"], output_mode "file_paths_with_content", response_char_budget 0, lines_per_file 0, max_line_length 0. Then answer with one short sentence: inline if you directly received the content, offloaded if Claude Code gave you a file reference instead.'
{"type":"system","subtype":"init",...,"mcp_servers":[{"name":"core","status":"pending"}],"model":"claude-haiku-4-5",...}
{"type":"assistant","message":{"content":[{"type":"text","text":"Not logged in - Please run /login"}],...},"error":"authentication_failed"}
{"is_error":true,"terminal_reason":"api_error","total_cost_usd":0,"result":"Not logged in - Please run /login",...}
```

Because this container has no Claude Code login or `ANTHROPIC_API_KEY`, Claude Code could initialize but could not execute a model turn that would call the MCP tool. That means the inline-vs-offloaded threshold could not be directly measured in this environment.

## Direct Search Output Evidence

To verify that the fixture and Trim server can produce the required response sizes, I called `servers/trim-server.js` directly over stdio JSON-RPC with `response_char_budget:0`, `lines_per_file:0`, and `max_line_length:0`.

Command:

```text
$ node --input-type=module -e '... spawn /workspace/code/servers/trim-server.js once per size and print summarized result metadata ...'
```

Observed output:

```jsonl
{"payload_chars":10000,"exit_code":0,"result_chars":10200,"budget_reached":false,"first_line":"Results as of 2026-08-10T09:28:05.888Z. Pass this value as if_modified_since on next search to skip unchanged files.","last_16":"AAAAAAAAAAAAAAA\n","stderr_chars":0}
{"payload_chars":20000,"exit_code":0,"result_chars":20201,"budget_reached":false,"first_line":"Results as of 2026-08-10T09:28:05.918Z. Pass this value as if_modified_since on next search to skip unchanged files.","last_16":"AAAAAAAAAAAAAAA\n","stderr_chars":0}
{"payload_chars":40000,"exit_code":0,"result_chars":40201,"budget_reached":false,"first_line":"Results as of 2026-08-10T09:28:05.953Z. Pass this value as if_modified_since on next search to skip unchanged files.","last_16":"AAAAAAAAAAAAAAA\n","stderr_chars":0}
{"payload_chars":80000,"exit_code":0,"result_chars":80201,"budget_reached":false,"first_line":"Results as of 2026-08-10T09:28:05.983Z. Pass this value as if_modified_since on next search to skip unchanged files.","last_16":"AAAAAAAAAAAAAAA\n","stderr_chars":0}
{"payload_chars":100000,"exit_code":0,"result_chars":100202,"budget_reached":false,"first_line":"Results as of 2026-08-10T09:28:06.040Z. Pass this value as if_modified_since on next search to skip unchanged files.","last_16":"AAAAAAAAAAAAAAA\n","stderr_chars":0}
{"payload_chars":120000,"exit_code":0,"result_chars":120203,"budget_reached":false,"first_line":"Results as of 2026-08-10T09:28:06.105Z. Pass this value as if_modified_since on next search to skip unchanged files.","last_16":"AAAAAAAAAAAAAAA\n","stderr_chars":0}
{"payload_chars":150000,"exit_code":0,"result_chars":150203,"budget_reached":false,"first_line":"Results as of 2026-08-10T09:28:06.170Z. Pass this value as if_modified_since on next search to skip unchanged files.","last_16":"AAAAAAAAAAAAAAA\n","stderr_chars":0}
```

Interpretation:

| Payload chars | Search result chars | Trim budget hit? |
| ---: | ---: | --- |
| 10,000 | 10,200 | No |
| 20,000 | 20,201 | No |
| 40,000 | 40,201 | No |
| 80,000 | 80,201 | No |
| 100,000 | 100,202 | No |
| 120,000 | 120,203 | No |
| 150,000 | 150,203 | No |

These direct MCP calls prove Search can generate the target response sizes. They do not prove Claude Code's client-side offload behavior because that behavior sits outside `servers/trim-server.js`.

## Threshold Finding

Measured client offload threshold: not determined in this environment.

What was measured:

- Claude Code 2.1.218 is installed.
- The live `claude -p` MCP probe fails before tool execution with `Not logged in - Please run /login`.
- Trim `Search` can produce direct MCP tool results of 10k, 20k, 40k, 80k, 100k, 120k, and 150k payload sizes, with serialized result lengths from 10,200 to 150,203 chars.

Because the actual Claude Code offload threshold remains unmeasured here, the existing `~120,000 chars` inline comment should still be treated as an unverified historical estimate, not a fresh measurement.

## Headroom Analysis for 80k

The default budget is `DEFAULT_SEARCH_CHAR_BUDGET = 80000`. In the direct measurement, an 80,000-char payload became an 80,201-char Search result after the timestamp, file header, size line, mtime, separators, and trailing newline were included.

Against the documented historical boundary of approximately 120,000 chars:

- Nominal headroom from default constant: `120,000 - 80,000 = 40,000 chars` or 33.3% of the historical boundary.
- Headroom using observed serialized Search result size: `120,000 - 80,201 = 39,799 chars` or 33.2%.
- If Claude Code's real boundary is still near 120k, 80k is safe and moderately conservative.
- If the boundary has dropped materially below 100k, 80k could be too tight once Search headers and multi-file overhead are included.
- If the boundary has risen well above 150k, 80k is conservative and may leave useful response capacity unused, but it still preserves the current user experience.

Judgment: keep 80k for now. Based on the historical 120k note, 80k has reasonable headroom; based on this run, there is not enough authenticated Claude Code evidence to justify raising or lowering it.

## Monitor Proposal

Use a lightweight authenticated Claude Code smoke test whenever Claude Code is upgraded, and at least monthly while the constant remains tied to Claude Code behavior.

Procedure:

1. Generate the `/tmp/trim-offload-measure` files and `/tmp/trim-mcp.json` config from the setup command above.
2. Run `claude -p --verbose --output-format stream-json --no-session-persistence --strict-mcp-config --mcp-config /tmp/trim-mcp.json --allowedTools mcp__core__Search --model claude-haiku-4-5 --max-budget-usd 1 '<prompt>'` for payload sizes bracketing the expected boundary, starting with `80000`, `100000`, `120000`, and `150000`.
3. Inspect the stream JSON around the tool result:
   - Inline means the `tool_result` content contains the Search text directly.
   - Offloaded means Claude Code replaces the result with a file reference or paging artifact.
4. Alert if 80k no longer returns inline, or if the first offloaded result is below 100k.

Suggested monitor command shape:

```text
for n in 80000 100000 120000 150000; do
  claude -p --verbose --output-format stream-json --no-session-persistence \
    --strict-mcp-config --mcp-config /tmp/trim-mcp.json \
    --allowedTools mcp__core__Search --model claude-haiku-4-5 --max-budget-usd 1 \
    "Use mcp__core__Search exactly once to read /tmp/trim-offload-measure/size-${n}.txt with response_char_budget 0, lines_per_file 0, max_line_length 0, and output_mode file_paths_with_content. Then answer only inline or offloaded based on how Claude Code delivered the tool result." \
    > "/tmp/trim-offload-${n}.jsonl"
done
```

Keep the monitor outside the normal test suite because it requires Claude Code authentication and may spend model budget. It is best suited for release checks, dependency-update checks, or a manual monthly maintenance run.

## Recommendation

- Do not change `DEFAULT_SEARCH_CHAR_BUDGET` in this PR. This investigation could not authenticate Claude Code, so it did not produce a fresh client-side offload threshold.
- Add a follow-up CLAUDE.md note once an authenticated run is available. The note should state that the default is tied to Claude Code's measured MCP offload threshold and should be rechecked after Claude Code upgrades.
- If a future authenticated monitor shows first offload at or below 100k chars, lower the default below 80k or reduce Search overhead.
- If a future authenticated monitor shows inline delivery through 150k chars on multiple Claude Code releases, consider raising the default only after weighing token cost and model usability.
