import { Hono } from 'hono';
import { assertMember, loadTripForMember, parseId, tripMemberIds } from '../access.js';
import { readBody } from '../body.js';
import { all, first } from '../db.js';
import { badRequest, forbidden } from '../errors.js';
import { fromCents, isValidAmount, toCents } from '../money.js';
import { computeBalances, computeSettlement } from '../settlement.js';
import type { AppEnv } from '../types.js';

/** Routes nested under /api/trips/:id */
export const balanceRoutes = new Hono<AppEnv>();

interface SettlementRow {
  id: number;
  from_user_id: number;
  to_user_id: number;
  amount_cents: number;
  settled_at: string;
  from_name: string;
  to_name: string;
}

interface SettlementInsertRow {
  id: number;
  fromUserId: number;
  toUserId: number;
  amountCents: number;
  settledAt: string;
}

/**
 * SQL for a member's net balance on a trip, the same as computeBalances: paid − share + sent − received.
 * Uses ?1 for the trip id and `userParam` (e.g. '?2') for the member id.
 */
function netSql(userParam: string): string {
  return `((SELECT COALESCE(SUM(amount_cents), 0) FROM expenses WHERE trip_id = ?1 AND payer_id = ${userParam})
    - (SELECT COALESCE(SUM(ep.share_cents), 0) FROM expense_participants ep JOIN expenses e ON e.id = ep.expense_id
        WHERE e.trip_id = ?1 AND ep.user_id = ${userParam})
    + (SELECT COALESCE(SUM(amount_cents), 0) FROM settlements WHERE trip_id = ?1 AND from_user_id = ${userParam})
    - (SELECT COALESCE(SUM(amount_cents), 0) FROM settlements WHERE trip_id = ?1 AND to_user_id = ${userParam}))`;
}

async function tripLedger(db: D1Database, tripId: number) {
  const [members, shareRows, settlementRows] = await Promise.all([
    all<{ id: number; name: string }>(
      db,
      `SELECT u.id, u.name FROM trip_members tm JOIN users u ON u.id = tm.user_id
        WHERE tm.trip_id = ? ORDER BY tm.id`,
      tripId,
    ),
    all<{ id: number; payer_id: number; amount_cents: number; user_id: number; share_cents: number }>(
      db,
      `SELECT e.id, e.payer_id, e.amount_cents, ep.user_id, ep.share_cents
         FROM expenses e JOIN expense_participants ep ON ep.expense_id = e.id
        WHERE e.trip_id = ?`,
      tripId,
    ),
    all<SettlementRow>(
      db,
      `SELECT s.id, s.from_user_id, s.to_user_id, s.amount_cents, s.settled_at,
              fu.name AS from_name, tu.name AS to_name
         FROM settlements s JOIN users fu ON fu.id = s.from_user_id JOIN users tu ON tu.id = s.to_user_id
        WHERE s.trip_id = ? ORDER BY s.settled_at DESC, s.id DESC`,
      tripId,
    ),
  ]);
  const expenses = new Map<number, { payerId: number; amountCents: number; shares: { userId: number; shareCents: number }[] }>();
  for (const r of shareRows) {
    let e = expenses.get(r.id);
    if (!e) {
      e = { payerId: r.payer_id, amountCents: r.amount_cents, shares: [] };
      expenses.set(r.id, e);
    }
    e.shares.push({ userId: r.user_id, shareCents: r.share_cents });
  }
  const balances = computeBalances(
    members.map((m) => m.id),
    [...expenses.values()],
    settlementRows.map((s) => ({ fromUserId: s.from_user_id, toUserId: s.to_user_id, amountCents: s.amount_cents })),
  );
  const names = new Map<number, string>(members.map((m) => [m.id, m.name]));
  return { balances, names, settlementRows };
}

balanceRoutes.get('/balances', async (c) => {
  const trip = await loadTripForMember(c.env.DB, parseId(c.req.param('id')), c.get('user').id);
  const { balances, names } = await tripLedger(c.env.DB, trip.id);
  return c.json({
    currency: trip.currency,
    balances: balances.map((b) => ({
      userId: b.userId,
      name: names.get(b.userId) ?? 'Former member',
      paid: fromCents(b.paidCents),
      share: fromCents(b.shareCents),
      settled: fromCents(b.settledCents),
      net: fromCents(b.netCents),
    })),
  });
});

balanceRoutes.get('/settlement', async (c) => {
  const trip = await loadTripForMember(c.env.DB, parseId(c.req.param('id')), c.get('user').id);
  const { balances, names, settlementRows } = await tripLedger(c.env.DB, trip.id);
  const name = (id: number) => names.get(id) ?? 'Former member';
  const transfers = computeSettlement(balances).map((t) => ({
    fromUserId: t.from,
    fromName: name(t.from),
    toUserId: t.to,
    toName: name(t.to),
    amount: fromCents(t.amountCents),
  }));
  // Same transfers viewed per person: what each pays and what each receives.
  const perMember = balances.map((b) => ({
    userId: b.userId,
    name: name(b.userId),
    pays: transfers
      .filter((t) => t.fromUserId === b.userId)
      .map((t) => ({ toUserId: t.toUserId, toName: t.toName, amount: t.amount })),
    receives: transfers
      .filter((t) => t.toUserId === b.userId)
      .map((t) => ({ fromUserId: t.fromUserId, fromName: t.fromName, amount: t.amount })),
  }));
  return c.json({
    currency: trip.currency,
    transfers,
    perMember,
    history: settlementRows.map((s) => ({
      id: s.id,
      fromUserId: s.from_user_id,
      fromName: s.from_name,
      toUserId: s.to_user_id,
      toName: s.to_name,
      amount: fromCents(s.amount_cents),
      settledAt: s.settled_at,
    })),
  });
});

balanceRoutes.post('/settlements', async (c) => {
  const db = c.env.DB;
  const userId = c.get('user').id;
  const trip = await loadTripForMember(db, parseId(c.req.param('id')), userId);
  const memberIds = await tripMemberIds(db, trip.id);
  const body = await readBody(c);
  const fromUserId = Number(body.fromUserId);
  const toUserId = Number(body.toUserId);
  assertMember(memberIds, fromUserId, 'The payer');
  assertMember(memberIds, toUserId, 'The recipient');
  if (fromUserId === toUserId) throw badRequest('A person cannot pay themselves');
  if (fromUserId !== userId && toUserId !== userId) {
    throw forbidden('Only the person paying or the person receiving the payment can record it');
  }
  if (!isValidAmount(body.amount)) throw badRequest('Amount must be greater than 0 with at most 2 decimal places');
  const paidCents = toCents(String(body.amount));

  // The cap check and the insert are one statement, so two requests at the same time can't both pass it.
  // The row is only inserted while the amount is at most the payer's debt and at most the recipient's credit.
  // ?1 = trip, ?2 = payer, ?3 = recipient, ?4 = amount.
  const row = await first<SettlementInsertRow>(
    db,
    `INSERT INTO settlements (trip_id, from_user_id, to_user_id, amount_cents)
     SELECT ?1, ?2, ?3, ?4
      WHERE ?4 <= -${netSql('?2')} AND ?4 <= ${netSql('?3')}
     RETURNING id, from_user_id AS fromUserId, to_user_id AS toUserId, amount_cents AS amountCents, settled_at AS settledAt`,
    trip.id,
    fromUserId,
    toUserId,
    paidCents,
  );
  if (!row) {
    // Nothing was inserted, so look up the reason for the error message.
    const { balances } = await tripLedger(db, trip.id);
    const net = (id: number) => balances.find((b) => b.userId === id)?.netCents ?? 0;
    if (net(fromUserId) >= 0) throw badRequest('The payer does not owe anyone on this trip');
    if (net(toUserId) <= 0) throw badRequest('The recipient is not owed money on this trip');
    const outstanding = Math.min(-net(fromUserId), net(toUserId));
    throw badRequest(`Amount is more than the outstanding balance of ${fromCents(outstanding)}`);
  }
  const { amountCents, ...rest } = row;
  return c.json({ settlement: { ...rest, amount: fromCents(amountCents) } }, 201);
});
