import { Hono } from 'hono';
import { loadTripForMember, parseId, requireOwner } from '../access.js';
import { readBody } from '../body.js';
import { all, first, run } from '../db.js';
import { badRequest, HttpError, isUniqueViolation, notFound } from '../errors.js';
import { isValidIsoDate } from '../dates.js';
import { fromCents } from '../money.js';
import type { AppEnv } from '../types.js';

export const tripRoutes = new Hono<AppEnv>();

function optionalDate(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value);
  if (!isValidIsoDate(s)) throw badRequest(`${label} must be a valid date`);
  return s;
}

/**
 * Lists trip members. Emails are included only for the trip owner (who manages membership)
 * and for the viewer's own row. Other members see names only.
 */
async function tripMembers(db: D1Database, tripId: number, viewerId: number, ownerId: number) {
  const rows = await all<{ id: number; name: string; email: string; joined_at: string }>(
    db,
    `SELECT u.id, u.name, u.email, tm.joined_at
       FROM trip_members tm JOIN users u ON u.id = tm.user_id
      WHERE tm.trip_id = ? ORDER BY tm.id`,
    tripId,
  );
  const canSeeEmails = viewerId === ownerId;
  return rows.map(({ email, ...member }) =>
    canSeeEmails || member.id === viewerId ? { ...member, email } : member,
  );
}

async function tripDetail(db: D1Database, tripId: number, userId: number) {
  const t = await loadTripForMember(db, tripId, userId);
  const total = await first<{ total: number }>(
    db,
    'SELECT COALESCE(SUM(amount_cents), 0) AS total FROM expenses WHERE trip_id = ?',
    tripId,
  );
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    startDate: t.start_date,
    endDate: t.end_date,
    currency: t.currency,
    ownerId: t.owner_id,
    totalSpend: fromCents(total!.total),
    members: await tripMembers(db, tripId, userId, t.owner_id),
  };
}

tripRoutes.get('/', async (c) => {
  const rows = await all<Record<string, unknown> & { totalCents: number }>(
    c.env.DB,
    `SELECT t.id, t.name, t.description, t.start_date AS startDate, t.end_date AS endDate, t.currency,
            t.owner_id AS ownerId,
            COALESCE((SELECT SUM(amount_cents) FROM expenses e WHERE e.trip_id = t.id), 0) AS totalCents,
            (SELECT COUNT(*) FROM trip_members m WHERE m.trip_id = t.id) AS memberCount
       FROM trips t JOIN trip_members tm ON tm.trip_id = t.id AND tm.user_id = ?
      ORDER BY t.start_date DESC NULLS LAST, t.created_at DESC, t.id DESC`,
    c.get('user').id,
  );
  return c.json({ trips: rows.map(({ totalCents, ...r }) => ({ ...r, totalSpend: fromCents(totalCents) })) });
});

tripRoutes.post('/', async (c) => {
  const body = await readBody(c);
  const name = String(body.name ?? '').trim();
  if (!name) throw badRequest('Trip name is required');
  if (name.length > 200) throw badRequest('Trip name must be 200 characters or fewer');
  const description = String(body.description ?? '').trim() || null;
  const startDate = optionalDate(body.startDate, 'Start date');
  const endDate = optionalDate(body.endDate, 'End date');
  if (startDate && endDate && endDate < startDate) throw badRequest('End date cannot be before start date');
  const currency = String(body.currency ?? 'SGD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw badRequest('Currency must be a 3-letter code like SGD');

  const db = c.env.DB;
  const userId = c.get('user').id;
  // One batch = one transaction, and D1 runs writes one at a time, so MAX(id) is the trip just inserted.
  const results = await db.batch([
    db
      .prepare('INSERT INTO trips (name, description, start_date, end_date, currency, owner_id) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(name, description, startDate, endDate, currency, userId),
    db.prepare('INSERT INTO trip_members (trip_id, user_id) VALUES ((SELECT MAX(id) FROM trips), ?)').bind(userId),
    db.prepare('SELECT MAX(id) AS id FROM trips'),
  ]);
  const tripId = (results[2].results[0] as { id: number }).id;
  return c.json({ trip: await tripDetail(db, tripId, userId) }, 201);
});

tripRoutes.get('/:id', async (c) => {
  return c.json({ trip: await tripDetail(c.env.DB, parseId(c.req.param('id')), c.get('user').id) });
});

tripRoutes.delete('/:id', async (c) => {
  const trip = await loadTripForMember(c.env.DB, parseId(c.req.param('id')), c.get('user').id);
  requireOwner(trip, c.get('user').id, 'delete the trip');
  await run(c.env.DB, 'DELETE FROM trips WHERE id = ?', trip.id);
  return c.json({ ok: true });
});

tripRoutes.post('/:id/members', async (c) => {
  const db = c.env.DB;
  const trip = await loadTripForMember(db, parseId(c.req.param('id')), c.get('user').id);
  requireOwner(trip, c.get('user').id, 'add members');
  const body = await readBody(c);
  const email = String(body.email ?? '').trim().toLowerCase();
  if (!email) throw badRequest('Email is required');
  const user = await first<{ id: number }>(db, 'SELECT id FROM users WHERE email = ?', email);
  if (!user) throw notFound('No registered user has that email. Ask them to sign up first.');
  try {
    await run(db, 'INSERT INTO trip_members (trip_id, user_id) VALUES (?, ?)', trip.id, user.id);
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'That person is already a member');
    throw err;
  }
  return c.json({ members: await tripMembers(db, trip.id, c.get('user').id, trip.owner_id) }, 201);
});

tripRoutes.delete('/:id/members/:userId', async (c) => {
  const db = c.env.DB;
  const trip = await loadTripForMember(db, parseId(c.req.param('id')), c.get('user').id);
  requireOwner(trip, c.get('user').id, 'remove members');
  const userId = parseId(c.req.param('userId'));
  if (userId === trip.owner_id) throw badRequest('The trip owner cannot be removed');
  const used = await first(
    db,
    `SELECT 1 FROM expenses WHERE trip_id = ?1 AND payer_id = ?2
     UNION ALL
     SELECT 1 FROM expense_participants ep JOIN expenses e ON e.id = ep.expense_id
      WHERE e.trip_id = ?1 AND ep.user_id = ?2
     UNION ALL
     SELECT 1 FROM settlements WHERE trip_id = ?1 AND (from_user_id = ?2 OR to_user_id = ?2)
     LIMIT 1`,
    trip.id,
    userId,
  );
  if (used) throw new HttpError(409, 'This member is part of existing expenses or settlements and cannot be removed');
  const del = await run(db, 'DELETE FROM trip_members WHERE trip_id = ? AND user_id = ?', trip.id, userId);
  if (!del.meta.changes) throw notFound('That user is not a member of this trip');
  return c.json({ members: await tripMembers(db, trip.id, c.get('user').id, trip.owner_id) });
});
