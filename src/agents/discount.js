'use strict';
const { unitMargin, discountedPrice } = require('../engine');
/**
 * Discount-Risk Agent: worst-case stacking simulation.
 * If a product is already on sale (compareAt > price), the best active
 * percentage code is applied ON TOP of the sale price — the combination a
 * real customer will find. Any product whose stacked margin goes negative
 * is losing money on every discounted order.
 */
function run(ctx) {
  const codes = Array.isArray(ctx.discountCodes) ? ctx.discountCodes : [];
  const best = codes.filter((c) => c && c.type === 'percent' && c.value > 0)
    .sort((a, b) => b.value - a.value)[0] || null;
  const findings = [];
  const simulations = ctx.products.map((p) => {
    const onSale = p.compareAt != null && p.compareAt > p.price;
    const worstPrice = best ? discountedPrice(p.price, best.value) : p.price;
    const m = unitMargin(p, worstPrice);
    if (best && m.marginEur < 0) {
      findings.push({ severity: 'critical', agent: 'discount', sku: p.sku,
        message: `Code ${best.code} (-${best.value}%)${onSale ? ' stacked on the sale price' : ''} makes this product lose EUR ${Math.abs(m.marginEur)} per order`,
        data: { code: best.code, worstPrice, ...m } });
    } else if (best && m.marginPct < 15) {
      findings.push({ severity: 'warning', agent: 'discount', sku: p.sku,
        message: `Code ${best.code} (-${best.value}%) leaves only ${m.marginPct}% margin`,
        data: { code: best.code, worstPrice, ...m } });
    }
    return { sku: p.sku, onSale, worstPrice, marginEur: m.marginEur, marginPct: m.marginPct };
  });
  return { bestCode: best, simulations, findings };
}
module.exports = { name: 'discount', run };
