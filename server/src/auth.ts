import { Buffer } from 'node:buffer';
import type { Context, Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { sign, verify } from 'hono/jwt';
import { first, run } from './db.js';
import { HttpError } from './errors.js';
import type { AppEnv, AuthUser } from './types.js';

export const COOKIE_NAME = 'tripsplit_token';
const MAX_AGE = 7 * 24 * 3600;
const secrets = new WeakMap<D1Database, Promise<string>>();

async function loadOrCreateSecret(db: D1Database): Promise<string> {
  const fresh = Buffer.from(crypto.getRandomValues(new Uint8Array(48))).toString('base64');
  await run(db, "INSERT OR IGNORE INTO app_settings (key, value) VALUES ('jwt_secret', ?)", fresh);
  const row = await first<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = 'jwt_secret'");
  return row!.value;
}

/** JWT_SECRET from the environment if set, otherwise a random one generated once and kept in D1. */
function jwtSecret(c: Context<AppEnv>): Promise<string> {
  if (c.env.JWT_SECRET) return Promise.resolve(c.env.JWT_SECRET);
  let p = secrets.get(c.env.DB);
  if (!p) {
    // If the lookup fails, forget it so the next request retries instead of reusing the failure.
    p = loadOrCreateSecret(c.env.DB).catch((err) => {
      secrets.delete(c.env.DB);
      throw err;
    });
    secrets.set(c.env.DB, p);
  }
  return p;
}

/**
 * Sets the session cookie. The token carries the user's token_version (`tv`). Logout bumps the stored
 * version, which makes every token issued before that point invalid.
 */
export async function issueToken(c: Context<AppEnv>, userId: number, tokenVersion = 0) {
  const now = Math.floor(Date.now() / 1000);
  const token = await sign({ sub: userId, tv: tokenVersion, iat: now, exp: now + MAX_AGE }, await jwtSecret(c), 'HS256');
  setCookie(c, COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    path: '/',
    maxAge: MAX_AGE,
  });
}

/**
 * Logout. Bumps the user's token_version so the current token, and any copy of it, stops working
 * on every device, then clears the cookie. A missing, invalid or already-revoked token only clears the cookie.
 */
export async function revokeTokens(c: Context<AppEnv>) {
  const token = getCookie(c, COOKIE_NAME);
  if (token) {
    try {
      const payload = await verify(token, await jwtSecret(c), 'HS256');
      await run(
        c.env.DB,
        'UPDATE users SET token_version = token_version + 1 WHERE id = ? AND token_version = ?',
        Number(payload.sub),
        Number(payload.tv ?? 0),
      );
    } catch {
      // Not a live token, so there is nothing to revoke.
    }
  }
  deleteCookie(c, COOKIE_NAME, { path: '/' });
}

export async function requireAuth(c: Context<AppEnv>, next: Next) {
  const token = getCookie(c, COOKIE_NAME);
  if (!token) throw new HttpError(401, 'Please log in');
  let sub: number;
  let tv: number;
  try {
    const payload = await verify(token, await jwtSecret(c), 'HS256');
    sub = Number(payload.sub);
    // Tokens issued before token_version existed have no `tv` claim and count as version 0.
    tv = Number(payload.tv ?? 0);
  } catch {
    throw new HttpError(401, 'Your session has expired, please log in again');
  }
  const row = await first<AuthUser & { token_version: number }>(
    c.env.DB,
    'SELECT id, name, email, token_version FROM users WHERE id = ?',
    sub,
  );
  if (!row) throw new HttpError(401, 'Please log in');
  if (row.token_version !== tv) throw new HttpError(401, 'Your session has expired, please log in again');
  const user: AuthUser = { id: row.id, name: row.name, email: row.email };
  c.set('user', user);
  await next();
}
