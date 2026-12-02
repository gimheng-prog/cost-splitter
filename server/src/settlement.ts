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

/**
 * Greedy settlement: repeatedly match the largest creditor with the largest debtor
 * and transfer min(credit, debt). Works in integer cents, so every transfer is already
 * exact to 2dp and the books balance with no rounding remainder.
 */
export function computeSettlement(balances: { userId: number; netCents: number }[]): Transfer[] {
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
