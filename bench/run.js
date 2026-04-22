#!/usr/bin/env node
// Trim benchmark harness.
//
// For each prompt in the suite, runs `claude -p` twice on a git-reset-clean
// copy of the target repo: once with built-in tools only (baseline), once with
// Trim active (variant). Captures Anthropic-reported token usage, turn count,
// wall-clock time, and cost from the `claude --output-format json` result.
//
// Writes full traces + aggregate report to the bench/ directory.

import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function parseArgs(argv) {
  const a = { target: null, config: null, model: 'claude-haiku-4-5-20251001', perRunBudgetUsd: 2, variants: 'baseline,trim', budgetUsd: 10, verbose: false };
  for (let i = 2; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--target') a.target = resolve(argv[++i]);
    else if (v === '--config') a.config = resolve(argv[++i]);
    else if (v === '--model') a.model = argv[++i];
    else if (v === '--per-run-budget') a.perRunBudgetUsd = parseFloat(argv[++i]);
    else if (v === '--variants') a.variants = argv[++i];
    else if (v === '--budget') a.budgetUsd = parseFloat(argv[++i]);
    else if (v === '--verbose' || v === '-v') a.verbose = true;
    else if (v === '--help' || v === '-h') { printHelp(); process.exit(0); }
    else { console.error(`Unknown arg: ${v}`); process.exit(2); }
  }
  if (!a.target) { console.error('--target <repo-path> is required'); process.exit(2); }
  if (!a.config) { console.error('--config <json-path> is required'); process.exit(2); }
  return a;
}

function printHelp() {
  process.stdout.write(`Usage: node bench/run.js --target <repo> --config <suite.json> [options]\n\nOptions:\n  --model <id>            Model ID (default: claude-haiku-4-5-20251001, cheap for iteration)\n  --per-run-budget <usd>  Per-run --max-budget-usd cap (default: 2)\n  --variants a,b          Which variants to run (default: baseline,trim)\n  --budget <usd>          Abort if cumulative cost exceeds this (default: 10)\n  --verbose               Stream claude output live\n`);
}

function sh(cmd, args, opts = {}) {
  return new Promise((resolveP, rejectP) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let out = '', err = '';
    p.stdout.on('data', d => {
      out += d;
      if (opts.tee) process.stderr.write(d);
    });
    p.stderr.on('data', d => { err += d; if (opts.tee) process.stderr.write(d); });
    p.on('close', code => resolveP({ code, stdout: out, stderr: err }));
    p.on('error', rejectP);
  });
}

async function gitReset(target) {
  const r1 = await sh('git', ['-C', target, 'reset', '--hard', 'HEAD']);
  if (r1.code !== 0) throw new Error(`git reset failed:\n${r1.stderr}`);
  const r2 = await sh('git', ['-C', target, 'clean', '-fd']);
  if (r2.code !== 0) throw new Error(`git clean failed:\n${r2.stderr}`);
}

async function assertGitRepo(target) {
  if (!existsSync(target)) throw new Error(`target does not exist: ${target}`);
  const r = await sh('git', ['-C', target, 'rev-parse', '--git-dir']);
  if (r.code !== 0) throw new Error(`target is not a git repo: ${target}`);
}

// ── Variant definitions ────────────────────────────────────────────
const WOZCODE_TOOLS = ['mcp__plugin_woz_code__Search', 'mcp__plugin_woz_code__Edit', 'mcp__plugin_woz_code__Sql', 'mcp__plugin_woz_code__Recall', 'mcp__plugin_woz_code__Bash'];
const TRIM_TOOLS = ['mcp__plugin_trim_core__Search', 'mcp__plugin_trim_core__Edit'];
const BUILTIN_FILE_TOOLS = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'NotebookEdit'];

function claudeArgsFor(variant, prompt, cfg) {
  const base = [
    '-p', prompt,
    '--output-format', 'json',
    '--permission-mode', 'acceptEdits',
    '--max-budget-usd', String(cfg.perRunBudgetUsd),
  ];
  if (cfg.model) base.push('--model', cfg.model);
  if (variant === 'baseline') {
    // Force built-in tools only — block every plugin MCP we know about.
    const disallow = [...WOZCODE_TOOLS, ...TRIM_TOOLS].join(',');
    base.push('--disallowedTools', disallow);
  } else if (variant === 'trim') {
    // Session-only load of Trim plugin; user's other plugins stay installed but we block their tools.
    base.push('--plugin-dir', ROOT);
    base.push('--agent', 'trim:code');
    base.push('--allowedTools', [...TRIM_TOOLS, 'Bash'].join(','));
    base.push('--disallowedTools', [...BUILTIN_FILE_TOOLS, ...WOZCODE_TOOLS].join(','));
  } else if (variant === 'wozcode') {
    // Reference comparison. Requires WozCode plugin already installed in user config.
    base.push('--agent', 'woz:code');
    base.push('--allowedTools', [...WOZCODE_TOOLS, 'Bash'].join(','));
    base.push('--disallowedTools', [...BUILTIN_FILE_TOOLS, ...TRIM_TOOLS].join(','));
  } else {
    throw new Error(`unknown variant: ${variant}`);
  }
  return base;
}

function extractUsage(eventsArray) {
  // `claude -p --output-format json` emits an ARRAY of events. The final
  // element is the `result` event with aggregate usage + cost.
  if (!Array.isArray(eventsArray)) return null;
  const result = eventsArray.find(e => e?.type === 'result') || eventsArray[eventsArray.length - 1];
  if (!result || result.type !== 'result') return null;
  // Real per-model usage lives in modelUsage; top-level `usage` is often zeroed.
  const mu = result.modelUsage || {};
  let input = 0, output = 0, cacheCreate = 0, cacheRead = 0;
  for (const m of Object.values(mu)) {
    input += m.inputTokens || 0;
    output += m.outputTokens || 0;
    cacheCreate += m.cacheCreationInputTokens || 0;
    cacheRead += m.cacheReadInputTokens || 0;
  }
  return {
    success: result.subtype === 'success',
    subtype: result.subtype,
    cost_usd: result.total_cost_usd ?? 0,
    duration_ms: result.duration_ms ?? 0,
    num_turns: result.num_turns ?? 0,
    input_tokens: input,
    output_tokens: output,
    cache_creation: cacheCreate,
    cache_read: cacheRead,
    total_billable: input + output + cacheCreate + cacheRead,
    models: Object.keys(mu),
    errors: Array.isArray(result.errors) ? result.errors : null,
    result_text: typeof result.result === 'string' ? result.result.slice(0, 500) : null,
  };
}

async function runOne(variant, prompt, cfg) {
  const t0 = Date.now();
  const args = claudeArgsFor(variant, prompt, cfg);
  if (cfg.verbose) process.stderr.write(`\n[${variant}] claude ${args.map(a => a.length > 80 ? a.slice(0, 80) + '…' : a).join(' ')}\n`);
  const res = await sh('claude', args, { cwd: cfg.target, tee: cfg.verbose });
  const dtMs = Date.now() - t0;
  let parsed = null;
  try { parsed = JSON.parse(res.stdout); }
  catch { parsed = { parse_error: true, raw_stdout: res.stdout.slice(-2000) }; }
  return {
    variant,
    exit_code: res.code,
    harness_duration_ms: dtMs,
    stderr_tail: res.stderr.slice(-2000),
    raw: parsed,
    usage: parsed?.parse_error ? null : extractUsage(parsed),
  };
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  const cfg = parseArgs(process.argv);
  await assertGitRepo(cfg.target);
  // Unconditional reset on entry so residue from prior runs doesn't block us.
  await gitReset(cfg.target);
  const suite = JSON.parse(await readFile(cfg.config, 'utf8'));
  if (!Array.isArray(suite.prompts) || suite.prompts.length === 0) {
    console.error('config.prompts must be a non-empty array'); process.exit(2);
  }
  cfg.model = cfg.model || suite.model || null;
  cfg.perRunBudgetUsd = suite.perRunBudgetUsd || cfg.perRunBudgetUsd;

  const variants = cfg.variants.split(',').map(s => s.trim()).filter(Boolean);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const traceDir = join(ROOT, 'bench', 'traces', ts);
  await mkdir(traceDir, { recursive: true });

  const report = { ts, target: cfg.target, model: cfg.model, perRunBudgetUsd: cfg.perRunBudgetUsd, variants, prompts: [], totals: {} };
  let cumCost = 0;

  for (let i = 0; i < suite.prompts.length; i++) {
    const prompt = suite.prompts[i];
    const entry = { idx: i, prompt, runs: {} };
    for (const variant of variants) {
      process.stderr.write(`\n── prompt ${i + 1}/${suite.prompts.length} — ${variant} ──\n${prompt.slice(0, 160)}${prompt.length > 160 ? '…' : ''}\n`);
      await gitReset(cfg.target);
      const r = await runOne(variant, prompt, cfg);
      const tracePath = join(traceDir, `p${i}-${variant}.json`);
      await writeFile(tracePath, JSON.stringify(r, null, 2));
      entry.runs[variant] = r.usage || { error: 'no usage', exit: r.exit_code, stderr_tail: r.stderr_tail };
      entry.runs[variant].trace = tracePath;
      if (r.usage?.cost_usd) cumCost += r.usage.cost_usd;
      process.stderr.write(`  cost=$${(r.usage?.cost_usd ?? 0).toFixed(4)} turns=${r.usage?.num_turns ?? '?'} toks=${r.usage?.total_billable ?? '?'} ${r.usage?.success ? 'ok' : '⚠️'}\n`);
      if (cumCost > cfg.budgetUsd) {
        process.stderr.write(`\n❗ Budget cap $${cfg.budgetUsd} hit (cumulative $${cumCost.toFixed(2)}). Aborting.\n`);
        report.aborted_at = { prompt_idx: i, variant };
        break;
      }
    }
    report.prompts.push(entry);
    if (report.aborted_at) break;
  }

  // Aggregate totals per variant.
  for (const variant of variants) {
    const rs = report.prompts.map(p => p.runs[variant]).filter(r => r && !r.error);
    const sum = (k) => rs.reduce((a, r) => a + (r[k] || 0), 0);
    report.totals[variant] = {
      runs: rs.length,
      success: rs.filter(r => r.success).length,
      cost_usd: +sum('cost_usd').toFixed(4),
      duration_ms: sum('duration_ms'),
      num_turns: sum('num_turns'),
      input_tokens: sum('input_tokens'),
      output_tokens: sum('output_tokens'),
      cache_creation: sum('cache_creation'),
      cache_read: sum('cache_read'),
      total_billable: sum('total_billable'),
    };
  }

  // Deltas (vs baseline, if present).
  if (report.totals.baseline) {
    const b = report.totals.baseline;
    for (const v of variants) {
      if (v === 'baseline') continue;
      const t = report.totals[v];
      if (!t) continue;
      t.delta_vs_baseline = {
        cost_usd: +(b.cost_usd - t.cost_usd).toFixed(4),
        cost_pct: b.cost_usd > 0 ? +(((b.cost_usd - t.cost_usd) / b.cost_usd) * 100).toFixed(1) : 0,
        turns: b.num_turns - t.num_turns,
        turns_pct: b.num_turns > 0 ? +(((b.num_turns - t.num_turns) / b.num_turns) * 100).toFixed(1) : 0,
        tokens: b.total_billable - t.total_billable,
        tokens_pct: b.total_billable > 0 ? +(((b.total_billable - t.total_billable) / b.total_billable) * 100).toFixed(1) : 0,
        duration_ms: b.duration_ms - t.duration_ms,
      };
    }
  }

  const reportPath = join(traceDir, 'report.json');
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  const latest = join(ROOT, 'bench', 'report.json');
  await writeFile(latest, JSON.stringify(report, null, 2));

  // Human summary.
  process.stderr.write(`\n── REPORT ──\n`);
  for (const v of variants) {
    const t = report.totals[v];
    if (!t) continue;
    process.stderr.write(`${v.padEnd(10)} cost=$${t.cost_usd.toFixed(4)} turns=${t.num_turns} tokens=${t.total_billable} dur=${(t.duration_ms / 1000).toFixed(1)}s success=${t.success}/${t.runs}\n`);
    if (t.delta_vs_baseline) {
      const d = t.delta_vs_baseline;
      process.stderr.write(`   Δ saved: $${d.cost_usd.toFixed(4)} (${d.cost_pct}%)  turns: ${d.turns} (${d.turns_pct}%)  tokens: ${d.tokens} (${d.tokens_pct}%)  time: ${(d.duration_ms / 1000).toFixed(1)}s\n`);
    }
  }
  process.stderr.write(`\nTraces: ${traceDir}\nReport: ${reportPath}\n`);
}

main().catch(err => { console.error(err); process.exit(1); });
