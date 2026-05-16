#!/usr/bin/env node
// Merge per-variant reports in bench/traces/* into a single report.json.
// Picks the most recent trace per variant.

import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TRACES = resolve(__dirname, 'traces');
const OUT = resolve(__dirname, 'report.json');

const dirs = (await readdir(TRACES, { withFileTypes: true }))
  .filter(d => d.isDirectory())
  .map(d => d.name)
  .sort()
  .reverse();

// Collect most recent run per variant.
const latestByVariant = {};
for (const d of dirs) {
  const reportPath = join(TRACES, d, 'report.json');
  try {
    const r = JSON.parse(await readFile(reportPath, 'utf8'));
    for (const v of r.variants || []) {
      if (!latestByVariant[v]) latestByVariant[v] = { ts: r.ts, report: r };
    }
  } catch { /* skip */ }
}

const variants = ['baseline', 'trim'].filter(v => latestByVariant[v]);
if (!variants.length) { console.error('no reports found'); process.exit(1); }

// Build merged.
const base = latestByVariant[variants[0]].report;
const merged = {
  ts: new Date().toISOString(),
  target: base.target,
  model: base.model,
  perRunBudgetUsd: base.perRunBudgetUsd,
  variants,
  source_traces: Object.fromEntries(variants.map(v => [v, latestByVariant[v].ts])),
  prompts: [],
  totals: {},
};

// Merge per-prompt rows by idx.
const promptCount = Math.max(...variants.map(v => latestByVariant[v].report.prompts.length));
for (let i = 0; i < promptCount; i++) {
  const first = latestByVariant[variants[0]].report.prompts.find(p => p.idx === i);
  const entry = { idx: i, prompt: first?.prompt || '', runs: {} };
  for (const v of variants) {
    const p = latestByVariant[v].report.prompts.find(pr => pr.idx === i);
    if (p?.runs?.[v]) entry.runs[v] = p.runs[v];
  }
  merged.prompts.push(entry);
}

// Totals per variant.
for (const v of variants) merged.totals[v] = latestByVariant[v].report.totals[v];

// Deltas vs baseline (if present).
if (merged.totals.baseline) {
  const b = merged.totals.baseline;
  for (const v of variants) {
    if (v === 'baseline') continue;
    const t = merged.totals[v];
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

await writeFile(OUT, JSON.stringify(merged, null, 2));
process.stderr.write(`Merged ${variants.length} variants → ${OUT}\n`);
for (const v of variants) {
  const t = merged.totals[v];
  process.stderr.write(`  ${v.padEnd(10)} cost=$${t.cost_usd.toFixed(4)} turns=${t.num_turns} tokens=${t.total_billable}\n`);
}
