'use strict';
const { unitMargin } = require('../engine');
/** Margin Agent: unit margin per product after cost, shipping and card fees. */
const CRITICAL_BELOW = 15;  // %
const WARNING_BELOW = 25;   // %
function run(ctx) {
  const findings = [];
  const perProduct = ctx.products.map((p) => {
    const m = unitMargin(p);
    if (m.marginPct < CRITICAL_BELOW) {
      findings.push({ severity: 'critical', agent: 'margin', sku: p.sku, message: `Margin ${m.marginPct}% is below the ${CRITICAL_BELOW}% safety floor`, data: m });
    } else if (m.marginPct < WARNING_BELOW) {
      findings.push({ severity: 'warning', agent: 'margin', sku: p.sku, message: `Margin ${m.marginPct}% is thin (below ${WARNING_BELOW}%)`, data: m });
    }
    return { sku: p.sku, ...m };
  });
  return { perProduct, findings };
}
module.exports = { name: 'margin', run, CRITICAL_BELOW, WARNING_BELOW };
