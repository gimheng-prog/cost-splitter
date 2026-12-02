export interface Transfer {
  from: number;
  to: number;
  amountCents: number;
}

export interface ExpenseInput {
  payerId: number;
  amountCents: number;
  shares: { userId: number; shareCents: number }[];
}

export interface SettlementInput {
  fromUserId: number;
  toUserId: number;
  amountCents: number;
}

export interface MemberBalance {
  userId: number;
  paidCents: number;
  shareCents: number;
  /** Payments already sent (+) / received (−) through recorded settlements. */
  settledCents: number;
  /** paid − share + settled. Positive = others owe them; negative = they owe others. */
  netCents: number;
}

export function computeBalances(
  memberIds: number[],
  expenses: ExpenseInput[],
  settlements: SettlementInput[] = [],
): MemberBalance[] {
  const map = new Map<number, MemberBalance>();
  const get = (userId: number) => {
    let b = map.get(userId);
    if (!b) {
      b = { userId, paidCents: 0, shareCents: 0, settledCents: 0, netCents: 0 };
      map.set(userId, b);
    }
    return b;
  };
  memberIds.forEach(get);
  for (const e of expenses) {
    get(e.payerId).paidCents += e.amountCents;
    for (const s of e.shares) get(s.userId).shareCents += s.shareCents;
  }
  for (const s of settlements) {
    get(s.fromUserId).settledCents += s.amountCents;
    get(s.toUserId).settledCents -= s.amountCents;
  }
  for (const b of map.values()) b.netCents = b.paidCents - b.shareCents + b.settledCents;
  return [...map.values()];
}

/** Above this many people with a non-zero balance, settlement uses the greedy method (exact search is 2^n). */
export const EXACT_SETTLEMENT_MAX_PEOPLE = 8;

/**
 * Settles the balances with the fewest transfers. Everyone with a non-zero balance is split into
 * the largest possible number of zero-sum groups, and each group is settled on its own. A group of
 * k people needs k-1 transfers, so this is minimal. The search is exact up to
 * EXACT_SETTLEMENT_MAX_PEOPLE people; for bigger groups it falls back to greedy matching, which
 * is correct and balanced but may use more transfers than the minimum.
 */
export function computeSettlement(balances: { userId: number; netCents: number }[]): Transfer[] {
  const people = balances.filter((b) => b.netCents !== 0);
  const total = people.reduce((a, b) => a + b.netCents, 0);
  // Ledgers always sum to zero; if one doesn't, the grouping below wouldn't cover everyone, so use greedy.
  if (total !== 0 || people.length > EXACT_SETTLEMENT_MAX_PEOPLE) return greedySettlement(people);
  return zeroSumGroups(people.map((p) => p.netCents)).flatMap((group) =>
    greedySettlement(group.map((i) => people[i])),
  );
}

/**
 * Greedy settlement: repeatedly match the largest creditor with the largest debtor
 * and transfer min(credit, debt). Works in integer cents, so every transfer is already
 * exact to 2dp and the books balance with no rounding remainder.
 */
export function greedySettlement(balances: { userId: number; netCents: number }[]): Transfer[] {
  const creditors = balances.filter((b) => b.netCents > 0).map((b) => ({ id: b.userId, amt: b.netCents }));
  const debtors = balances.filter((b) => b.netCents < 0).map((b) => ({ id: b.userId, amt: -b.netCents }));
  const transfers: Transfer[] = [];
  const byAmountDesc = (a: { id: number; amt: number }, b: { id: number; amt: number }) =>
    b.amt - a.amt || a.id - b.id;

  while (creditors.length && debtors.length) {
    creditors.sort(byAmountDesc);
    debtors.sort(byAmountDesc);
    const c = creditors[0];
    const d = debtors[0];
    const amt = Math.min(c.amt, d.amt);
    transfers.push({ from: d.id, to: c.id, amountCents: amt });
    c.amt -= amt;
    d.amt -= amt;
    if (c.amt === 0) creditors.shift();
    if (d.amt === 0) debtors.shift();
  }
  return transfers;
}

/**
 * Partitions the indexes of `nets` into the largest number of groups whose nets each sum to zero
 * (bitmask DP over subsets, so only for small n). The nets must sum to zero overall.
 */
export function zeroSumGroups(nets: number[]): number[][] {
  const n = nets.length;
  const size = 1 << n;
  const full = size - 1;
  const sum = new Array<number>(size).fill(0);
  for (let mask = 1; mask < size; mask++) {
    const low = mask & -mask;
    sum[mask] = sum[mask ^ low] + nets[31 - Math.clz32(low)];
  }
  // best[mask] = most zero-sum groups that mask can be split into. pick[mask] = a member removed to get there.
  const best = new Array<number>(size).fill(0);
  const pick = new Array<number>(size).fill(-1);
  for (let mask = 1; mask < size; mask++) {
    for (let i = 0; i < n; i++) {
      if (!(mask & (1 << i))) continue;
      const candidate = best[mask ^ (1 << i)];
      if (pick[mask] === -1 || candidate > best[mask]) {
        best[mask] = candidate;
        pick[mask] = i;
      }
    }
    if (sum[mask] === 0) best[mask] += 1;
  }
  // Walking the removals from the full set, the zero-sum masks are nested; the differences are the groups.
  const cuts: number[] = [];
  for (let mask = full; mask !== 0; mask ^= 1 << pick[mask]) {
    if (sum[mask] === 0) cuts.push(mask);
  }
  return cuts.map((mask, k) => {
    const rest = k + 1 < cuts.length ? cuts[k + 1] : 0;
    const group: number[] = [];
    for (let i = 0; i < n; i++) if ((mask ^ rest) & (1 << i)) group.push(i);
    return group;
  });
}
