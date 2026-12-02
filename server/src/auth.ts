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

export async function issueToken(c: Context<AppEnv>, userId: number) {
  const now = Math.floor(Date.now() / 1000);
  const token = await sign({ sub: userId, iat: now, exp: now + MAX_AGE }, await jwtSecret(c), 'HS256');
  setCookie(c, COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    path: '/',
    maxAge: MAX_AGE,
  });
}

export function clearToken(c: Context<AppEnv>) {
  deleteCookie(c, COOKIE_NAME, { path: '/' });
}

export async function requireAuth(c: Context<AppEnv>, next: Next) {
  const token = getCookie(c, COOKIE_NAME);
  if (!token) throw new HttpError(401, 'Please log in');
  let sub: number;
  try {
    const payload = await verify(token, await jwtSecret(c), 'HS256');
    sub = Number(payload.sub);
  } catch {
    throw new HttpError(401, 'Your session has expired, please log in again');
  }
  const user = await first<AuthUser>(c.env.DB, 'SELECT id, name, email FROM users WHERE id = ?', sub);
  if (!user) throw new HttpError(401, 'Please log in');
  c.set('user', user);
  await next();
}
