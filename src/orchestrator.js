'use strict';
const fs = require('fs');
const path = require('path');
const ingestion = require('./agents/ingestion');
const margin = require('./agents/margin');
const discount = require('./agents/discount');
const adspend = require('./agents/adspend');
const remediation = require('./agents/remediation');

// Persisted memory: run history + agent traces. Overridable for tests/demos
// so a demonstration never has to touch the real state file.
const STATE_FILE = process.env.MARGINSENTINEL_STATE_FILE
  || path.join(__dirname, '..', 'data', 'state.json');
const MAX_RETRIES = 2;
const STEP_TIMEOUT_MS = 5000;

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch { return { runs: [], traces: [] }; }
}
function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

/**
 * Run-over-run diff (the memory layer): compare this run's findings with the
 * previous completed run's, keyed by agent + SKU.
 *  - new:      present now, absent before
 *  - resolved: present before, absent now
 *  - changed:  present in both, but severity or message (which embeds the
 *              computed numbers) moved — e.g. warning escalated to critical,
 *              or the loss per order grew.
 * With no previous run this is a baseline: nothing is claimed as "new".
 */
function diffFindings(previousRun, currentFindings) {
  if (!previousRun) {
    return { previousRunId: null, baseline: true, newFindings: [], resolvedFindings: [], changedFindings: [] };
  }
  const keyOf = (f) => `${f.agent}:${f.sku}`;
  const before = new Map((previousRun.findings || []).map((f) => [keyOf(f), f]));
  const now = new Map(currentFindings.map((f) => [keyOf(f), f]));
  const brief = (f) => ({ key: keyOf(f), agent: f.agent, sku: f.sku, severity: f.severity, message: f.message });
  const newFindings = [];
  const changedFindings = [];
  for (const [key, f] of now) {
    const prev = before.get(key);
    if (!prev) newFindings.push(brief(f));
    else if (prev.severity !== f.severity || prev.message !== f.message) {
      changedFindings.push({
        key, agent: f.agent, sku: f.sku,
        before: { severity: prev.severity, message: prev.message },
        after: { severity: f.severity, message: f.message },
      });
    }
  }
  const resolvedFindings = [...before.entries()]
    .filter(([key]) => !now.has(key))
    .map(([, f]) => brief(f));
  return { previousRunId: previousRun.id, baseline: false, newFindings, resolvedFindings, changedFindings };
}

/** Run one agent step with retry + timeout; every attempt is traced. */
async function runStep(state, runId, agentName, fn) {
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    state.traces.push({ ts: new Date().toISOString(), runId, agent: agentName, event: attempt === 1 ? 'start' : 'retry', attempt });
    try {
      const result = await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => setTimeout(() => reject(new Error('step timeout')), STEP_TIMEOUT_MS)),
      ]);
      state.traces.push({ ts: new Date().toISOString(), runId, agent: agentName, event: 'done', attempt });
      return result;
    } catch (err) {
      lastError = err;
      state.traces.push({ ts: new Date().toISOString(), runId, agent: agentName, event: 'error', attempt, detail: String(err && err.message || err) });
    }
  }
  throw lastError;
}

/**
 * One full autonomous audit run.
 * input: { products: [...], discountCodes: [...] }  (JSON catalog)
 *     or { csv: "...", discountCodes: [...] }       (CSV catalog)
 * hooks.failOnce: name of an agent to fail on its first attempt
 * (failure-injection demo: makes the retry path visible in the trace).
 */
async function runAudit(input, hooks = {}) {
  const state = loadState();
  const runId = 'run-' + (state.runs.length + 1);
  const run = { id: runId, startedAt: new Date().toISOString(), status: 'RUNNING' };
  state.runs.push(run);
  const failOnce = new Set(hooks.failOnce ? [hooks.failOnce] : []);
  const maybeFail = (name) => { if (failOnce.has(name)) { failOnce.delete(name); throw new Error('injected failure (demo)'); } };

  try {
    const ing = await runStep(state, runId, 'ingestion', () => { maybeFail('ingestion'); return ingestion.run(input); });
    const ctx = { products: ing.products, discountCodes: input && input.discountCodes, findings: [] };

    const mar = await runStep(state, runId, 'margin', () => { maybeFail('margin'); return margin.run(ctx); });
    ctx.findings.push(...mar.findings);
    const dis = await runStep(state, runId, 'discount', () => { maybeFail('discount'); return discount.run(ctx); });
    ctx.findings.push(...dis.findings);
    const ads = await runStep(state, runId, 'adspend', () => { maybeFail('adspend'); return adspend.run(ctx); });
    ctx.findings.push(...ads.findings);
    const rem = await runStep(state, runId, 'remediation', () => { maybeFail('remediation'); return remediation.run(ctx); });

    // Memory: diff against the previous completed run in persisted state.
    const prev = [...state.runs].reverse().find((r) => r.id !== runId && r.status === 'DONE');
    const diff = diffFindings(prev || null, ctx.findings);

    Object.assign(run, {
      status: 'DONE', finishedAt: new Date().toISOString(),
      dataNotice: ing.notice || null,
      ingestion: ing.summary, rejected: ing.rejected,
      margins: mar.perProduct, discountSimulations: dis.simulations,
      adChecks: ads.checks, findings: ctx.findings,
      proposals: rem.proposals, diff,
    });
  } catch (err) {
    run.status = 'FAILED';
    run.error = String(err && err.message || err);
    run.finishedAt = new Date().toISOString();
  }
  saveState(state);
  return run;
}

module.exports = { runAudit, loadState, diffFindings, STATE_FILE };
