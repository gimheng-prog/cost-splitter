import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import type pg from 'pg';
import { assertMember, loadTripForMember, parseId, tripMemberIds } from '../access.js';
import { config } from '../config.js';
import { pool, withTransaction } from '../db.js';
import { ah, badRequest, forbidden, notFound } from '../errors.js';
import { equalSplit, fromCents, isValidAmount, percentSplit, reconcileShares, toCents } from '../money.js';

export const CATEGORIES = ['Food', 'Transport', 'Accommodation', 'Activities', 'Shopping', 'Other'] as const;
const MIME_EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png' };

const uploadDir = path.resolve(config.uploadDir);
fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req, file, cb) => cb(null, crypto.randomUUID() + MIME_EXT[file.mimetype]),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (MIME_EXT[file.mimetype]) cb(null, true);
    else cb(badRequest('Receipt must be a JPG or PNG image'));
  },
});

/** Routes nested under /api/trips/:id/expenses */
export const tripExpensesRouter = Router({ mergeParams: true });
/** Routes under /api/expenses */
export const expensesRouter = Router();

function removeFile(filename: string | null | undefined) {
  if (!filename) return;
  fs.promises.unlink(path.join(uploadDir, path.basename(filename))).catch(() => {});
}

function parseJsonField<T>(value: unknown, label: string): T | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    throw badRequest(`${label} is not valid`);
  }
}

interface ParsedExpense {
  description: string;
  amountCents: number;
  payerId: number;
  category: string;
  expenseDate: string;
  shares: { userId: number; shareCents: number }[];
}

function parseExpenseBody(body: Record<string, unknown>, memberIds: number[], userId: number): ParsedExpense {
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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) || Number.isNaN(Date.parse(expenseDate))) {
    throw badRequest('Date must be a valid date');
  }

  let participants = parseJsonField<unknown[]>(body.participants, 'Participants') ?? memberIds;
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
    const values = participantIds.map((id) => {
      const v = raw[String(id)];
      if (v === undefined || v === '' || Number.isNaN(Number(v))) {
        throw badRequest('Enter a share for every selected participant');
      }
      return Number(v);
    });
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

async function writeShares(c: pg.PoolClient, expenseId: number, shares: ParsedExpense['shares']) {
  await c.query('DELETE FROM expense_participants WHERE expense_id = $1', [expenseId]);
  for (const s of shares) {
    await c.query('INSERT INTO expense_participants (expense_id, user_id, share_amount) VALUES ($1, $2, $3)', [
      expenseId,
      s.userId,
      fromCents(s.shareCents),
    ]);
  }
}

export async function listExpenses(tripId: number, filters: { category?: string; payerId?: number; id?: number } = {}) {
  const where = ['e.trip_id = $1'];
  const params: unknown[] = [tripId];
  if (filters.category) {
    params.push(filters.category);
    where.push(`e.category = $${params.length}`);
  }
  if (filters.payerId) {
    params.push(filters.payerId);
    where.push(`e.payer_id = $${params.length}`);
  }
  if (filters.id) {
    params.push(filters.id);
    where.push(`e.id = $${params.length}`);
  }
  const { rows } = await pool.query(
    `SELECT e.id, e.trip_id AS "tripId", e.description, e.amount::text AS amount, e.category,
            to_char(e.expense_date, 'YYYY-MM-DD') AS "expenseDate", e.receipt_url, e.created_at AS "createdAt",
            e.payer_id AS "payerId", p.name AS "payerName", e.created_by AS "createdBy",
            COALESCE(json_agg(json_build_object('userId', ep.user_id, 'name', u.name, 'shareAmount', ep.share_amount::text)
                     ORDER BY ep.user_id) FILTER (WHERE ep.id IS NOT NULL), '[]') AS participants
       FROM expenses e
       JOIN users p ON p.id = e.payer_id
       LEFT JOIN expense_participants ep ON ep.expense_id = e.id
       LEFT JOIN users u ON u.id = ep.user_id
      WHERE ${where.join(' AND ')}
      GROUP BY e.id, p.name
      ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC`,
    params,
  );
  return rows.map(({ receipt_url, ...r }) => ({
    ...r,
    receiptUrl: receipt_url ? `/api/expenses/${r.id}/receipt` : null,
  }));
}

tripExpensesRouter.get(
  '/',
  ah(async (req, res) => {
    const trip = await loadTripForMember(parseId(req.params.id), req.user!.id);
    const category = req.query.category ? String(req.query.category) : undefined;
    const payerId = req.query.payerId ? Number(req.query.payerId) : undefined;
    res.json({ expenses: await listExpenses(trip.id, { category, payerId }) });
  }),
);

tripExpensesRouter.post(
  '/',
  upload.single('receipt'),
  ah(async (req, res) => {
    try {
      const trip = await loadTripForMember(parseId(req.params.id), req.user!.id);
      const memberIds = await tripMemberIds(trip.id);
      const e = parseExpenseBody(req.body ?? {}, memberIds, req.user!.id);
      const id = await withTransaction(async (c) => {
        const { rows } = await c.query(
          `INSERT INTO expenses (trip_id, payer_id, created_by, description, amount, category, expense_date, receipt_url)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [trip.id, e.payerId, req.user!.id, e.description, fromCents(e.amountCents), e.category, e.expenseDate,
            req.file?.filename ?? null],
        );
        await writeShares(c, rows[0].id, e.shares);
        return rows[0].id as number;
      });
      const [expense] = await listExpenses(trip.id, { id });
      res.status(201).json({ expense });
    } catch (err) {
      removeFile(req.file?.filename);
      throw err;
    }
  }),
);

async function loadExpenseForEdit(expenseId: number, userId: number) {
  const { rows } = await pool.query('SELECT id, trip_id, created_by, receipt_url FROM expenses WHERE id = $1', [
    expenseId,
  ]);
  const expense = rows[0];
  if (!expense) throw notFound('Expense not found');
  const trip = await loadTripForMember(expense.trip_id, userId);
  if (expense.created_by !== userId && trip.owner_id !== userId) {
    throw forbidden('Only the person who added this expense or the trip owner can change it');
  }
  return { expense, trip };
}

expensesRouter.get(
  '/:id',
  ah(async (req, res) => {
    const id = parseId(req.params.id);
    const { rows } = await pool.query('SELECT trip_id FROM expenses WHERE id = $1', [id]);
    if (!rows[0]) throw notFound('Expense not found');
    await loadTripForMember(rows[0].trip_id, req.user!.id);
    const [expense] = await listExpenses(rows[0].trip_id, { id });
    res.json({ expense });
  }),
);

expensesRouter.put(
  '/:id',
  upload.single('receipt'),
  ah(async (req, res) => {
    try {
      const { expense, trip } = await loadExpenseForEdit(parseId(req.params.id), req.user!.id);
      const memberIds = await tripMemberIds(trip.id);
      const e = parseExpenseBody(req.body ?? {}, memberIds, req.user!.id);
      const removeReceipt = String(req.body?.removeReceipt) === 'true';
      const receipt = req.file?.filename ?? (removeReceipt ? null : expense.receipt_url);
      await withTransaction(async (c) => {
        await c.query(
          `UPDATE expenses SET payer_id = $1, description = $2, amount = $3, category = $4, expense_date = $5,
                  receipt_url = $6 WHERE id = $7`,
          [e.payerId, e.description, fromCents(e.amountCents), e.category, e.expenseDate, receipt, expense.id],
        );
        await writeShares(c, expense.id, e.shares);
      });
      if (receipt !== expense.receipt_url) removeFile(expense.receipt_url);
      const [updated] = await listExpenses(trip.id, { id: expense.id });
      res.json({ expense: updated });
    } catch (err) {
      removeFile(req.file?.filename);
      throw err;
    }
  }),
);

expensesRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const { expense } = await loadExpenseForEdit(parseId(req.params.id), req.user!.id);
    await pool.query('DELETE FROM expenses WHERE id = $1', [expense.id]);
    removeFile(expense.receipt_url);
    res.json({ ok: true });
  }),
);

expensesRouter.get(
  '/:id/receipt',
  ah(async (req, res) => {
    const { rows } = await pool.query('SELECT trip_id, receipt_url FROM expenses WHERE id = $1', [
      parseId(req.params.id),
    ]);
    if (!rows[0]) throw notFound('Expense not found');
    await loadTripForMember(rows[0].trip_id, req.user!.id);
    if (!rows[0].receipt_url) throw notFound('This expense has no receipt');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(path.join(uploadDir, path.basename(rows[0].receipt_url)), (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'Receipt file is missing' });
    });
  }),
);
