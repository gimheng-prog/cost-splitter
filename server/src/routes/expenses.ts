import { Buffer } from 'node:buffer';
import { Hono } from 'hono';
import { assertMember, loadTripForMember, parseId, tripMemberIds } from '../access.js';
import { type Body, readBody } from '../body.js';
import { all, first, run } from '../db.js';
import { isValidIsoDate } from '../dates.js';
import { badRequest, forbidden, HttpError, notFound } from '../errors.js';
import { equalSplit, fromCents, isValidAmount, percentSplit, reconcileShares, toCents } from '../money.js';
import type { AppEnv } from '../types.js';

export const CATEGORIES = ['Food', 'Transport', 'Accommodation', 'Activities', 'Shopping', 'Other'] as const;
const RECEIPT_TYPES = ['image/jpeg', 'image/png'];
/**
 * Receipts are stored in D1 as base64, and a D1 row is capped at 2 MB, so the stored image must stay
 * under about 1.4 MB. The app shrinks phone photos before uploading, so this is rarely reached.
 */
export const MAX_RECEIPT_BYTES = 1_400_000;

/** Routes nested under /api/trips/:id/expenses */
export const tripExpenseRoutes = new Hono<AppEnv>();
/** Routes under /api/expenses */
export const expenseRoutes = new Hono<AppEnv>();

function parseJsonField<T>(value: unknown, label: string): T | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    throw badRequest(`${label} is not valid`);
  }
}

/**
 * Reads one custom share from the request. Only numbers and numeric strings are accepted (not null,
 * booleans or arrays, which JavaScript would silently coerce). Amount shares have at most 2 decimals.
 */
function parseShare(value: unknown, splitMode: string): number {
  if (value === undefined || value === '') throw badRequest('Enter a share for every selected participant');
  if (typeof value !== 'number' && typeof value !== 'string') throw badRequest('Each share must be a number');
  const s = value.toString().trim();
  if (s === '') throw badRequest('Enter a share for every selected participant');
  if (splitMode === 'amount') {
    if (!/^\d+(\.\d{1,2})?$/.test(s)) {
      throw badRequest('Each amount must be a positive number with at most 2 decimal places');
    }
  } else if (!/^\d+(\.\d+)?$/.test(s)) {
    throw badRequest('Each percentage must be a non-negative number');
  }
  return Number(s);
}

interface ParsedExpense {
  description: string;
  amountCents: number;
  payerId: number;
  category: string;
  expenseDate: string;
  shares: { userId: number; shareCents: number }[];
}

function parseExpenseBody(body: Body, memberIds: number[], userId: number): ParsedExpense {
  const description = String(body.description ?? '').trim();
  if (!description) throw badRequest('Item description is required');
  if (description.length > 500) throw badRequest('Description must be 500 characters or fewer');
  if (!isValidAmount(body.amount)) throw badRequest('Amount must be greater than 0 with at most 2 decimal places');
  const amountCents = toCents(String(body.amount));
  if (amountCents > 99_999_999) throw badRequest('Amount is too large');

  const payerId = body.payerId ? Number(body.payerId) : userId;
  assertMember(memberIds, payerId, 'Payer');

  const category = String(body.category ?? 'Other');
  if (!(CATEGORIES as readonly string[]).includes(category)) throw badRequest('Please choose a valid category');

  const expenseDate = body.expenseDate ? String(body.expenseDate) : new Date().toISOString().slice(0, 10);
  if (!isValidIsoDate(expenseDate)) throw badRequest('Date must be a valid date');

  const participants = parseJsonField<unknown[]>(body.participants, 'Participants') ?? memberIds;
  if (!Array.isArray(participants)) throw badRequest('Participants must be a list');
  const participantIds = [...new Set(participants.map(Number))];
  if (participantIds.length === 0) throw badRequest('An expense needs at least one participant');
  participantIds.forEach((id) => assertMember(memberIds, id, 'Every participant'));

  const splitMode = String(body.splitMode ?? 'equal');
  let cents: number[] | null;
  if (splitMode === 'equal') {
    cents = equalSplit(amountCents, participantIds.length);
  } else if (splitMode === 'amount' || splitMode === 'percent') {
    const raw = parseJsonField<Record<string, unknown>>(body.shares, 'Shares') ?? {};
    const values = participantIds.map((id) => parseShare(raw[String(id)], splitMode));
    if (splitMode === 'amount') {
      cents = reconcileShares(amountCents, values.map(toCents));
      if (!cents) throw badRequest('Custom amounts must add up to the expense total');
    } else {
      cents = percentSplit(amountCents, values);
      if (!cents) throw badRequest('Percentages must add up to 100%');
    }
  } else {
    throw badRequest('Split mode must be equal, amount or percent');
  }
  return {
    description,
    amountCents,
    payerId,
    category,
    expenseDate,
    shares: participantIds.map((id, i) => ({ userId: id, shareCents: cents![i] })),
  };
}

/** Validates the uploaded receipt, if any, and returns it ready to store. */
async function readReceipt(body: Body): Promise<{ contentType: string; base64: string } | null> {
  const file = body.receipt;
  if (file === undefined || file === '' || typeof file === 'string') return null;
  if (!(file instanceof File)) throw badRequest('Receipt upload is not valid');
  if (!RECEIPT_TYPES.includes(file.type)) throw badRequest('Receipt must be a JPG or PNG image');
  if (file.size > MAX_RECEIPT_BYTES) throw new HttpError(413, 'Receipt image is too large. Please try a smaller photo.');
  return { contentType: file.type, base64: Buffer.from(await file.arrayBuffer()).toString('base64') };
}

/** Statement that inserts all shares for an expense; `expenseIdSql` is a SQL expression for the expense id. */
function insertShares(db: D1Database, expenseIdSql: string, shares: ParsedExpense['shares'], idParam: number[] = []) {
  return db
    .prepare(
      `INSERT INTO expense_participants (expense_id, user_id, share_cents)
       SELECT ${expenseIdSql}, json_extract(value, '$.u'), json_extract(value, '$.c') FROM json_each(?)`,
    )
    .bind(...idParam, JSON.stringify(shares.map((s) => ({ u: s.userId, c: s.shareCents }))));
}

interface ExpenseRow {
  id: number;
  tripId: number;
  description: string;
  amountCents: number;
  category: string;
  expenseDate: string;
  createdAt: string;
  payerId: number;
  payerName: string;
  createdBy: number;
  hasReceipt: number;
}

export async function listExpenses(
  db: D1Database,
  tripId: number,
  filters: { category?: string; payerId?: number; id?: number } = {},
) {
  const where = ['e.trip_id = ?'];
  const params: (string | number)[] = [tripId];
  if (filters.category) {
    where.push('e.category = ?');
    params.push(filters.category);
  }
  if (filters.payerId) {
    where.push('e.payer_id = ?');
    params.push(filters.payerId);
  }
  if (filters.id) {
    where.push('e.id = ?');
    params.push(filters.id);
  }
  const cond = where.join(' AND ');
  const [expenses, shares] = await Promise.all([
    all<ExpenseRow>(
      db,
      `SELECT e.id, e.trip_id AS tripId, e.description, e.amount_cents AS amountCents, e.category,
              e.expense_date AS expenseDate, e.created_at AS createdAt, e.payer_id AS payerId,
              p.name AS payerName, e.created_by AS createdBy,
              EXISTS (SELECT 1 FROM receipts r WHERE r.expense_id = e.id) AS hasReceipt
         FROM expenses e JOIN users p ON p.id = e.payer_id
        WHERE ${cond}
        ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC`,
      ...params,
    ),
    all<{ expenseId: number; userId: number; name: string; shareCents: number }>(
      db,
      `SELECT ep.expense_id AS expenseId, ep.user_id AS userId, u.name, ep.share_cents AS shareCents
         FROM expense_participants ep JOIN expenses e ON e.id = ep.expense_id JOIN users u ON u.id = ep.user_id
        WHERE ${cond}
        ORDER BY ep.user_id`,
      ...params,
    ),
  ]);
  const byExpense = new Map<number, { userId: number; name: string; shareAmount: string }[]>();
  for (const s of shares) {
    const list = byExpense.get(s.expenseId) ?? [];
    list.push({ userId: s.userId, name: s.name, shareAmount: fromCents(s.shareCents) });
    byExpense.set(s.expenseId, list);
  }
  return expenses.map(({ amountCents, hasReceipt, ...e }) => ({
    ...e,
    amount: fromCents(amountCents),
    receiptUrl: hasReceipt ? `/api/expenses/${e.id}/receipt` : null,
    participants: byExpense.get(e.id) ?? [],
  }));
}

tripExpenseRoutes.get('/', async (c) => {
  const trip = await loadTripForMember(c.env.DB, parseId(c.req.param('id')), c.get('user').id);
  const category = c.req.query('category') || undefined;
  const payerId = c.req.query('payerId') ? Number(c.req.query('payerId')) : undefined;
  return c.json({ expenses: await listExpenses(c.env.DB, trip.id, { category, payerId }) });
});

tripExpenseRoutes.post('/', async (c) => {
  const db = c.env.DB;
  const userId = c.get('user').id;
  const trip = await loadTripForMember(db, parseId(c.req.param('id')), userId);
  const memberIds = await tripMemberIds(db, trip.id);
  const body = await readBody(c);
  const e = parseExpenseBody(body, memberIds, userId);
  const receipt = await readReceipt(body);
  // One batch = one transaction, and D1 runs writes one at a time, so MAX(id) is the expense just inserted.
  const newId = '(SELECT MAX(id) FROM expenses)';
  const stmts = [
    db
      .prepare(
        `INSERT INTO expenses (trip_id, payer_id, created_by, description, amount_cents, category, expense_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(trip.id, e.payerId, userId, e.description, e.amountCents, e.category, e.expenseDate),
    insertShares(db, newId, e.shares),
  ];
  if (receipt) {
    stmts.push(
      db
        .prepare(`INSERT INTO receipts (expense_id, content_type, data_base64) VALUES (${newId}, ?, ?)`)
        .bind(receipt.contentType, receipt.base64),
    );
  }
  stmts.push(db.prepare(`SELECT ${newId} AS id`));
  const results = await db.batch(stmts);
  const id = (results[results.length - 1].results[0] as { id: number }).id;
  const [expense] = await listExpenses(db, trip.id, { id });
  return c.json({ expense }, 201);
});

async function loadExpenseForEdit(db: D1Database, expenseId: number, userId: number) {
  const expense = await first<{ id: number; trip_id: number; created_by: number }>(
    db,
    'SELECT id, trip_id, created_by FROM expenses WHERE id = ?',
    expenseId,
  );
  if (!expense) throw notFound('Expense not found');
  const trip = await loadTripForMember(db, expense.trip_id, userId);
  if (expense.created_by !== userId && trip.owner_id !== userId) {
    throw forbidden('Only the person who added this expense or the trip owner can change it');
  }
  return { expense, trip };
}

expenseRoutes.get('/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  const row = await first<{ trip_id: number }>(c.env.DB, 'SELECT trip_id FROM expenses WHERE id = ?', id);
  if (!row) throw notFound('Expense not found');
  await loadTripForMember(c.env.DB, row.trip_id, c.get('user').id);
  const [expense] = await listExpenses(c.env.DB, row.trip_id, { id });
  return c.json({ expense });
});

expenseRoutes.put('/:id', async (c) => {
  const db = c.env.DB;
  const userId = c.get('user').id;
  const { expense, trip } = await loadExpenseForEdit(db, parseId(c.req.param('id')), userId);
  const memberIds = await tripMemberIds(db, trip.id);
  const body = await readBody(c);
  const e = parseExpenseBody(body, memberIds, userId);
  const receipt = await readReceipt(body);
  const removeReceipt = String(body.removeReceipt) === 'true';
  const stmts = [
    db
      .prepare(
        `UPDATE expenses SET payer_id = ?, description = ?, amount_cents = ?, category = ?, expense_date = ?
          WHERE id = ?`,
      )
      .bind(e.payerId, e.description, e.amountCents, e.category, e.expenseDate, expense.id),
    db.prepare('DELETE FROM expense_participants WHERE expense_id = ?').bind(expense.id),
    insertShares(db, '?', e.shares, [expense.id]),
  ];
  if (receipt) {
    stmts.push(
      db
        .prepare('INSERT OR REPLACE INTO receipts (expense_id, content_type, data_base64) VALUES (?, ?, ?)')
        .bind(expense.id, receipt.contentType, receipt.base64),
    );
  } else if (removeReceipt) {
    stmts.push(db.prepare('DELETE FROM receipts WHERE expense_id = ?').bind(expense.id));
  }
  await db.batch(stmts);
  const [updated] = await listExpenses(db, trip.id, { id: expense.id });
  return c.json({ expense: updated });
});

expenseRoutes.delete('/:id', async (c) => {
  const { expense } = await loadExpenseForEdit(c.env.DB, parseId(c.req.param('id')), c.get('user').id);
  await run(c.env.DB, 'DELETE FROM expenses WHERE id = ?', expense.id);
  return c.json({ ok: true });
});

expenseRoutes.get('/:id/receipt', async (c) => {
  const db = c.env.DB;
  const row = await first<{ trip_id: number; content_type: string | null; data_base64: string | null }>(
    db,
    `SELECT e.trip_id, r.content_type, r.data_base64
       FROM expenses e LEFT JOIN receipts r ON r.expense_id = e.id WHERE e.id = ?`,
    parseId(c.req.param('id')),
  );
  if (!row) throw notFound('Expense not found');
  await loadTripForMember(db, row.trip_id, c.get('user').id);
  if (!row.data_base64 || !row.content_type) throw notFound('This expense has no receipt');
  return c.body(new Uint8Array(Buffer.from(row.data_base64, 'base64')), 200, {
    'Content-Type': row.content_type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-cache',
  });
});
