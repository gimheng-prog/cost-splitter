import { Hono, type Context } from 'hono';
import { issueToken, requireAuth, revokeTokens } from '../auth.js';
import { readBody } from '../body.js';
import { first, run } from '../db.js';
import { badRequest, HttpError, isUniqueViolation } from '../errors.js';
import { hashPassword, verifyPassword } from '../passwords.js';
import type { AppEnv, AuthUser } from '../types.js';

export const authRoutes = new Hono<AppEnv>();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Attempts are counted in fixed 15-minute windows. */
const WINDOW_SECONDS = 15 * 60;
/** More than this many login attempts for one email (without a successful login in between) is blocked. */
const MAX_LOGIN_ATTEMPTS_PER_EMAIL = 10;
/** More than this many login or register attempts from one IP is blocked. */
const MAX_ATTEMPTS_PER_IP = 30;
/**
 * Used in place of a real hash when the email is unknown, so an unknown email costs the same
 * PBKDF2 run (same iterations) as a wrong password. Its password is random and not usable.
 */
const DUMMY_HASH = 'pbkdf2$100000$AHY6dJJ/dv1Va2ywZhqpbg==$j+C9KEBb4YTzUObMlngr6ObuAXRqb+jWpj9tKs8Qb9E=';

/** Without cf-connecting-ip (local dev, tests), every request shares one bucket. */
const clientIp = (c: Context<AppEnv>) => c.req.header('cf-connecting-ip') || 'unknown';

/**
 * Counts one attempt under `scope` and returns the count in the current window. Single statement,
 * so parallel requests each get their own count.
 */
async function countAttempt(db: D1Database, scope: string): Promise<{ hits: number; window_start: number }> {
  const now = Math.floor(Date.now() / 1000);
  const row = await first<{ hits: number; window_start: number }>(
    db,
    `INSERT INTO rate_limits (scope, window_start, hits) VALUES (?1, ?2, 1)
     ON CONFLICT (scope) DO UPDATE SET
       window_start = CASE WHEN window_start <= ?2 - ?3 THEN ?2 ELSE window_start END,
       hits         = CASE WHEN window_start <= ?2 - ?3 THEN 1 ELSE hits + 1 END
     RETURNING hits, window_start`,
    scope,
    now,
    WINDOW_SECONDS,
  );
  return row!;
}

function tooManyAttempts(c: Context<AppEnv>, windowStart: number) {
  const retryAfter = Math.max(1, windowStart + WINDOW_SECONDS - Math.floor(Date.now() / 1000));
  return c.json(
    { error: 'Too many attempts. Please wait a few minutes and try again.' },
    429,
    { 'Retry-After': String(retryAfter) },
  );
}

authRoutes.post('/register', async (c) => {
  const ip = await countAttempt(c.env.DB, `ip:register:${clientIp(c)}`);
  if (ip.hits > MAX_ATTEMPTS_PER_IP) return tooManyAttempts(c, ip.window_start);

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
  let row: (AuthUser & { token_version: number }) | null;
  try {
    row = await first<AuthUser & { token_version: number }>(
      c.env.DB,
      'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?) RETURNING id, name, email, token_version',
      name,
      email,
      hash,
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'An account with this email already exists');
    throw err;
  }
  const { token_version, ...user } = row!;
  await issueToken(c, user.id, token_version);
  return c.json({ user }, 201);
});

authRoutes.post('/login', async (c) => {
  const db = c.env.DB;
  const ip = await countAttempt(db, `ip:login:${clientIp(c)}`);
  if (ip.hits > MAX_ATTEMPTS_PER_IP) return tooManyAttempts(c, ip.window_start);

  const body = await readBody(c);
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');

  // Counted before the password check, so parallel guesses can't all slip under the limit.
  // A successful login clears the count below.
  const byEmail = await countAttempt(db, `email:${email}`);
  if (byEmail.hits > MAX_LOGIN_ATTEMPTS_PER_EMAIL) return tooManyAttempts(c, byEmail.window_start);

  const user = await first<AuthUser & { password_hash: string; token_version: number }>(
    db,
    'SELECT id, name, email, password_hash, token_version FROM users WHERE email = ?',
    email,
  );
  // One PBKDF2 run in every case, so an unknown email takes as long to answer as a wrong password.
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Incorrect email or password');

  await run(db, 'DELETE FROM rate_limits WHERE scope = ?', `email:${email}`);
  await issueToken(c, user.id, user.token_version);
  return c.json({ user: { id: user.id, name: user.name, email: user.email } });
});

authRoutes.post('/logout', async (c) => {
  await revokeTokens(c);
  return c.json({ ok: true });
});

authRoutes.get('/me', requireAuth, (c) => c.json({ user: c.get('user') }));
