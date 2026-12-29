'use strict';
const { unitMargin } = require('../engine');
/**
 * Ad-Spend Guard Agent: a product can never profitably pay more per
 * acquisition than the margin one sale produces. Max safe CPA = margin EUR.
 */
function run(ctx) {
  const findings = [];
  const checks = [];
  for (const p of ctx.products) {
    if (p.cpa == null) continue;
    const m = unitMargin(p);
    const maxSafeCpa = m.marginEur;
    const ok = p.cpa <= maxSafeCpa;
    checks.push({ sku: p.sku, cpa: p.cpa, maxSafeCpa, ok });
    if (!ok) {
      findings.push({ severity: 'critical', agent: 'adspend', sku: p.sku,
        message: `CPA EUR ${p.cpa} exceeds the EUR ${maxSafeCpa} margin of one sale — every acquired order loses EUR ${Math.round((p.cpa - maxSafeCpa) * 100) / 100} before overhead`,
        data: { cpa: p.cpa, maxSafeCpa } });
    }
  }
  return { checks, findings };
}
module.exports = { name: 'adspend', run };
