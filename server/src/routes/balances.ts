import { Router } from 'express';
import { assertMember, loadTripForMember, parseId } from '../access.js';
import { pool } from '../db.js';
import { ah, badRequest } from '../errors.js';
import { fromCents, isValidAmount, toCents } from '../money.js';
import { computeBalances, computeSettlement } from '../settlement.js';

export const balancesRouter = Router({ mergeParams: true });

async function tripLedger(tripId: number) {
  const members = (
    await pool.query(
      `SELECT u.id, u.name FROM trip_members tm JOIN users u ON u.id = tm.user_id
        WHERE tm.trip_id = $1 ORDER BY tm.joined_at, u.id`,
      [tripId],
    )
  ).rows as { id: number; name: string }[];
  const expenseRows = (
    await pool.query(
      `SELECT e.id, e.payer_id, e.amount::text AS amount, ep.user_id, ep.share_amount::text AS share
         FROM expenses e JOIN expense_participants ep ON ep.expense_id = e.id
        WHERE e.trip_id = $1`,
      [tripId],
    )
  ).rows;
  const expenses = new Map<number, { payerId: number; amountCents: number; shares: { userId: number; shareCents: number }[] }>();
  for (const r of expenseRows) {
    let e = expenses.get(r.id);
    if (!e) {
      e = { payerId: r.payer_id, amountCents: toCents(r.amount), shares: [] };
      expenses.set(r.id, e);
    }
    e.shares.push({ userId: r.user_id, shareCents: toCents(r.share) });
  }
  const settlementRows = (
    await pool.query(
      `SELECT s.id, s.from_user_id, s.to_user_id, s.amount::text AS amount, s.settled_at,
              fu.name AS from_name, tu.name AS to_name
         FROM settlements s JOIN users fu ON fu.id = s.from_user_id JOIN users tu ON tu.id = s.to_user_id
        WHERE s.trip_id = $1 ORDER BY s.settled_at DESC, s.id DESC`,
      [tripId],
    )
  ).rows;
  const balances = computeBalances(
    members.map((m) => m.id),
    [...expenses.values()],
    settlementRows.map((s) => ({ fromUserId: s.from_user_id, toUserId: s.to_user_id, amountCents: toCents(s.amount) })),
  );
  const names = new Map<number, string>(members.map((m) => [m.id, m.name]));
  // Include past members referenced by expenses (should not happen, but keeps names safe).
  return { balances, names, settlementRows };
}

balancesRouter.get(
  '/balances',
  ah(async (req, res) => {
    const trip = await loadTripForMember(parseId(req.params.id), req.user!.id);
    const { balances, names } = await tripLedger(trip.id);
    res.json({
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
  }),
);

balancesRouter.get(
  '/settlement',
  ah(async (req, res) => {
    const trip = await loadTripForMember(parseId(req.params.id), req.user!.id);
    const { balances, names, settlementRows } = await tripLedger(trip.id);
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
      pays: transfers.filter((t) => t.fromUserId === b.userId).map((t) => ({ toUserId: t.toUserId, toName: t.toName, amount: t.amount })),
      receives: transfers
        .filter((t) => t.toUserId === b.userId)
        .map((t) => ({ fromUserId: t.fromUserId, fromName: t.fromName, amount: t.amount })),
    }));
    res.json({
      currency: trip.currency,
      transfers,
      perMember,
      history: settlementRows.map((s) => ({
        id: s.id,
        fromUserId: s.from_user_id,
        fromName: s.from_name,
        toUserId: s.to_user_id,
        toName: s.to_name,
        amount: s.amount,
        settledAt: s.settled_at,
      })),
    });
  }),
);

balancesRouter.post(
  '/settlements',
  ah(async (req, res) => {
    const trip = await loadTripForMember(parseId(req.params.id), req.user!.id);
    const { rows } = await pool.query('SELECT user_id FROM trip_members WHERE trip_id = $1', [trip.id]);
    const memberIds = rows.map((r) => r.user_id as number);
    const fromUserId = Number(req.body?.fromUserId);
    const toUserId = Number(req.body?.toUserId);
    assertMember(memberIds, fromUserId, 'The payer');
    assertMember(memberIds, toUserId, 'The recipient');
    if (fromUserId === toUserId) throw badRequest('A person cannot pay themselves');
    if (!isValidAmount(req.body?.amount)) throw badRequest('Amount must be greater than 0 with at most 2 decimal places');
    const ins = await pool.query(
      `INSERT INTO settlements (trip_id, from_user_id, to_user_id, amount) VALUES ($1, $2, $3, $4)
       RETURNING id, from_user_id AS "fromUserId", to_user_id AS "toUserId", amount::text AS amount, settled_at AS "settledAt"`,
      [trip.id, fromUserId, toUserId, fromCents(toCents(req.body.amount))],
    );
    res.status(201).json({ settlement: ins.rows[0] });
  }),
);
