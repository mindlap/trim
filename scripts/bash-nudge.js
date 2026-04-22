#!/usr/bin/env node
// PreToolUse hook for Bash. Inspects the command and nudges toward Search/Edit
// when the LLM is about to cat/grep/find/rg/ls for discovery or reading.
// Never blocks — only injects additionalContext to steer the next turn.
// NO telemetry, NO network.

import { readFileSync } from 'node:fs';

// Opt-out: `TRIM_NUDGE=0 claude ...` disables this hook for one session
// without uninstalling the plugin.
if (process.env.TRIM_NUDGE === '0') process.exit(0);

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  process.exit(0);
}

const cmd = input?.tool_input?.command || '';
if (!cmd) process.exit(0);

// Strip quoted strings and comments to avoid false positives.
const scrubbed = cmd
  .replace(/'[^']*'/g, '""')
  .replace(/"[^"]*"/g, '""')
  .replace(/#.*$/gm, '');

// Binary names used for discovery/reading.
const BAD = /(?:^|[\s|;&()`])(cat|head|tail|less|more|rg|grep|egrep|fgrep|find|fd|ls)(?=\s|$|\|)/;
const m = scrubbed.match(BAD);
if (!m) process.exit(0);

const tool = m[1];
const hint = {
  cat: 'Use mcp__plugin_trim_core__Search with output_mode="file_paths_with_content" to read files — it batches discovery and reads in one call.',
  head: 'Use Search with output_mode="file_paths_with_content" and lines_per_file to cap output.',
  tail: 'Use Search with output_mode="file_paths_with_content" and a #line-range suffix on file_glob_patterns to target the bottom of a file.',
  less: 'Use Search to read files — stream viewers are not needed in tool-call workflows.',
  more: 'Use Search to read files — stream viewers are not needed in tool-call workflows.',
  rg: 'Use mcp__plugin_trim_core__Search with file_glob_patterns + content_regex to combine glob + grep in one call.',
  grep: 'Use mcp__plugin_trim_core__Search with file_glob_patterns + content_regex to combine glob + grep in one call.',
  egrep: 'Use mcp__plugin_trim_core__Search with file_glob_patterns + content_regex.',
  fgrep: 'Use mcp__plugin_trim_core__Search with file_glob_patterns + content_regex.',
  find: 'Use mcp__plugin_trim_core__Search with file_glob_patterns to discover files.',
  fd: 'Use mcp__plugin_trim_core__Search with file_glob_patterns to discover files.',
  ls: 'Use Search with output_mode="file_paths_only" and a glob like dir/**/* to list files.',
}[tool];

process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    additionalContext: `Trim nudge: \`${tool}\` used for discovery/reading. ${hint}`,
  },
}));
