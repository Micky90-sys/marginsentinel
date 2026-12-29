'use strict';
/**
 * CLI entry point.
 *   node src/cli.js                     demo catalog (JSON, synthetic)
 *   node src/cli.js data/demo-catalog.csv
 *   node src/cli.js path/to/catalog.json | catalog.csv
 * Run the same catalog twice (or a changed copy second) to see the
 * run-over-run diff against the previous run in persisted state.
 * FAIL_ONCE=<agent> injects one failure to demonstrate orchestrator retry.
 */
const fs = require('fs');
const path = require('path');
const { runAudit } = require('./orchestrator');

function loadInput(file) {
  const raw = fs.readFileSync(file, 'utf8');
  if (/\.csv$/i.test(file)) {
    // A bare CSV carries products only; discount codes can be supplied by
    // wrapping the CSV in JSON: { "csv": "...", "discountCodes": [...] }.
    return { csv: raw };
  }
  return JSON.parse(raw);
}

(async () => {
  const file = process.argv[2] || path.join(__dirname, '..', 'data', 'demo-catalog.json');
  const input = loadInput(file);
  const failOnce = process.env.FAIL_ONCE || null;
  const run = await runAudit(input, failOnce ? { failOnce } : {});
  console.log(`Run ${run.id}: ${run.status}`);
  if (run.status !== 'DONE') {
    console.log('Error:', run.error);
    process.exitCode = 1;
    return;
  }
  if (run.dataNotice) console.log(`Data notice: ${run.dataNotice}`);
  console.log(`Catalog format: ${run.ingestion.format} — products accepted: ${run.ingestion.accepted}, rejected: ${run.ingestion.rejected}`);
  for (const r of run.rejected) {
    const where = r.line != null ? `line ${r.line}` : `row ${r.index}`;
    console.log(`[REJECTED] ${where}${r.sku ? ` (${r.sku})` : ''}: ${r.problems.join('; ')}`);
  }
  for (const f of run.findings) console.log(`[${f.severity.toUpperCase()}] ${f.agent}/${f.sku}: ${f.message}`);
  for (const p of run.proposals) console.log(`[PROPOSED] ${p.sku} ${p.action}: ${p.detail}`);

  const d = run.diff;
  if (d.baseline) {
    console.log('Diff vs previous run: none — this run is the baseline (run again to see new/resolved/changed).');
  } else {
    console.log(`Diff vs previous run (${d.previousRunId}) — new: ${d.newFindings.length}, resolved: ${d.resolvedFindings.length}, changed: ${d.changedFindings.length}`);
    for (const f of d.newFindings) console.log(`  [NEW] ${f.key} (${f.severity}): ${f.message}`);
    for (const f of d.resolvedFindings) console.log(`  [RESOLVED] ${f.key} (was ${f.severity}): ${f.message}`);
    for (const f of d.changedFindings) {
      console.log(`  [CHANGED] ${f.key}: ${f.before.severity} -> ${f.after.severity}`);
      console.log(`      before: ${f.before.message}`);
      console.log(`      after:  ${f.after.message}`);
    }
  }
})().catch((e) => { console.error(e); process.exit(1); });
