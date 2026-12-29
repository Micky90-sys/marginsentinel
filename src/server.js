'use strict';
/**
 * MarginSentinel dashboard + API. Zero dependencies (node:http only).
 *   GET  /            dashboard (runs the demo audit on first load)
 *   POST /api/audit   body: catalog JSON { products, discountCodes },
 *                     or { csv, discountCodes }, or raw text/csv
 *                     -> runs the multi-agent pipeline, returns the run
 *                        (including the diff vs the previous run)
 *   GET  /api/state   runs + full agent trace log
 * Demo data is synthetic and labelled as such everywhere it appears; the
 * label travels with the data (dataNotice), so a user-supplied catalog is
 * never mislabelled as demo data, or vice versa.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { runAudit, loadState } = require('./orchestrator');

const PORT = process.env.PORT || 3000;
const demo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'demo-catalog.json'), 'utf8'));

/** Escape catalog-derived text before it reaches HTML (SKUs/names are input). */
const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function diffSection(run) {
  const d = run.diff;
  if (!d) return '';
  if (d.baseline) {
    return `<h3>Diff vs previous run</h3><p>No previous completed run — this run is the baseline. Run the audit again (ideally after a catalog change) to see new / resolved / changed findings.</p>`;
  }
  const items = [
    ...d.newFindings.map((f) => `<li><b>NEW</b> ${esc(f.key)} (${esc(f.severity)}): ${esc(f.message)}</li>`),
    ...d.resolvedFindings.map((f) => `<li><b>RESOLVED</b> ${esc(f.key)} (was ${esc(f.severity)}): ${esc(f.message)}</li>`),
    ...d.changedFindings.map((f) => `<li><b>CHANGED</b> ${esc(f.key)}: ${esc(f.before.severity)} → ${esc(f.after.severity)}<br>before: ${esc(f.before.message)}<br>after: ${esc(f.after.message)}</li>`),
  ];
  return `<h3>Diff vs previous run (${esc(d.previousRunId)})</h3>
<p>new: ${d.newFindings.length} · resolved: ${d.resolvedFindings.length} · changed: ${d.changedFindings.length}</p>
<ul>${items.join('') || '<li>No changes since the previous run.</li>'}</ul>`;
}

function page(run, state) {
  const findings = run && run.findings ? run.findings : [];
  const proposals = run && run.proposals ? run.proposals : [];
  const rejected = run && run.rejected ? run.rejected : [];
  const traces = state.traces.filter((t) => run && t.runId === run.id);
  const rows = findings.map((f) => `<tr><td>${esc(f.severity)}</td><td>${esc(f.agent)}</td><td>${esc(f.sku)}</td><td>${esc(f.message)}</td></tr>`).join('');
  const props = proposals.map((p) => `<li><b>${esc(p.sku)}</b> — ${esc(p.detail)} <i>(${esc(p.status)})</i></li>`).join('');
  const rejectedRows = rejected.map((r) => `<li>${r.line != null ? `line ${r.line}` : `row ${r.index}`}${r.sku ? ` (${esc(r.sku)})` : ''}: ${esc(r.problems.join('; '))}</li>`).join('');
  const traceRows = traces.map((t) => `<div class="tr">${esc(t.ts)} · <b>${esc(t.agent)}</b> · ${esc(t.event)}${t.detail ? ' · ' + esc(t.detail) : ''}</div>`).join('');
  const badge = run && run.dataNotice
    ? `<span class="badge">${esc(run.dataNotice)}</span> `
    : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>MarginSentinel</title>
<style>body{font-family:system-ui;margin:2rem;max-width:960px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:.4rem;text-align:left}.tr{font-family:monospace;font-size:.8rem;color:#444}.badge{background:#ffe9a8;padding:.2rem .5rem;border-radius:.4rem}</style></head>
<body><h1>MarginSentinel</h1>
<p>${badge}Autonomous multi-agent margin audit. Read-only analysis; remediation is <b>proposal-only</b>, a human approves every action.</p>
<form method="post" action="/run"><button>Run audit</button></form>
${run ? `<h2>Latest run: ${esc(run.id)} — ${esc(run.status)}</h2>
<p>Catalog format: ${run.ingestion ? esc(run.ingestion.format) : '–'} · products accepted: ${run.ingestion ? run.ingestion.accepted : '–'} · rejected: ${run.ingestion ? run.ingestion.rejected : '–'} · findings: ${findings.length} · proposals: ${proposals.length}</p>
<h3>Findings</h3><table><tr><th>Severity</th><th>Agent</th><th>SKU</th><th>Detail</th></tr>${rows || '<tr><td colspan="4">No findings</td></tr>'}</table>
${rejected.length ? `<h3>Rejected catalog rows</h3><ul>${rejectedRows}</ul>` : ''}
${diffSection(run)}
<h3>Proposed actions (approval-gated)</h3><ul>${props || '<li>None</li>'}</ul>
<h3>Agent trace — ${esc(run.id)}</h3>${traceRows}` : '<p>No runs yet.</p>'}
</body></html>`;
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/api/state') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(loadState(), null, 2));
  }
  if (req.url === '/api/audit' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      try {
        const isCsv = /text\/csv/i.test(req.headers['content-type'] || '');
        const input = !body ? demo : isCsv ? { csv: body } : JSON.parse(body);
        const run = await runAudit(input, req.headers['x-fail-once'] ? { failOnce: req.headers['x-fail-once'] } : {});
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(run, null, 2));
      } catch (e) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: String(e && e.message || e) }));
      }
    });
    return;
  }
  if (req.url === '/run' && req.method === 'POST') {
    await runAudit(demo, {});
    res.writeHead(303, { location: '/' });
    return res.end();
  }
  if (req.url === '/' && req.method === 'GET') {
    const state = loadState();
    let run = [...state.runs].reverse().find((r) => r.status === 'DONE');
    if (!run) { run = await runAudit(demo, {}); }
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(page(run, loadState()));
  }
  res.writeHead(404); res.end('not found');
});

if (require.main === module) server.listen(PORT, () => console.log(`MarginSentinel on http://localhost:${PORT}`));
module.exports = { server };
