#!/usr/bin/env node
// Summarize a Trim benchmark report + traces: per-prompt tool-call pattern,
// token breakdown, and the biggest regressions for the Karpathy-loop diagnose step.
//
// Usage: node bench/analyze.js [<report.json>]  (defaults to bench/report.json)

import { readFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function toolSummary(events) {
  const counts = {};
  const tokensPerTool = {};
  for (const e of events) {
    if (e?.type !== 'assistant') continue;
    const content = e?.message?.content || [];
    for (const c of content) {
      if (c.type !== 'tool_use') continue;
      const name = c.name || 'unknown';
      counts[name] = (counts[name] || 0) + 1;
    }
    // Attribute output tokens to the previous assistant message's tool-uses.
    const u = e?.message?.usage;
    if (u) {
      for (const c of content) {
        if (c.type !== 'tool_use') continue;
        tokensPerTool[c.name] = (tokensPerTool[c.name] || 0) + (u.output_tokens || 0);
      }
    }
  }
  return { counts, tokensPerTool };
}

async function loadTrace(path) {
  try {
    const text = await readFile(path, 'utf8');
    const obj = JSON.parse(text);
    // Our harness wraps the raw claude output inside a { raw: [...] } envelope.
    return Array.isArray(obj?.raw) ? obj.raw : (Array.isArray(obj) ? obj : null);
  } catch { return null; }
}

function fmtNum(n) { return n?.toLocaleString?.() ?? String(n); }

async function main() {
  const reportPath = resolve(process.argv[2] || join(ROOT, 'bench', 'report.json'));
  const report = JSON.parse(await readFile(reportPath, 'utf8'));

  process.stdout.write(`\n=== Trim benchmark report: ${reportPath} ===\n`);
  process.stdout.write(`target: ${report.target}\n`);
  process.stdout.write(`model:  ${report.model}\n`);
  process.stdout.write(`prompts: ${report.prompts.length}\n\n`);

  const pct = (x) => (x == null ? '  ?  ' : `${(x * 100).toFixed(0)}%`);
  const ciStr = (t) => (t.resolved_ci ? `[${(t.resolved_ci.lo * 100).toFixed(0)}-${(t.resolved_ci.hi * 100).toFixed(0)}]` : '');

  // Totals table — RESOLVED-RATE leads (quality before tokens).
  process.stdout.write('VARIANT     RESOLVED      COST       TURNS  TOKENS      CACHE_RD    CACHE_CR    DUR(s)\n');
  for (const [variant, t] of Object.entries(report.totals)) {
    const rr = `${pct(t.resolved_rate).padStart(4)} ${ciStr(t)}`.padEnd(13);
    process.stdout.write(
      `${variant.padEnd(11)} ${rr} $${t.cost_usd.toFixed(4).padStart(8)}  ${String(t.num_turns).padStart(5)}  ${fmtNum(t.total_billable).padStart(10)}  ${fmtNum(t.cache_read || 0).padStart(10)}  ${fmtNum(t.cache_creation || 0).padStart(10)}  ${(t.duration_ms / 1000).toFixed(1).padStart(6)}\n`
    );
    if (t.delta_vs_baseline) {
      const d = t.delta_vs_baseline;
      const costSign = d.cost_usd >= 0 ? 'saved' : 'COST+';
      const dRR = d.resolved_rate ?? 0;
      process.stdout.write(
        `  vs baseline: resolved ${dRR >= 0 ? '+' : ''}${(dRR * 100).toFixed(0)}%  ${costSign} $${Math.abs(d.cost_usd).toFixed(4)} (${d.cost_pct >= 0 ? '-' : '+'}${Math.abs(d.cost_pct)}%)  turns ${d.turns >= 0 ? '-' : '+'}${Math.abs(d.turns)} (${d.turns_pct >= 0 ? '-' : '+'}${Math.abs(d.turns_pct)}%)  tokens ${d.tokens >= 0 ? '-' : '+'}${fmtNum(Math.abs(d.tokens))} (${d.tokens_pct >= 0 ? '-' : '+'}${Math.abs(d.tokens_pct)}%)\n`
      );
    }
  }
  process.stdout.write('\nRule: Trim wins only if resolved-rate does not drop while tokens fall.\n');

  // Per-prompt breakdown with tool counts.
  process.stdout.write('\n--- per-prompt breakdown ---\n');
  for (const p of report.prompts) {
    process.stdout.write(`\n#${p.idx + 1}: ${p.prompt.slice(0, 110)}${p.prompt.length > 110 ? '…' : ''}\n`);
    for (const [variant, r] of Object.entries(p.runs)) {
      const trace = r.trace ? await loadTrace(r.trace) : null;
      const sum = trace ? toolSummary(trace) : { counts: {} };
      const toolStr = Object.entries(sum.counts).sort((a, b) => b[1] - a[1])
        .map(([n, c]) => `${n.replace(/^mcp__plugin_[a-z]+_core__/, 'trim:').replace(/^mcp__plugin_[a-z_]+__/, 'woz:')}=${c}`)
        .join(' ');
      const flag = r.error ? '✗' : (r.resolved ? '✓' : (r.success ? '·' : '…'));
      const rrStr = r.pass_at_1 != null ? `resolved=${(r.pass_at_1 * 100).toFixed(0)}%` : '';
      process.stdout.write(
        `  ${variant.padEnd(9)} ${flag} ${rrStr} cost=$${(r.cost_usd || 0).toFixed(4)} turns=${r.num_turns || '?'} toks=${fmtNum(r.total_billable || 0)} cache_rd=${fmtNum(r.cache_read || 0)} cache_cr=${fmtNum(r.cache_creation || 0)}  [${toolStr}]\n`
      );
    }
    // Per-prompt delta (trim vs baseline).
    const b = p.runs.baseline, t = p.runs.trim;
    if (b && t && b.cost_usd && t.cost_usd) {
      const dCost = b.cost_usd - t.cost_usd;
      const dPct = (dCost / b.cost_usd) * 100;
      const dTurns = (b.num_turns || 0) - (t.num_turns || 0);
      const dToks = (b.total_billable || 0) - (t.total_billable || 0);
      process.stdout.write(
        `  Δ trim vs baseline: cost ${dCost >= 0 ? '-' : '+'}$${Math.abs(dCost).toFixed(4)} (${dPct >= 0 ? '-' : '+'}${Math.abs(dPct).toFixed(1)}%)  turns ${dTurns >= 0 ? '-' : '+'}${Math.abs(dTurns)}  tokens ${dToks >= 0 ? '-' : '+'}${fmtNum(Math.abs(dToks))}\n`
      );
    }
  }

  // Worst regressions (if trim variant present).
  if (report.totals.baseline && report.totals.trim) {
    const regressions = [];
    for (const p of report.prompts) {
      const b = p.runs.baseline, t = p.runs.trim;
      if (!b || !t || !b.cost_usd) continue;
      const dPct = ((b.cost_usd - t.cost_usd) / b.cost_usd) * 100;
      regressions.push({ idx: p.idx, prompt: p.prompt, dPct, dToks: (b.total_billable - t.total_billable) });
    }
    regressions.sort((a, b) => a.dPct - b.dPct);
    process.stdout.write('\n--- worst prompts for Trim (most to least regressive) ---\n');
    for (const r of regressions.slice(0, 3)) {
      process.stdout.write(`  #${r.idx + 1}: ${r.dPct >= 0 ? 'saved' : 'COST+'} ${Math.abs(r.dPct).toFixed(1)}%  Δtoks ${fmtNum(r.dToks)}  — ${r.prompt.slice(0, 90)}\n`);
    }
  }
}

main().catch(err => { console.error(err); process.exit(1); });
