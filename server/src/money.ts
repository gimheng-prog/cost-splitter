/** All money math is done in integer cents to avoid floating-point drift. */

export function toCents(value: string | number): number {
  return Math.round(Number(value) * 100);
}

export function fromCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** True if the value is a positive number with at most 2 decimal places. */
export function isValidAmount(value: unknown): boolean {
  const s = String(value ?? '').trim();
  return /^\d+(\.\d{1,2})?$/.test(s) && Number(s) > 0;
}

/** Split `totalCents` equally; leftover cents go to the first participants so the sum is exact. */
export function equalSplit(totalCents: number, count: number): number[] {
  const base = Math.floor(totalCents / count);
  const remainder = totalCents - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < remainder ? 1 : 0));
}

/**
 * Validate custom shares against the total. Shares within ±1 cent of the total are
 * accepted and the difference is absorbed by the largest share. Returns null if invalid.
 */
export function reconcileShares(totalCents: number, shares: number[]): number[] | null {
  if (shares.some((s) => s < 0 || !Number.isFinite(s))) return null;
  const sum = shares.reduce((a, b) => a + b, 0);
  const diff = totalCents - sum;
  if (Math.abs(diff) > 1) return null;
  if (diff === 0) return shares;
  const result = [...shares];
  let largest = 0;
  result.forEach((s, i) => {
    if (s > result[largest]) largest = i;
  });
  result[largest] += diff;
  return result;
}

/** Percentages must sum to exactly 100, allowing only floating-point noise. */
const PERCENT_EPSILON = 1e-9;

/**
 * Convert percentages (which must sum to exactly 100) into whole-cent shares that add up to the total.
 * Each share is the exact amount rounded down to a cent, and the leftover cents go to the shares that
 * lost the most in rounding (largest remainder). So every share is within one cent of its exact value.
 */
export function percentSplit(totalCents: number, percents: number[]): number[] | null {
  if (percents.some((p) => p < 0 || !Number.isFinite(p))) return null;
  const sum = percents.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > PERCENT_EPSILON) return null;
  const exact = percents.map((p) => (totalCents * p) / 100);
  const shares = exact.map((x) => Math.floor(x));
  const leftover = totalCents - shares.reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((_, i) => i)
    .sort((a, b) => exact[b] - shares[b] - (exact[a] - shares[a]) || a - b);
  for (let k = 0; k < leftover; k++) shares[byRemainder[k % byRemainder.length]] += 1;
  return shares;
}
