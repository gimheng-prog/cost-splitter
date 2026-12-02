import { Router } from 'express';
import { loadTripForMember, parseId, requireOwner } from '../access.js';
import { pool, withTransaction } from '../db.js';
import { ah, badRequest, HttpError, notFound } from '../errors.js';

export const tripsRouter = Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function optionalDate(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value);
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(s))) throw badRequest(`${label} must be a valid date`);
  return s;
}

async function tripMembers(tripId: number) {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email, tm.joined_at
       FROM trip_members tm JOIN users u ON u.id = tm.user_id
      WHERE tm.trip_id = $1 ORDER BY tm.joined_at, u.id`,
    [tripId],
  );
  return rows;
}

tripsRouter.get(
  '/',
  ah(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT t.id, t.name, t.description, to_char(t.start_date, 'YYYY-MM-DD') AS "startDate",
              to_char(t.end_date, 'YYYY-MM-DD') AS "endDate", t.currency, t.owner_id AS "ownerId",
              COALESCE((SELECT SUM(amount) FROM expenses e WHERE e.trip_id = t.id), 0)::text AS "totalSpend",
              (SELECT COUNT(*) FROM trip_members m WHERE m.trip_id = t.id)::int AS "memberCount"
         FROM trips t JOIN trip_members tm ON tm.trip_id = t.id AND tm.user_id = $1
        ORDER BY t.start_date DESC NULLS LAST, t.created_at DESC`,
      [req.user!.id],
    );
    res.json({ trips: rows.map((r) => ({ ...r, totalSpend: Number(r.totalSpend).toFixed(2) })) });
  }),
);

tripsRouter.post(
  '/',
  ah(async (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw badRequest('Trip name is required');
    if (name.length > 200) throw badRequest('Trip name must be 200 characters or fewer');
    const description = String(req.body?.description ?? '').trim() || null;
    const startDate = optionalDate(req.body?.startDate, 'Start date');
    const endDate = optionalDate(req.body?.endDate, 'End date');
    if (startDate && endDate && endDate < startDate) throw badRequest('End date cannot be before start date');
    const currency = String(req.body?.currency ?? 'SGD').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw badRequest('Currency must be a 3-letter code like SGD');

    const trip = await withTransaction(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO trips (name, description, start_date, end_date, currency, owner_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [name, description, startDate, endDate, currency, req.user!.id],
      );
      await c.query('INSERT INTO trip_members (trip_id, user_id) VALUES ($1, $2)', [rows[0].id, req.user!.id]);
      return rows[0];
    });
    res.status(201).json({ trip: await tripDetail(trip.id, req.user!.id) });
  }),
);

async function tripDetail(tripId: number, userId: number) {
  const t = await loadTripForMember(tripId, userId);
  const total = await pool.query('SELECT COALESCE(SUM(amount), 0)::text AS total FROM expenses WHERE trip_id = $1', [
    tripId,
  ]);
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    startDate: t.start_date,
    endDate: t.end_date,
    currency: t.currency,
    ownerId: t.owner_id,
    totalSpend: Number(total.rows[0].total).toFixed(2),
    members: await tripMembers(tripId),
  };
}

tripsRouter.get(
  '/:id',
  ah(async (req, res) => {
    res.json({ trip: await tripDetail(parseId(req.params.id), req.user!.id) });
  }),
);

tripsRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const trip = await loadTripForMember(parseId(req.params.id), req.user!.id);
    requireOwner(trip, req.user!.id, 'delete the trip');
    await pool.query('DELETE FROM trips WHERE id = $1', [trip.id]);
    res.json({ ok: true });
  }),
);

tripsRouter.post(
  '/:id/members',
  ah(async (req, res) => {
    const trip = await loadTripForMember(parseId(req.params.id), req.user!.id);
    requireOwner(trip, req.user!.id, 'add members');
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    if (!email) throw badRequest('Email is required');
    const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (!rows[0]) throw notFound('No registered user has that email. Ask them to sign up first.');
    try {
      await pool.query('INSERT INTO trip_members (trip_id, user_id) VALUES ($1, $2)', [trip.id, rows[0].id]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'That person is already a member');
      throw err;
    }
    res.status(201).json({ members: await tripMembers(trip.id) });
  }),
);

tripsRouter.delete(
  '/:id/members/:userId',
  ah(async (req, res) => {
    const trip = await loadTripForMember(parseId(req.params.id), req.user!.id);
    requireOwner(trip, req.user!.id, 'remove members');
    const userId = parseId(req.params.userId);
    if (userId === trip.owner_id) throw badRequest('The trip owner cannot be removed');
    const used = await pool.query(
      `SELECT 1 FROM expenses WHERE trip_id = $1 AND payer_id = $2
       UNION ALL
       SELECT 1 FROM expense_participants ep JOIN expenses e ON e.id = ep.expense_id
        WHERE e.trip_id = $1 AND ep.user_id = $2
       UNION ALL
       SELECT 1 FROM settlements WHERE trip_id = $1 AND (from_user_id = $2 OR to_user_id = $2)
       LIMIT 1`,
      [trip.id, userId],
    );
    if (used.rowCount) {
      throw new HttpError(409, 'This member is part of existing expenses or settlements and cannot be removed');
    }
    const del = await pool.query('DELETE FROM trip_members WHERE trip_id = $1 AND user_id = $2', [trip.id, userId]);
    if (!del.rowCount) throw notFound('That user is not a member of this trip');
    res.json({ members: await tripMembers(trip.id) });
  }),
);
