# MarginSentinel

An autonomous **multi-agent margin-protection system** for e-commerce catalogs.
Five specialised agents, coordinated by a state-machine orchestrator, continuously
audit a product catalog for the three ways online stores silently lose money:

1. **Thin or negative unit margins** after product cost, shipping and card fees.
2. **Discount stacking** — a promo code applied on top of a sale price that turns
   every discounted order into a loss.
3. **Ad spend that exceeds margin** — paying more to acquire a sale than the sale
   itself produces.

For every critical finding, a remediation planner computes the **exact fix**
(the price that restores a target margin, or the maximum safe acquisition cost)
and records it as a **PROPOSED** action. MarginSentinel is read-only by design:
**nothing is ever applied automatically — a human approves every change.**

Built for the Zyrelyx Global AI Hackathon (Dec 2026). Zero dependencies:
Node.js ≥ 18 standard library only.

## Quick start

```bash
npm test          # 19 deterministic tests
npm run demo      # audit the synthetic demo catalog, JSON (CLI)
npm run demo:csv  # audit the synthetic demo catalog, CSV (CLI)
npm start         # dashboard + API on http://localhost:3000
```

Run the audit twice — the second time on a changed catalog — to see the
**run-over-run diff**: findings that are new, resolved, or changed versus
the previous completed run in persisted state. The first run is a baseline
and claims nothing as "new".

Failure-injection demo (watch the orchestrator retry in the trace):

```bash
FAIL_ONCE=discount npm run demo
```

## Architecture

- **Orchestrator** (`src/orchestrator.js`) — runs agents in dependency order as a
  state machine (PENDING → RUNNING → DONE/FAILED). Every step is wrapped with
  **retry (max 2)** and a **step timeout**, and every attempt is written to a
  persistent **agent trace log** — the same traces the dashboard renders.
- **Ingestion Agent** — loads a catalog from **JSON or CSV** and
  validates/normalises every row. The CSV parser is hand-written
  (zero dependencies): quoted fields with commas/escaped quotes/embedded
  newlines, CRLF, BOM, `#` comment lines. Malformed rows — wrong column
  count, non-numeric price, missing SKU — are rejected **with reasons and
  line numbers**, never a crash, under exactly the same validation as JSON.
- **Margin Agent** — unit margin € and % per product (fees: 2.9% + €0.30/order).
  Flags CRITICAL < 15%, WARNING < 25%.
- **Discount-Risk Agent** — worst-case stacking simulation: best active % code on
  top of the current (possibly sale) price; flags negative stacked margins.
- **Ad-Spend Guard Agent** — guardrail: max safe CPA = one sale's margin €.
- **Remediation Planner** — computed, approval-gated fix proposals.
- **State / memory** (`data/state.json`, overridable via
  `MARGINSENTINEL_STATE_FILE`) — run history + traces. Each run diffs its
  findings against the previous completed run, keyed by agent + SKU:
  **new**, **resolved**, and **changed** (same finding, severity or computed
  numbers moved, with before/after). The diff is surfaced in the CLI, the
  dashboard and the API response.

All analysis is **deterministic**: same input → same output. No LLM is required
for the system to function; an optional bring-your-own-key narration layer is
planned but the audit itself never depends on one.

## API

- `GET /` — dashboard (findings, rejected rows, run-over-run diff, proposals,
  agent trace of the latest run)
- `POST /api/audit` — body: `{ "products": [...], "discountCodes": [...] }`,
  or `{ "csv": "...", "discountCodes": [...] }`, or a raw `text/csv` catalog.
  Returns the full run object, including the diff vs the previous run.
  Header `x-fail-once: <agent>` injects one failure to demonstrate retry
  behaviour.
- `GET /api/state` — all runs and the complete trace log.

CSV catalog format: header row required — `sku,name,price,compareAt,cost,shipping,cpa`
(`name`, `compareAt`/`compare_at` and `cpa` optional; unknown columns ignored).
A bare CSV carries products only; discount codes travel alongside it in the
JSON wrapper above.

## Data honesty

`data/demo-catalog.json` and `data/demo-catalog.csv` are **synthetic demo
data** (the same invented catalog in both formats), labelled as such in the
files, the CLI output and the dashboard — the label travels with the data
through ingestion, so a user-supplied catalog is never mislabelled as demo
data. The JSON demo contains one deliberately malformed row, the CSV demo
two (missing price; wrong column count), to demonstrate ingestion rejection,
and products designed to trigger each agent. No real store data, no
fabricated metrics; every number shown is computed live from the inputs.

## Status

- [x] Orchestrator (state machine, retry, timeout, trace log) + 5 agents
- [x] JSON and CSV catalog import with rejection reasons
- [x] Run-over-run diff (new / resolved / changed) in CLI, dashboard and API
- [x] Failure-injection demo (`FAIL_ONCE=<agent>`)
- [x] Test suite green (19 tests, `npm test`)
- [ ] Public deployment — not done yet
- [ ] Public repository — not created yet
- [ ] Walkthrough video — not recorded yet

## Disclosure

Built during the hackathon window (from 20 Dec 2026) with AI assistance
(human-directed design, review and testing), per the hackathon's disclosure
rules. Third-party components: none — Node.js standard library only.
