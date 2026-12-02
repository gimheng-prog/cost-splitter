import { pool } from './db.js';
import { badRequest, forbidden, notFound } from './errors.js';

export interface TripRow {
  id: number;
  name: string;
  description: string | null;
  start_date: string | null;
  end_date: string | null;
  currency: string;
  owner_id: number;
  created_at: string;
}

export function parseId(value: unknown): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw notFound();
  return id;
}

/** Loads a trip and verifies the user is a member (404 if missing, 403 if not a member). */
export async function loadTripForMember(tripId: number, userId: number): Promise<TripRow> {
  const { rows } = await pool.query<TripRow>(
    `SELECT id, name, description, to_char(start_date, 'YYYY-MM-DD') AS start_date,
            to_char(end_date, 'YYYY-MM-DD') AS end_date, currency, owner_id, created_at
       FROM trips WHERE id = $1`,
    [tripId],
  );
  const trip = rows[0];
  if (!trip) throw notFound('Trip not found');
  const m = await pool.query('SELECT 1 FROM trip_members WHERE trip_id = $1 AND user_id = $2', [tripId, userId]);
  if (!m.rowCount) throw forbidden();
  return trip;
}

export async function tripMemberIds(tripId: number): Promise<number[]> {
  const { rows } = await pool.query('SELECT user_id FROM trip_members WHERE trip_id = $1', [tripId]);
  return rows.map((r) => r.user_id as number);
}

export function requireOwner(trip: TripRow, userId: number, action = 'do this') {
  if (trip.owner_id !== userId) throw forbidden(`Only the trip owner can ${action}`);
}

export function assertMember(memberIds: number[], userId: number, label: string) {
  if (!memberIds.includes(userId)) throw badRequest(`${label} must be a member of this trip`);
}
