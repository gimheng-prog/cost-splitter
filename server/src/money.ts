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

/** Convert percentages (summing to 100) into cent shares that sum exactly to the total. */
export function percentSplit(totalCents: number, percents: number[]): number[] | null {
  if (percents.some((p) => p < 0 || !Number.isFinite(p))) return null;
  const sum = percents.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > 0.01) return null;
  const raw = percents.map((p) => Math.round((totalCents * p) / 100));
  return reconcileShares(totalCents, raw) ?? forceReconcile(totalCents, raw);
}

function forceReconcile(totalCents: number, shares: number[]): number[] {
  const result = [...shares];
  let largest = 0;
  result.forEach((s, i) => {
    if (s > result[largest]) largest = i;
  });
  result[largest] += totalCents - result.reduce((a, b) => a + b, 0);
  return result;
}
