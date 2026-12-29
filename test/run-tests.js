'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { unitMargin, priceForTargetMargin, discountedPrice } = require('../src/engine');
const ingestion = require('../src/agents/ingestion');
const discount = require('../src/agents/discount');
const { runAudit, diffFindings, STATE_FILE } = require('../src/orchestrator');

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };
const demo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'demo-catalog.json'), 'utf8'));

t('unit margin subtracts cost, shipping and fees', () => {
  const m = unitMargin({ price: 100, cost: 40, shipping: 10 });
  assert.strictEqual(m.fees, 3.2);
  assert.strictEqual(m.marginEur, 46.8);
  assert.strictEqual(m.marginPct, 46.8);
});
t('price for target margin round-trips', () => {
  const p = { price: 0, cost: 20, shipping: 8 };
  const needed = priceForTargetMargin(p, 30);
  const m = unitMargin({ ...p, price: needed });
  assert.ok(Math.abs(m.marginPct - 30) < 0.6, `got ${m.marginPct}`);
});
t('discounted price applies percent', () => {
  assert.strictEqual(discountedPrice(40, 25), 30);
});
t('ingestion rejects the broken demo row with a reason', () => {
  const out = ingestion.run(demo);
  assert.strictEqual(out.summary.received, 6);
  assert.strictEqual(out.summary.accepted, 5);
  assert.strictEqual(out.summary.rejected, 1);
  assert.ok(out.rejected[0].problems.some((x) => x.includes('price')));
});
t('csv ingestion parses quoted fields, commas and escaped quotes', () => {
  const csv = [
    'sku,name,price,compare_at,cost,shipping,cpa',
    'CSV-1,"Gloves, insulated ""pro"" (demo)",39.99,59.99,11.50,8.50,14.20',
    'CSV-2,Plain row (demo),24.99,,15.90,8.00,',
  ].join('\r\n'); // CRLF on purpose
  const out = ingestion.run({ csv });
  assert.strictEqual(out.summary.format, 'csv');
  assert.strictEqual(out.summary.received, 2);
  assert.strictEqual(out.summary.accepted, 2);
  assert.strictEqual(out.summary.rejected, 0);
  assert.strictEqual(out.products[0].name, 'Gloves, insulated "pro" (demo)');
  assert.strictEqual(out.products[0].compareAt, 59.99); // compare_at alias
  assert.strictEqual(out.products[1].compareAt, null); // empty optional -> null
  assert.strictEqual(out.products[1].cpa, null);
});
t('csv ingestion rejects malformed rows with reasons, same validation as JSON', () => {
  const csv = [
    '# SYNTHETIC DEMO DATA - test fixture',
    'sku,name,price,cost,shipping',
    'CSV-OK,Ok row,29.99,10.00,8.00',
    'CSV-SHORT,Too few columns,19.99',
    'CSV-NAN,Price is not a number,abc,5.00,8.00',
    'CSV-NEG,Negative cost,19.99,-1.00,8.00',
    ',Missing sku,19.99,5.00,8.00',
  ].join('\n');
  const out = ingestion.run({ csv });
  assert.strictEqual(out.summary.received, 5);
  assert.strictEqual(out.summary.accepted, 1);
  assert.strictEqual(out.summary.rejected, 4);
  const bySku = Object.fromEntries(out.rejected.map((r) => [r.sku, r]));
  assert.ok(bySku['CSV-SHORT'].problems.some((x) => x.includes('columns')), 'column-count reason');
  assert.strictEqual(bySku['CSV-SHORT'].line, 4, 'rejection carries the CSV line number');
  assert.ok(bySku['CSV-NAN'].problems.some((x) => x.includes('price')), 'non-numeric price rejected like JSON');
  assert.ok(bySku['CSV-NEG'].problems.some((x) => x.includes('cost')), 'negative cost rejected like JSON');
  assert.ok(out.rejected.some((r) => r.problems.some((x) => x.includes('sku'))), 'missing sku rejected');
  assert.ok(/synthetic/i.test(out.notice), 'synthetic label is surfaced, not dropped');
});
t('csv ingestion rejects a missing required header instead of crashing', () => {
  const out = ingestion.run({ csv: 'sku,name,cost,shipping\nCSV-1,No price column,5,8\n' });
  assert.strictEqual(out.summary.accepted, 0);
  assert.ok(out.rejected.some((r) => r.problems.some((x) => x.includes('missing required column: price'))));
});
t('synthetic demo CSV imports with its two deliberate rejections', () => {
  const csv = fs.readFileSync(path.join(__dirname, '..', 'data', 'demo-catalog.csv'), 'utf8');
  const out = ingestion.run({ csv });
  assert.strictEqual(out.summary.received, 7);
  assert.strictEqual(out.summary.accepted, 5);
  assert.strictEqual(out.summary.rejected, 2);
  assert.ok(out.products.some((p) => p.name.includes('Gloves, insulated')), 'quoted comma in name preserved');
  assert.ok(/synthetic/i.test(out.notice));
});
t('diff with no previous run is a baseline, not all-new', () => {
  const d = diffFindings(null, [{ agent: 'margin', sku: 'X', severity: 'critical', message: 'm' }]);
  assert.strictEqual(d.baseline, true);
  assert.strictEqual(d.previousRunId, null);
  assert.strictEqual(d.newFindings.length, 0);
});
t('discount agent flags the stacked negative-margin product', () => {
  const ing = ingestion.run(demo);
  const out = discount.run({ products: ing.products, discountCodes: demo.discountCodes });
  const crit = out.findings.filter((f) => f.severity === 'critical');
  assert.ok(crit.length >= 1, 'expected at least one critical stacking finding');
  assert.ok(crit.some((f) => f.sku === 'DEMO-FIDGET'), 'fidget set should go negative under VIP25');
});

(async () => {
  const backup = fs.existsSync(STATE_FILE) ? fs.readFileSync(STATE_FILE, 'utf8') : null;
  try {
    const run = await runAudit(demo, { failOnce: 'discount' });
    t('orchestrator completes a full run', () => assert.strictEqual(run.status, 'DONE'));
    t('retry after injected failure is visible in the trace', () => {
      const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      const tr = state.traces.filter((x) => x.runId === run.id && x.agent === 'discount');
      assert.ok(tr.some((x) => x.event === 'error'), 'expected an error trace');
      assert.ok(tr.some((x) => x.event === 'retry'), 'expected a retry trace');
      assert.ok(tr.some((x) => x.event === 'done'), 'expected eventual success');
    });
    t('remediation proposals are approval-gated', () => {
      assert.ok(run.proposals.length >= 1);
      assert.ok(run.proposals.every((p) => p.status === 'PROPOSED'));
    });
    t('ad-spend guard flags CPA above margin', () => {
      assert.ok(run.findings.some((f) => f.agent === 'adspend' && f.sku === 'DEMO-HEADBAND'));
    });

    // Second run on a changed catalog: diff must report new + resolved +
    // changed findings against the persisted previous run.
    //  - DEMO-FIDGET price 24.99 -> 34.99: margin finding resolved,
    //    discount finding de-escalates critical -> warning (changed).
    //  - DEMO-PILLOW price 89.99 -> 49.99: new margin + discount findings.
    //  - DEMO-HEADBAND cpa 31.50 -> 35.00: same finding, worse numbers (changed).
    const changedCatalog = JSON.parse(JSON.stringify(demo));
    for (const p of changedCatalog.products) {
      if (p.sku === 'DEMO-FIDGET') p.price = 34.99;
      if (p.sku === 'DEMO-PILLOW') p.price = 49.99;
      if (p.sku === 'DEMO-HEADBAND') p.cpa = 35.0;
    }
    const run2 = await runAudit(changedCatalog, {});
    t('second run diffs against the previous persisted run', () => {
      assert.strictEqual(run2.status, 'DONE');
      assert.strictEqual(run2.diff.baseline, false);
      assert.strictEqual(run2.diff.previousRunId, run.id);
    });
    t('diff reports new findings', () => {
      const keys = run2.diff.newFindings.map((f) => f.key);
      assert.ok(keys.includes('margin:DEMO-PILLOW'), `expected new margin:DEMO-PILLOW, got ${keys}`);
      assert.ok(keys.includes('discount:DEMO-PILLOW'), `expected new discount:DEMO-PILLOW, got ${keys}`);
    });
    t('diff reports resolved findings', () => {
      const keys = run2.diff.resolvedFindings.map((f) => f.key);
      assert.ok(keys.includes('margin:DEMO-FIDGET'), `expected resolved margin:DEMO-FIDGET, got ${keys}`);
    });
    t('diff reports changed findings with before/after', () => {
      const fidget = run2.diff.changedFindings.find((f) => f.key === 'discount:DEMO-FIDGET');
      assert.ok(fidget, 'discount:DEMO-FIDGET should be changed, not new/resolved');
      assert.strictEqual(fidget.before.severity, 'critical');
      assert.strictEqual(fidget.after.severity, 'warning');
      const headband = run2.diff.changedFindings.find((f) => f.key === 'adspend:DEMO-HEADBAND');
      assert.ok(headband, 'adspend:DEMO-HEADBAND should be changed (CPA moved)');
      assert.notStrictEqual(headband.before.message, headband.after.message);
    });
    const csvRun = await runAudit(
      { csv: fs.readFileSync(path.join(__dirname, '..', 'data', 'demo-catalog.csv'), 'utf8'), discountCodes: demo.discountCodes },
      {},
    );
    t('csv run completes, keeps synthetic label and diffs vs prior run', () => {
      assert.strictEqual(csvRun.status, 'DONE');
      assert.strictEqual(csvRun.ingestion.format, 'csv');
      assert.strictEqual(csvRun.ingestion.accepted, 5);
      assert.strictEqual(csvRun.ingestion.rejected, 2);
      assert.ok(/synthetic/i.test(csvRun.dataNotice));
      assert.strictEqual(csvRun.diff.previousRunId, run2.id);
      assert.ok(csvRun.proposals.every((p) => p.status === 'PROPOSED'), 'remediation stays proposal-only');
    });
    console.log(`\n${passed} tests passed`);
  } finally {
    if (backup == null) { try { fs.unlinkSync(STATE_FILE); } catch {} }
    else fs.writeFileSync(STATE_FILE, backup);
  }
})().catch((e) => { console.error(e); process.exit(1); });
