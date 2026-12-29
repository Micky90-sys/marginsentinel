'use strict';
const { priceForTargetMargin } = require('../engine');
const TARGET_MARGIN_PCT = 30;
/**
 * Remediation Planner: turns critical findings into exact, computed,
 * PROPOSED actions. Guardrail by design: this agent can only propose.
 * Nothing here mutates a catalog, a price, or an ad account — a human
 * approves every action outside the system.
 */
function run(ctx) {
  const bySku = new Map(ctx.products.map((p) => [p.sku, p]));
  const proposals = [];
  for (const f of ctx.findings) {
    if (f.severity !== 'critical') continue;
    const p = bySku.get(f.sku);
    if (!p) continue;
    if (f.agent === 'margin' || f.agent === 'discount') {
      if (proposals.some((x) => x.sku === p.sku && x.action === 'raise_price')) continue;
      const needed = priceForTargetMargin(p, TARGET_MARGIN_PCT);
      if (needed != null) {
        proposals.push({ status: 'PROPOSED', sku: p.sku, action: 'raise_price',
          detail: `Raise price from EUR ${p.price} to EUR ${needed} to restore a ${TARGET_MARGIN_PCT}% margin after cost, shipping and fees`,
          sourceFinding: f.agent });
      }
    }
    if (f.agent === 'adspend') {
      proposals.push({ status: 'PROPOSED', sku: p.sku, action: 'cap_cpa',
        detail: `Cap acquisition spend for this product at EUR ${f.data.maxSafeCpa} per sale or pause its ads until price/margin improves`,
        sourceFinding: f.agent });
    }
  }
  return { proposals, targetMarginPct: TARGET_MARGIN_PCT };
}
module.exports = { name: 'remediation', run, TARGET_MARGIN_PCT };
