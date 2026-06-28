#!/usr/bin/env node
// Render bench/report.json into a deterministic, plain bench/REPORT.md.
//
// Sections:
//   - 2x2 summary table (variant x {cost, total_billable, resolved_rate±CI, turns})
//   - per-task table (resolved-rate per variant)
//   - calibration floor (if --calibrate was used)
//   - the headline rule line
//
// Node built-ins only. No network. Usage:
//   node bench/report-md.js [<report.json>] [<out.md>]

import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function fmtNum(n) {
  if (n == null) return '?';
  return Number(n).toLocaleString('en-US');
}
function pct(x) {
  if (x == null) return '?';
  return `${(x * 100).toFixed(0)}%`;
}
function ci(t) {
  if (!t || !t.resolved_ci) return '';
  return ` [${(t.resolved_ci.lo * 100).toFixed(0)}–${(t.resolved_ci.hi * 100).toFixed(0)}]`;
}

async function main() {
  const reportPath = resolve(process.argv[2] || join(ROOT, 'bench', 'report.json'));
  const outPath = resolve(process.argv[3] || join(ROOT, 'bench', 'REPORT.md'));
  const report = JSON.parse(await readFile(reportPath, 'utf8'));

  const variants = report.variants || Object.keys(report.totals || {});
  const L = [];
  L.push('# Trim quality + token benchmark');
  L.push('');
  L.push(`- suite: \`${report.suite || '(unknown)'}\``);
  L.push(`- model: \`${report.model || '(default)'}\``);
  L.push(`- trials per task/variant: ${report.trials ?? 1}`);
  L.push(`- tasks: ${report.prompts ? report.prompts.length : 0}`);
  L.push(`- generated: ${report.ts || ''}`);
  L.push('');

  // ── Summary table (variant x metrics) ──────────────────────────────────────
  L.push('## Summary');
  L.push('');
  L.push('| variant | resolved-rate | cost (USD) | total billable | turns |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const v of variants) {
    const t = report.totals?.[v];
    if (!t) continue;
    L.push(`| ${v} | ${pct(t.resolved_rate)}${ci(t)} | $${(t.cost_usd ?? 0).toFixed(4)} | ${fmtNum(t.total_billable)} | ${t.num_turns ?? '?'} |`);
  }
  L.push('');

  // Delta line (trim vs baseline) if present.
  for (const v of variants) {
    const t = report.totals?.[v];
    if (!t || !t.delta_vs_baseline) continue;
    const d = t.delta_vs_baseline;
    const dRR = d.resolved_rate ?? 0;
    L.push(`**${v} vs baseline:** resolved ${dRR >= 0 ? '+' : ''}${(dRR * 100).toFixed(0)}%, ` +
      `cost ${d.cost_pct >= 0 ? '-' : '+'}${Math.abs(d.cost_pct)}%, ` +
      `turns ${d.turns_pct >= 0 ? '-' : '+'}${Math.abs(d.turns_pct)}%, ` +
      `tokens ${d.tokens_pct >= 0 ? '-' : '+'}${Math.abs(d.tokens_pct)}%.`);
    L.push('');
  }

  // ── Per-task table ─────────────────────────────────────────────────────────
  L.push('## Per-task resolved-rate');
  L.push('');
  const header = ['task', 'area', 'kind', ...variants.map(v => `${v} resolved`), ...variants.map(v => `${v} tokens`)];
  L.push(`| ${header.join(' | ')} |`);
  L.push(`| ${header.map(() => '---').join(' | ')} |`);
  for (const p of report.prompts || []) {
    const cells = [
      p.id || `p${p.idx}`,
      p.area || '',
      p.kind || '',
      ...variants.map(v => {
        const r = p.runs?.[v];
        return r ? pct(r.pass_at_1) : '—';
      }),
      ...variants.map(v => {
        const r = p.runs?.[v];
        return r ? fmtNum(r.total_billable) : '—';
      }),
    ];
    L.push(`| ${cells.join(' | ')} |`);
  }
  L.push('');

  // ── Calibration floor ──────────────────────────────────────────────────────
  if (report.calibration) {
    L.push('## Calibration (no-op prompt token floor)');
    L.push('');
    L.push('Input-token floor each variant pays before doing any work (MCP schema overhead).');
    L.push('');
    L.push('| variant | input floor | cache_read | cache_creation | total billable |');
    L.push('| --- | --- | --- | --- | --- |');
    for (const v of variants) {
      const c = report.calibration[v];
      if (!c) continue;
      L.push(`| ${v} | ${fmtNum(c.input_tokens)} | ${fmtNum(c.cache_read)} | ${fmtNum(c.cache_creation)} | ${fmtNum(c.total_billable)} |`);
    }
    L.push('');
  }

  // ── Headline rule ──────────────────────────────────────────────────────────
  L.push('---');
  L.push('');
  L.push('**Rule: Trim wins only if resolved-rate does not drop while tokens fall.**');
  L.push('');

  await writeFile(outPath, L.join('\n'));
  process.stdout.write(`Wrote ${outPath}\n`);
}

main().catch(err => { console.error(err); process.exit(1); });
