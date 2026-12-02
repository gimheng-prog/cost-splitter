import { describe, expect, it } from 'vitest';
import { equalSplit, fromCents, isValidAmount, percentSplit, reconcileShares, toCents } from '../src/money.js';
import { computeBalances, computeSettlement, greedySettlement } from '../src/settlement.js';

type Balance = { userId: number; netCents: number };

/** Checks that applying the transfers brings every balance to zero and every transfer is positive. */
function expectSettles(balances: Balance[], transfers: { from: number; to: number; amountCents: number }[]) {
  const net = new Map(balances.map((b) => [b.userId, b.netCents]));
  for (const t of transfers) {
    expect(t.amountCents).toBeGreaterThan(0);
    net.set(t.from, net.get(t.from)! + t.amountCents);
    net.set(t.to, net.get(t.to)! - t.amountCents);
  }
  expect([...net.values()].every((v) => v === 0)).toBe(true);
}

/**
 * Independent oracle: the minimum number of transfers equals the minimum, over all ways to split the
 * people into zero-sum groups, of (group size - 1) added up. Brute force, so only for a handful of people.
 */
function minimumTransfers(nets: number[]): number {
  let best = Infinity;
  const recurse = (remaining: number[], cost: number) => {
    if (cost >= best) return;
    if (remaining.length === 0) {
      best = cost;
      return;
    }
    const [first, ...rest] = remaining;
    for (let s = 0; s < 1 << rest.length; s++) {
      const block = [first];
      const left: number[] = [];
      rest.forEach((x, j) => (s & (1 << j) ? block : left).push(x));
      if (block.reduce((a, i) => a + nets[i], 0) === 0) recurse(left, cost + block.length - 1);
    }
  };
  recurse(nets.map((_, i) => i), 0);
  return best;
}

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
    // 33.33% of 10.00 is 3.333, so the leftover cent goes to the share that lost the most to rounding.
    expect(percentSplit(1000, [33.33, 33.33, 33.34])).toEqual([333, 333, 334]);
    expect(percentSplit(1000, [50, 40])).toBeNull();
  });

  it('requires percentages to sum to exactly 100', () => {
    expect(percentSplit(1000, [50, 49.99])).toBeNull();
    expect(percentSplit(1000, [50.01, 49.98])).toBeNull();
    expect(percentSplit(1000, [100.01])).toBeNull();
    // 50.01% of 10.00 is 5.001, which rounds to 5.00 (the cent is the limit); the 49.99% share takes the 5.00 remainder.
    expect(percentSplit(1000, [50.01, 49.99])).toEqual([500, 500]);
  });

  it('gives percentage shares that add up exactly and are each within a cent of the exact amount', () => {
    for (let run = 0; run < 300; run++) {
      // Random percentages in hundredths that sum to exactly 100.00.
      const n = 1 + Math.floor(Math.random() * 6);
      const points = [0, ...Array.from({ length: n - 1 }, () => 1 + Math.floor(Math.random() * 9999)), 10000].sort(
        (a, b) => a - b,
      );
      const percents = points.slice(1).map((p, i) => (p - points[i]) / 100);
      const total = Math.floor(Math.random() * 1_000_000);
      const shares = percentSplit(total, percents);
      expect(shares).not.toBeNull();
      expect(shares!.reduce((a, b) => a + b, 0)).toBe(total);
      shares!.forEach((s, i) => expect(Math.abs(s - (total * percents[i]) / 100)).toBeLessThan(1));
    }
  });
});

describe('settlement algorithm', () => {
  it('settles a simple ledger with two transfers', () => {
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

  it('uses fewer transfers than greedy matching when a smaller group already balances', () => {
    // Greedy pairs +5 with -4, then +5 with -2, and so on, which takes 4 transfers. But {+5, -5} and
    // {-2, -4, +6} each balance on their own, so 3 transfers are enough.
    const balances = [5, -5, -2, -4, 6].map((netCents, i) => ({ userId: i + 1, netCents }));
    expect(greedySettlement(balances)).toHaveLength(4);
    const transfers = computeSettlement(balances);
    expect(transfers).toHaveLength(3);
    expectSettles(balances, transfers);
  });

  it('matches the brute-force minimum number of transfers on random small ledgers', () => {
    for (let run = 0; run < 300; run++) {
      const n = 2 + Math.floor(Math.random() * 6);
      const nets = Array.from({ length: n - 1 }, () => Math.floor(Math.random() * 21) - 10);
      nets.push(-nets.reduce((a, b) => a + b, 0));
      const balances = nets.map((netCents, i) => ({ userId: i + 1, netCents }));
      const transfers = computeSettlement(balances);
      expect(transfers).toHaveLength(minimumTransfers(nets));
      expectSettles(balances, transfers);
    }
  });

  it('falls back to greedy matching above the exact-search limit, and still balances', () => {
    // Nine people with non-zero balances is above EXACT_SETTLEMENT_MAX_PEOPLE (8).
    const balances = [9, 7, 5, 3, 1, -2, -4, -6, -13].map((netCents, i) => ({ userId: i + 1, netCents }));
    const transfers = computeSettlement(balances);
    expect(transfers).toEqual(greedySettlement(balances));
    expectSettles(balances, transfers);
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
      expectSettles(balances, transfers);
    }
  });
});
