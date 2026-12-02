import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { COOKIE_NAME, issueToken, requireAuth } from '../auth.js';
import { pool } from '../db.js';
import { ah, badRequest, HttpError } from '../errors.js';

export const authRouter = Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

authRouter.post(
  '/register',
  ah(async (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const confirm = req.body?.confirmPassword;
    if (!name) throw badRequest('Name is required');
    if (name.length > 100) throw badRequest('Name must be 100 characters or fewer');
    if (!EMAIL_RE.test(email)) throw badRequest('Please enter a valid email address');
    if (password.length < 8) throw badRequest('Password must be at least 8 characters');
    if (confirm !== undefined && confirm !== password) throw badRequest('Passwords do not match');
    const hash = await bcrypt.hash(password, 12);
    try {
      const { rows } = await pool.query(
        'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id, name, email',
        [name, email, hash],
      );
      issueToken(res, rows[0].id);
      res.status(201).json({ user: rows[0] });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new HttpError(409, 'An account with this email already exists');
      }
      throw err;
    }
  }),
);

authRouter.post(
  '/login',
  ah(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const { rows } = await pool.query('SELECT id, name, email, password_hash FROM users WHERE email = $1', [email]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new HttpError(401, 'Incorrect email or password');
    }
    issueToken(res, user.id);
    res.json({ user: { id: user.id, name: user.name, email: user.email } });
  }),
);

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE_NAME);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});
