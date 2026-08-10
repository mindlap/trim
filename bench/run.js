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
import { readFile, writeFile, mkdir, stat, readdir, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

export function parseArgs(argv) {
  const a = { target: null, config: null, model: 'claude-sonnet-4-6', perRunBudgetUsd: 2, variants: 'baseline,trim', budgetUsd: 10, verbose: false, trials: 3, calibrate: false, tasks: null };
  for (let i = 2; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--target') a.target = resolve(argv[++i]);
    else if (v === '--config') a.config = resolve(argv[++i]);
    else if (v === '--model') a.model = argv[++i];
    else if (v === '--per-run-budget') a.perRunBudgetUsd = parseFloat(argv[++i]);
    else if (v === '--variants') a.variants = argv[++i];
    else if (v === '--budget') a.budgetUsd = parseFloat(argv[++i]);
    else if (v === '--trials') a.trials = parseInt(argv[++i], 10);
    else if (v === '--calibrate') a.calibrate = true;
    else if (v === '--task') a.tasks = parseTaskIds(argv[++i]);
    else if (v === '--verbose' || v === '-v') a.verbose = true;
    else if (v === '--help' || v === '-h') { printHelp(); process.exit(0); }
    else { console.error(`Unknown arg: ${v}`); process.exit(2); }
  }
  if (!a.target) { console.error('--target <repo-path> is required'); process.exit(2); }
  if (!a.config) { console.error('--config <json-path> is required'); process.exit(2); }
  if (!Number.isFinite(a.trials) || a.trials < 1) a.trials = 1;
  return a;
}

export function parseTaskIds(value) {
  const ids = String(value || '').split(',').map(s => s.trim()).filter(Boolean);
  return ids.length ? new Set(ids) : null;
}

export function promptId(e, i) {
  return typeof e === 'string' ? `p${i}` : (e.id || `p${i}`);
}

export function filterSuitePrompts(prompts, tasks) {
  if (!tasks) return prompts;

  const selected = [];
  const found = new Set();
  for (let i = 0; i < prompts.length; i++) {
    const id = promptId(prompts[i], i);
    if (tasks.has(id)) {
      selected.push(prompts[i]);
      found.add(id);
    }
  }

  const missing = [...tasks].filter(id => !found.has(id));
  if (missing.length) {
    const valid = prompts.map((prompt, i) => promptId(prompt, i));
    throw new Error(`Unknown task id${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}. Valid task ids: ${valid.join(', ')}`);
  }
  return selected;
}

function printHelp() {
  process.stdout.write(`Usage: node bench/run.js --target <repo> --config <suite.json> [options]\n\nOptions:\n  --model <id>            Model ID (default: claude-sonnet-4-6)\n  --per-run-budget <usd>  Per-run --max-budget-usd cap (default: 2)\n  --variants a,b          Which variants to run (default: baseline,trim)\n  --budget <usd>          Abort if cumulative cost exceeds this (default: 10)\n  --trials N              Repeat each task x variant N times for pass@1 (default: 3)\n  --calibrate             Run a no-op prompt per variant first to record token floor\n  --task <id[,id...]>     Run only matching task ids, preserving suite order\n  --verbose               Stream claude output live\n`);
}

// ── Statistics helpers (pure JS) ──────────────────────────────────────────────
function mean(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0; }

// Wilson score interval (95%) for a binomial proportion. Returns {lo, hi}.
function wilson95(successes, n) {
  if (n === 0) return { lo: 0, hi: 0 };
  const z = 1.959963984540054; // 97.5th percentile of N(0,1)
  const phat = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (phat + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((phat * (1 - phat) + z2 / (4 * n)) / n)) / denom;
  return { lo: Math.max(0, center - margin), hi: Math.min(1, center + margin) };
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
  // Keep installed deps (venv / node_modules / caches) across resets so we
  // don't re-install per task/trial — the harness installs them once.
  const r2 = await sh('git', ['-C', target, 'clean', '-fd',
    '-e', 'node_modules', '-e', '.venv', '-e', '__pycache__',
    '-e', '.pytest_cache', '-e', 'dist']);
  if (r2.code !== 0) throw new Error(`git clean failed:\n${r2.stderr}`);
}

// Recursively copy <srcDir>/** into <destDir>, preserving relative paths.
async function copyTree(srcDir, destDir) {
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const e of entries) {
    const s = join(srcDir, e.name);
    const d = join(destDir, e.name);
    if (e.isDirectory()) {
      await mkdir(d, { recursive: true });
      await copyTree(s, d);
    } else if (e.isFile()) {
      await mkdir(dirname(d), { recursive: true });
      await copyFile(s, d);
    }
  }
}

// Copy a task's hidden oracle subtree into the target root, then run its
// test_cmd + regression_cmd from the target root. Resolved iff both exit 0.
async function runOracle(task, target) {
  const out = { resolved: false, regression_ok: false, oracle_tail: '' };
  if (!task || !task.oracle_dir) return out;
  const oracleSrc = resolve(ROOT, task.oracle_dir);
  if (existsSync(oracleSrc)) {
    // Stage the hidden oracle subtree at the target root so each grading test lands in
    // its final location (e.g. backend/tests/<oracle>.py, frontend/src/components/<oracle>.tsx).
    // The agent never saw these files; gitReset() removes them again before the next run.
    // test_cmd then just runs the already-staged test — no copying in the suite itself.
    await copyTree(oracleSrc, target);
  }
  let tail = '';
  let testOk = false, regOk = false;
  if (task.test_cmd) {
    const r = await sh('bash', ['-lc', task.test_cmd], { cwd: target });
    testOk = r.code === 0;
    tail += `$ ${task.test_cmd}\n[exit ${r.code}]\n${(r.stdout + r.stderr).slice(-1500)}\n`;
  }
  if (task.regression_cmd) {
    const r = await sh('bash', ['-lc', task.regression_cmd], { cwd: target });
    regOk = r.code === 0;
    tail += `$ ${task.regression_cmd}\n[exit ${r.code}]\n${(r.stdout + r.stderr).slice(-1500)}\n`;
  }
  out.regression_ok = regOk;
  out.resolved = testOk && regOk;
  out.oracle_tail = tail.slice(-4000);
  return out;
}

async function assertGitRepo(target) {
  if (!existsSync(target)) throw new Error(`target does not exist: ${target}`);
  const r = await sh('git', ['-C', target, 'rev-parse', '--git-dir']);
  if (r.code !== 0) throw new Error(`target is not a git repo: ${target}`);
}

// ── Variant definitions ────────────────────────────────────────────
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
    // Force built-in tools only — block Trim MCP tools.
    base.push('--disallowedTools', TRIM_TOOLS.join(','));
  } else if (variant === 'trim') {
    // Session-only load of Trim plugin.
    base.push('--plugin-dir', ROOT);
    base.push('--agent', 'trim:code');
    base.push('--allowedTools', [...TRIM_TOOLS, 'Bash'].join(','));
    base.push('--disallowedTools', BUILTIN_FILE_TOOLS.join(','));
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
    // A run that ended because it hit the per-run budget cap is "confounded":
    // its token/cost numbers reflect a truncated trajectory, not real work.
    confounded: result.subtype !== 'success' && /budget|max.?turns|limit/i.test(String(result.subtype || '')),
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

// Calibration: run a no-op prompt once per variant to measure the input-token
// floor (MCP schema overhead) the model pays before doing any real work.
async function calibrate(variants, cfg, traceDir) {
  const cal = {};
  for (const variant of variants) {
    await gitReset(cfg.target);
    const r = await runOne(variant, 'Reply DONE and stop.', cfg);
    await writeFile(join(traceDir, `calib-${variant}.json`), JSON.stringify(r, null, 2));
    cal[variant] = {
      input_tokens: r.usage?.input_tokens ?? null,
      cache_creation: r.usage?.cache_creation ?? null,
      cache_read: r.usage?.cache_read ?? null,
      total_billable: r.usage?.total_billable ?? null,
      cost_usd: r.usage?.cost_usd ?? null,
    };
    process.stderr.write(`  [calibrate] ${variant}: input_floor=${cal[variant].input_tokens ?? '?'} billable=${cal[variant].total_billable ?? '?'}\n`);
  }
  return cal;
}

// Collapse per-trial records for one (task,variant) into a mean aggregate plus
// the raw trials (for traceability) and the per-task pass@1 + Wilson CI.
function aggregateTrials(trials) {
  const valid = trials.filter(t => !t.error);
  const n = valid.length;
  const avg = (k) => (n ? valid.reduce((a, r) => a + (r[k] || 0), 0) / n : 0);
  const resolvedArr = valid.map(t => (t.resolved ? 1 : 0));
  const nResolved = resolvedArr.reduce((a, b) => a + b, 0);
  const ci = wilson95(nResolved, n);
  return {
    n,
    trials,
    resolved_trials: resolvedArr,
    resolved: nResolved,
    pass_at_1: +mean(resolvedArr).toFixed(4),
    resolved_ci: { lo: +ci.lo.toFixed(4), hi: +ci.hi.toFixed(4) },
    confounded: valid.filter(t => t.confounded).length,
    success: valid.filter(t => t.success).length,
    // Means across trials so the totals table is per-task comparable.
    cost_usd: +avg('cost_usd').toFixed(4),
    duration_ms: Math.round(avg('duration_ms')),
    num_turns: Math.round(avg('num_turns')),
    input_tokens: Math.round(avg('input_tokens')),
    output_tokens: Math.round(avg('output_tokens')),
    cache_creation: Math.round(avg('cache_creation')),
    cache_read: Math.round(avg('cache_read')),
    total_billable: Math.round(avg('total_billable')),
    // First valid trace for tool-pattern inspection by analyze.js.
    trace: valid[0]?.trace || trials[0]?.trace || null,
    error: n === 0 ? 'no valid trials' : undefined,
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
  try {
    suite.prompts = filterSuitePrompts(suite.prompts, cfg.tasks);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  cfg.model = cfg.model || suite.model || null;
  cfg.perRunBudgetUsd = suite.perRunBudgetUsd || cfg.perRunBudgetUsd;

  const variants = cfg.variants.split(',').map(s => s.trim()).filter(Boolean);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const traceDir = join(ROOT, 'bench', 'traces', ts);
  await mkdir(traceDir, { recursive: true });

  const report = { ts, target: cfg.target, model: cfg.model, perRunBudgetUsd: cfg.perRunBudgetUsd, trials: cfg.trials, suite: suite.suite || null, variants, prompts: [], totals: {} };
  let cumCost = 0;

  if (cfg.calibrate) {
    process.stderr.write(`\n── calibration (no-op prompt) ──\n`);
    report.calibration = await calibrate(variants, cfg, traceDir);
  }

  // suite.prompts entries may be bare strings (back-compat) or task objects.
  const promptText = (e) => (typeof e === 'string' ? e : e.prompt);

  outer:
  for (let i = 0; i < suite.prompts.length; i++) {
    const task = suite.prompts[i];
    const text = promptText(task);
    const id = promptId(task, i);
    const meta = typeof task === 'object'
      ? { id: task.id ?? id, area: task.area ?? null, kind: task.kind ?? null }
      : { id };
    const entry = { idx: i, ...meta, prompt: text, runs: {} };
    for (const variant of variants) {
      // Per-trial records: token usage + resolved boolean.
      const trials = [];
      for (let k = 0; k < cfg.trials; k++) {
        process.stderr.write(`\n── ${i + 1}/${suite.prompts.length} ${meta.id} — ${variant} (trial ${k + 1}/${cfg.trials}) ──\n${text.slice(0, 140)}${text.length > 140 ? '…' : ''}\n`);
        await gitReset(cfg.target);
        const r = await runOne(variant, text, cfg);
        const tracePath = join(traceDir, `p${i}-${variant}-t${k}.json`);
        await writeFile(tracePath, JSON.stringify(r, null, 2));
        const u = r.usage || { error: 'no usage', exit: r.exit_code, stderr_tail: r.stderr_tail };
        u.trace = tracePath;
        // Grade with the hidden oracle (only for task-object suites).
        let oracle = { resolved: false, regression_ok: false, oracle_tail: '' };
        if (typeof task === 'object' && task.oracle_dir) {
          try { oracle = await runOracle(task, cfg.target); }
          catch (e) { oracle.oracle_tail = `oracle error: ${e.message}`; }
        }
        u.resolved = oracle.resolved;
        u.regression_ok = oracle.regression_ok;
        u.oracle_tail = oracle.oracle_tail;
        trials.push(u);
        if (u.cost_usd) cumCost += u.cost_usd;
        process.stderr.write(`  cost=$${(u.cost_usd ?? 0).toFixed(4)} turns=${u.num_turns ?? '?'} toks=${u.total_billable ?? '?'} resolved=${u.resolved ? 'Y' : 'n'} ${u.confounded ? '(confounded)' : (u.success ? 'ok' : '⚠️')}\n`);
        if (cumCost > cfg.budgetUsd) {
          process.stderr.write(`\n❗ Budget cap $${cfg.budgetUsd} hit (cumulative $${cumCost.toFixed(2)}). Aborting.\n`);
          report.aborted_at = { prompt_idx: i, variant, trial: k };
          entry.runs[variant] = aggregateTrials(trials);
          report.prompts.push(entry);
          break outer;
        }
      }
      entry.runs[variant] = aggregateTrials(trials);
    }
    report.prompts.push(entry);
  }

  // Aggregate totals per variant across all (task) runs.
  for (const variant of variants) {
    const aggs = report.prompts.map(p => p.runs[variant]).filter(a => a && a.n);
    const allTrials = [];
    for (const p of report.prompts) {
      const a = p.runs[variant];
      if (a && a.trials) for (const t of a.trials) allTrials.push(t);
    }
    const valid = allTrials.filter(t => !t.error);
    const sum = (k) => valid.reduce((acc, r) => acc + (r[k] || 0), 0);
    const resolvedArr = valid.map(t => (t.resolved ? 1 : 0));
    const nResolved = resolvedArr.reduce((a, b) => a + b, 0);
    const ci = wilson95(nResolved, valid.length);
    report.totals[variant] = {
      runs: valid.length,
      success: valid.filter(r => r.success).length,
      confounded: valid.filter(r => r.confounded).length,
      resolved: nResolved,
      resolved_rate: +mean(resolvedArr).toFixed(4),
      resolved_ci: { lo: +ci.lo.toFixed(4), hi: +ci.hi.toFixed(4) },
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
        // resolved-rate must NOT drop for a token win to count.
        resolved_rate: +(t.resolved_rate - b.resolved_rate).toFixed(4),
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
    const rr = (t.resolved_rate * 100).toFixed(0);
    const ciStr = `[${(t.resolved_ci.lo * 100).toFixed(0)}–${(t.resolved_ci.hi * 100).toFixed(0)}]`;
    process.stderr.write(`${v.padEnd(10)} resolved=${rr}% ${ciStr} cost=$${t.cost_usd.toFixed(4)} turns=${t.num_turns} tokens=${t.total_billable} conf=${t.confounded} success=${t.success}/${t.runs}\n`);
    if (t.delta_vs_baseline) {
      const d = t.delta_vs_baseline;
      process.stderr.write(`   Δ resolved: ${d.resolved_rate >= 0 ? '+' : ''}${(d.resolved_rate * 100).toFixed(0)}%  cost: $${d.cost_usd.toFixed(4)} (${d.cost_pct}%)  turns: ${d.turns} (${d.turns_pct}%)  tokens: ${d.tokens} (${d.tokens_pct}%)\n`);
    }
  }
  process.stderr.write(`\nRule: Trim wins only if resolved-rate does not drop while tokens fall.\n`);
  process.stderr.write(`\nTraces: ${traceDir}\nReport: ${reportPath}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => { console.error(err); process.exit(1); });
}
