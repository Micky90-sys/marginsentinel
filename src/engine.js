'use strict';
/**
 * Deterministic money math shared by all agents.
 * No randomness, no external calls: same input -> same output, always.
 */
const FEE_RATE = 0.029;      // card processing %
const FEE_FIXED = 0.30;      // card processing fixed per order (EUR)

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Margin of one unit at a given selling price. */
function unitMargin(product, priceOverride) {
  const price = priceOverride != null ? priceOverride : product.price;
  const fees = price * FEE_RATE + FEE_FIXED;
  const marginEur = price - product.cost - product.shipping - fees;
  const marginPct = price > 0 ? (marginEur / price) * 100 : -100;
  return { price: round2(price), fees: round2(fees), marginEur: round2(marginEur), marginPct: round2(marginPct) };
}

/** Price needed to hit a target margin % given cost + shipping + fees. */
function priceForTargetMargin(product, targetPct) {
  // price - cost - ship - (price*feeRate + feeFixed) = price * target/100
  // price * (1 - feeRate - target/100) = cost + ship + feeFixed
  const denom = 1 - FEE_RATE - targetPct / 100;
  if (denom <= 0) return null;
  return round2((product.cost + product.shipping + FEE_FIXED) / denom);
}

/** Apply a percentage discount code to a price. */
function discountedPrice(price, pct) {
  return round2(price * (1 - pct / 100));
}

module.exports = { FEE_RATE, FEE_FIXED, round2, unitMargin, priceForTargetMargin, discountedPrice };
