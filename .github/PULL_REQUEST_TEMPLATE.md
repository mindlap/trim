## Summary
<!-- 1-3 sentences on what this PR changes and why. -->

## Checklist
- [ ] `npm test` passes
- [ ] No new runtime deps added to `package.json`
- [ ] No new network calls (verified with `grep -rE 'fetch\(|http\.request|net\.connect' servers/ scripts/ hooks/`)
- [ ] Search/Edit response-format changes (if any) are reflected in `agents/code.md`
- [ ] If perf-relevant, bench delta included below

## Bench delta (if applicable)
<!-- Paste the relevant rows from `bench/report.json` or `npm run bench:analyze` output. -->
