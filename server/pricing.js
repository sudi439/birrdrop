/**
 * Round an ETB price UP to a clean, customer-friendly integer tier so BirrDrop
 * never loses margin on exchange-rate fluctuations:
 *   - Under 500 ETB:       round up to nearest 10 ETB  (e.g., 181 -> 190, 342 -> 350)
 *   - 500 to 2,999 ETB:    round up to nearest 50 ETB  (e.g., 612 -> 650, 1230 -> 1250)
 *   - 3,000 ETB and above: round up to nearest 100 ETB (e.g., 4520 -> 4600, 7840 -> 7900)
 */
export function roundToNiceEtb(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // Eliminate binary floating-point noise (e.g., 1.1 * 200 = 220.00000000000003)
  const clean = Math.round(n * 1e6) / 1e6;
  if (clean < 500) {
    return Math.ceil(clean / 10) * 10;
  }
  if (clean < 3000) {
    return Math.ceil(clean / 50) * 50;
  }
  return Math.ceil(clean / 100) * 100;
}

/**
 * Convert a wholesale USD price to a clean rounded ETB retail price using the
 * configured exchange rate (default 200 ETB/USD) and markup (percent or flat ETB).
 */
export function calculateNiceEtbPrice(
  usdPrice,
  { rate = 200, markupMode = "percent", markupValue = 25 } = {}
) {
  const usd = Number(usdPrice);
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  const effectiveRate = Number(rate) > 0 ? Number(rate) : 200;
  const effectiveMarkup =
    Number.isFinite(Number(markupValue)) && Number(markupValue) >= 0 ? Number(markupValue) : 0;
  const rawEtb =
    markupMode === "flat"
      ? usd * effectiveRate + effectiveMarkup
      : usd * effectiveRate * (1 + effectiveMarkup / 100);
  return roundToNiceEtb(rawEtb);
}
