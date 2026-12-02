import { describe, expect, it } from 'vitest';
import { equalSplit, fromCents, isValidAmount, percentSplit, reconcileShares, toCents } from '../src/money.js';
import { computeBalances, computeSettlement } from '../src/settlement.js';

describe('money helpers', () => {
  it('converts between cents and strings', () => {
    expect(toCents('12.34')).toBe(1234);
    expect(toCents('0.1')).toBe(10);
    expect(fromCents(1234)).toBe('12.34');
    expect(fromCents(-5)).toBe('-0.05');
  });

  it('validates amounts', () => {
    expect(isValidAmount('10')).toBe(true);
    expect(isValidAmount('10.5')).toBe(true);
    expect(isValidAmount('10.55')).toBe(true);
    expect(isValidAmount('10.555')).toBe(false);
    expect(isValidAmount('0')).toBe(false);
    expect(isValidAmount('-3')).toBe(false);
    expect(isValidAmount('abc')).toBe(false);
  });

  it('splits equally with exact cents', () => {
    expect(equalSplit(1000, 3)).toEqual([334, 333, 333]);
    expect(equalSplit(9000, 3)).toEqual([3000, 3000, 3000]);
  });

  it('accepts custom shares within 1 cent and adjusts the largest', () => {
    expect(reconcileShares(1000, [333, 333, 333])).toEqual([334, 333, 333]);
    expect(reconcileShares(1000, [300, 500, 199])).toEqual([300, 501, 199]);
    expect(reconcileShares(1000, [300, 300, 300])).toBeNull();
  });

  it('splits by percentage', () => {
    expect(percentSplit(1000, [50, 25, 25])).toEqual([500, 250, 250]);
    expect(percentSplit(1000, [33.33, 33.33, 33.34])).toEqual([334, 333, 333]);
    expect(percentSplit(1000, [50, 40])).toBeNull();
  });
});

describe('settlement algorithm', () => {
  it('matches largest creditor with largest debtor', () => {
    const transfers = computeSettlement([
      { userId: 1, netCents: 5000 },
      { userId: 2, netCents: -1000 },
      { userId: 3, netCents: -4000 },
    ]);
    expect(transfers).toEqual([
      { from: 3, to: 1, amountCents: 4000 },
      { from: 2, to: 1, amountCents: 1000 },
    ]);
  });

  it('handles multiple creditors and debtors', () => {
    const transfers = computeSettlement([
      { userId: 1, netCents: 6000 },
      { userId: 2, netCents: 2000 },
      { userId: 3, netCents: -8000 },
    ]);
    expect(transfers).toEqual([
      { from: 3, to: 1, amountCents: 6000 },
      { from: 3, to: 2, amountCents: 2000 },
    ]);
  });

  it('returns no transfers when everyone is even', () => {
    expect(computeSettlement([{ userId: 1, netCents: 0 }, { userId: 2, netCents: 0 }])).toEqual([]);
  });

  it('applies recorded settlements to balances', () => {
    const balances = computeBalances(
      [1, 2],
      [{ payerId: 1, amountCents: 2000, shares: [{ userId: 1, shareCents: 1000 }, { userId: 2, shareCents: 1000 }] }],
      [{ fromUserId: 2, toUserId: 1, amountCents: 400 }],
    );
    expect(balances.find((b) => b.userId === 1)?.netCents).toBe(600);
    expect(balances.find((b) => b.userId === 2)?.netCents).toBe(-600);
    expect(computeSettlement(balances)).toEqual([{ from: 2, to: 1, amountCents: 600 }]);
  });

  it('always balances to zero for random ledgers', () => {
    for (let run = 0; run < 200; run++) {
      const n = 2 + Math.floor(Math.random() * 6);
      const ids = Array.from({ length: n }, (_, i) => i + 1);
      const expenses = Array.from({ length: 1 + Math.floor(Math.random() * 10) }, () => {
        const amountCents = 1 + Math.floor(Math.random() * 100000);
        const parts = ids.filter(() => Math.random() > 0.3);
        const who = parts.length ? parts : [ids[0]];
        const split = equalSplit(amountCents, who.length);
        return {
          payerId: ids[Math.floor(Math.random() * n)],
          amountCents,
          shares: who.map((userId, i) => ({ userId, shareCents: split[i] })),
        };
      });
      const balances = computeBalances(ids, expenses);
      expect(balances.reduce((a, b) => a + b.netCents, 0)).toBe(0);
      const transfers = computeSettlement(balances);
      expect(transfers.length).toBeLessThanOrEqual(n - 1);
      const after = new Map(balances.map((b) => [b.userId, b.netCents]));
      for (const t of transfers) {
        after.set(t.from, after.get(t.from)! + t.amountCents);
        after.set(t.to, after.get(t.to)! - t.amountCents);
      }
      expect([...after.values()].every((v) => v === 0)).toBe(true);
    }
  });
});
