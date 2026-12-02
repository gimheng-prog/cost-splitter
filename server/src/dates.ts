/**
 * True only for a real calendar date written as YYYY-MM-DD. Rejects shapes like 2026-2-3 and
 * impossible dates like 2026-02-30 or 2026-13-01, which Date.parse alone would accept or roll over.
 */
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  // Round trip: if the date rolled over (Feb 30 becomes Mar 2), the formatted value differs.
  return date.toISOString().slice(0, 10) === value;
}
