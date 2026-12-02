import { Hono } from 'hono';
import { clearToken, issueToken, requireAuth } from '../auth.js';
import { readBody } from '../body.js';
import { first } from '../db.js';
import { badRequest, HttpError, isUniqueViolation } from '../errors.js';
import { hashPassword, verifyPassword } from '../passwords.js';
import type { AppEnv, AuthUser } from '../types.js';

export const authRoutes = new Hono<AppEnv>();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

authRoutes.post('/register', async (c) => {
  const body = await readBody(c);
  const name = String(body.name ?? '').trim();
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');
  const confirm = body.confirmPassword;
  if (!name) throw badRequest('Name is required');
  if (name.length > 100) throw badRequest('Name must be 100 characters or fewer');
  if (!EMAIL_RE.test(email) || email.length > 255) throw badRequest('Please enter a valid email address');
  if (password.length < 8) throw badRequest('Password must be at least 8 characters');
  if (confirm !== undefined && confirm !== password) throw badRequest('Passwords do not match');
  const hash = await hashPassword(password);
  let user: AuthUser | null;
  try {
    user = await first<AuthUser>(
      c.env.DB,
      'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?) RETURNING id, name, email',
      name,
      email,
      hash,
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'An account with this email already exists');
    throw err;
  }
  await issueToken(c, user!.id);
  return c.json({ user }, 201);
});

authRoutes.post('/login', async (c) => {
  const body = await readBody(c);
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');
  const user = await first<AuthUser & { password_hash: string }>(
    c.env.DB,
    'SELECT id, name, email, password_hash FROM users WHERE email = ?',
    email,
  );
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    throw new HttpError(401, 'Incorrect email or password');
  }
  await issueToken(c, user.id);
  return c.json({ user: { id: user.id, name: user.name, email: user.email } });
});

authRoutes.post('/logout', (c) => {
  clearToken(c);
  return c.json({ ok: true });
});

authRoutes.get('/me', requireAuth, (c) => c.json({ user: c.get('user') }));
