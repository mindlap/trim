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
  cat:   'Prefer Search (batched read).',
  head:  'Prefer Search + lines_per_file.',
  tail:  'Prefer Search + #line-range suffix.',
  less:  'Prefer Search (tool-call, not TTY).',
  more:  'Prefer Search (tool-call, not TTY).',
  rg:    'Prefer Search (glob + regex in one call).',
  grep:  'Prefer Search (glob + regex in one call).',
  egrep: 'Prefer Search (glob + regex in one call).',
  fgrep: 'Prefer Search (glob + regex in one call).',
  find:  'Prefer Search (file_glob_patterns).',
  fd:    'Prefer Search (file_glob_patterns).',
  ls:    'Prefer Search (file_paths_only).',
}[tool];

process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    additionalContext: `Trim: \`${tool}\` → ${hint}`,
  },
}));
