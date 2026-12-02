import { all, first } from './db.js';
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
export async function loadTripForMember(db: D1Database, tripId: number, userId: number): Promise<TripRow> {
  const trip = await first<TripRow & { is_member: number }>(
    db,
    `SELECT t.*, EXISTS (SELECT 1 FROM trip_members WHERE trip_id = t.id AND user_id = ?) AS is_member
       FROM trips t WHERE t.id = ?`,
    userId,
    tripId,
  );
  if (!trip) throw notFound('Trip not found');
  if (!trip.is_member) throw forbidden();
  return trip;
}

export async function tripMemberIds(db: D1Database, tripId: number): Promise<number[]> {
  const rows = await all<{ user_id: number }>(db, 'SELECT user_id FROM trip_members WHERE trip_id = ?', tripId);
  return rows.map((r) => r.user_id);
}

export function requireOwner(trip: TripRow, userId: number, action = 'do this') {
  if (trip.owner_id !== userId) throw forbidden(`Only the trip owner can ${action}`);
}

export function assertMember(memberIds: number[], userId: number, label: string) {
  if (!memberIds.includes(userId)) throw badRequest(`${label} must be a member of this trip`);
}
