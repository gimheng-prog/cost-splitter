import { describe, expect, it } from 'vitest';
import { isValidIsoDate } from '../src/dates.js';

describe('isValidIsoDate', () => {
  it('accepts real calendar dates, including leap days', () => {
    expect(isValidIsoDate('2026-03-01')).toBe(true);
    expect(isValidIsoDate('2026-02-28')).toBe(true);
    expect(isValidIsoDate('2028-02-29')).toBe(true);
    expect(isValidIsoDate('2026-12-31')).toBe(true);
  });

  it('rejects impossible calendar dates', () => {
    expect(isValidIsoDate('2026-02-30')).toBe(false);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-04-31')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-00-10')).toBe(false);
    expect(isValidIsoDate('2026-01-00')).toBe(false);
  });

  it('rejects other shapes', () => {
    expect(isValidIsoDate('2026-3-1')).toBe(false);
    expect(isValidIsoDate('2026/03/01')).toBe(false);
    expect(isValidIsoDate('2026-03-01T00:00:00Z')).toBe(false);
    expect(isValidIsoDate('')).toBe(false);
  });
});
