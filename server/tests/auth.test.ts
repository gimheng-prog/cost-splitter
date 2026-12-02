/**
 * Login and register throttling, logout revoking tokens, and the schema upgrade for existing databases.
 * Requests go straight to the app so a test can set cf-connecting-ip (the test Client can't).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/passwords.js';
import { MIGRATIONS } from '../src/schema.js';
import { createTestEnv } from './client.js';

type TestEnv = Awaited<ReturnType<typeof createTestEnv>>;
const envs: TestEnv[] = [];

async function newEnv() {
  const t = await createTestEnv();
  envs.push(t);
  return t;
}

function send(t: TestEnv, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return t.app.request(
    `http://localhost${path}`,
    {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    t.env,
  );
}

const login = (t: TestEnv, email: string, password: string, ip?: string) =>
  send(t, 'POST', '/api/auth/login', { email, password }, ip ? { 'cf-connecting-ip': ip } : {});

/** The token value from a Set-Cookie header, or null if the response cleared the cookie. */
function tokenFrom(res: Response): string | null {
  const value = res.headers.get('set-cookie')?.split(';')[0].split('=').slice(1).join('=') ?? '';
  return value || null;
}

const withToken = (token: string) => ({ cookie: `tripsplit_token=${token}` });

afterAll(async () => {
  await Promise.all(envs.map((t) => t.dispose()));
});

describe('login throttling', () => {
  it('returns 429 after 10 failed logins for one email, even with the right password afterwards', async () => {
    const t = await newEnv();
    expect((await send(t, 'POST', '/api/auth/register', { name: 'Alice', email: 'alice@example.com', password: 'password123' })).status).toBe(201);
    await send(t, 'POST', '/api/auth/register', { name: 'Bob', email: 'bob@example.com', password: 'password123' });

    for (let i = 0; i < 10; i++) {
      expect((await login(t, 'alice@example.com', 'wrong-password')).status).toBe(401);
    }
    const blocked = await login(t, 'alice@example.com', 'wrong-password');
    expect(blocked.status).toBe(429);
    const body = (await blocked.json()) as { error: string };
    expect(body.error).toMatch(/too many attempts/i);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

    // Locked out: the correct password is refused too until the window passes.
    expect((await login(t, 'alice@example.com', 'password123')).status).toBe(429);

    // The lock is per email, so another account can still log in.
    expect((await login(t, 'bob@example.com', 'password123')).status).toBe(200);
  });

  it('clears the email counter on a successful login', async () => {
    const t = await newEnv();
    await send(t, 'POST', '/api/auth/register', { name: 'Carol', email: 'carol@example.com', password: 'password123' });
    for (let i = 0; i < 5; i++) expect((await login(t, 'carol@example.com', 'nope-nope')).status).toBe(401);
    expect((await login(t, 'carol@example.com', 'password123')).status).toBe(200);
    // Ten fresh failures are allowed again after the success; the eleventh is blocked.
    for (let i = 0; i < 10; i++) expect((await login(t, 'carol@example.com', 'nope-nope')).status).toBe(401);
    expect((await login(t, 'carol@example.com', 'nope-nope')).status).toBe(429);
  });

  it('blocks an IP after 30 login attempts, whatever the emails, and leaves other IPs alone', async () => {
    const t = await newEnv();
    for (let i = 0; i < 30; i++) {
      expect((await login(t, `guess${i}@example.com`, 'password123', '203.0.113.7')).status).toBe(401);
    }
    const blocked = await login(t, 'guess30@example.com', 'password123', '203.0.113.7');
    expect(blocked.status).toBe(429);
    expect((await login(t, 'guess30@example.com', 'password123', '198.51.100.9')).status).toBe(401);
  });

  it('blocks an IP after 30 register attempts', async () => {
    const t = await newEnv();
    const ip = { 'cf-connecting-ip': '192.0.2.44' };
    for (let i = 0; i < 30; i++) {
      expect((await send(t, 'POST', '/api/auth/register', { name: 'X', email: 'not-an-email', password: 'password123' }, ip)).status).toBe(400);
    }
    expect((await send(t, 'POST', '/api/auth/register', { name: 'X', email: 'not-an-email', password: 'password123' }, ip)).status).toBe(429);
  });

  it('answers an unknown email exactly like a wrong password', async () => {
    const t = await newEnv();
    await send(t, 'POST', '/api/auth/register', { name: 'Dan', email: 'dan@example.com', password: 'password123' });
    const unknown = await login(t, 'nobody@example.com', 'password123');
    const wrong = await login(t, 'dan@example.com', 'wrong-password');
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await unknown.json()).toEqual(await wrong.json());
  });
});

describe('logout revokes tokens', () => {
  it('makes the token from before logout stop working, on every device', async () => {
    const t = await newEnv();
    const reg = await send(t, 'POST', '/api/auth/register', { name: 'Erin', email: 'erin@example.com', password: 'password123' });
    const first = tokenFrom(reg)!;
    expect((await send(t, 'GET', '/api/auth/me', undefined, withToken(first))).status).toBe(200);

    // A second device logs in with the same account.
    const second = tokenFrom((await login(t, 'erin@example.com', 'password123'))!);
    expect(second).toBeTruthy();

    const out = await send(t, 'POST', '/api/auth/logout', undefined, withToken(first));
    expect(out.status).toBe(200);

    expect((await send(t, 'GET', '/api/auth/me', undefined, withToken(first))).status).toBe(401);
    expect((await send(t, 'GET', `/api/trips`, undefined, withToken(second!))).status).toBe(401);
    expect((await send(t, 'GET', '/api/auth/me', undefined, withToken(second!))).status).toBe(401);

    // A fresh login works again.
    const fresh = tokenFrom((await login(t, 'erin@example.com', 'password123'))!);
    expect((await send(t, 'GET', '/api/auth/me', undefined, withToken(fresh!))).status).toBe(200);
  });

  it('accepts a logout with no cookie and still clears it', async () => {
    const t = await newEnv();
    const res = await send(t, 'POST', '/api/auth/logout');
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/tripsplit_token=;/);
  });
});

describe('upgrading an existing database', () => {
  it('adds token_version and the throttle table to a database created by the first release', async () => {
    const t = await newEnv();
    const db = t.env.DB;
    // Recreate the first release's schema, with no token_version and no rate_limits table.
    await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    for (const s of MIGRATIONS[0].statements) await db.prepare(s).run();
    await db.prepare("INSERT INTO schema_migrations (name) VALUES ('0001_init')").run();
    const hash = await hashPassword('password123');
    await db
      .prepare("INSERT INTO users (name, email, password_hash) VALUES ('Old', 'old@example.com', ?)")
      .bind(hash)
      .run();

    const res = await createApp().request(
      'http://localhost/api/auth/login',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'old@example.com', password: 'password123' }) },
      t.env,
    );
    expect(res.status).toBe(200);
    const token = tokenFrom(res)!;
    const cols = (await db.prepare('PRAGMA table_info(users)').all<{ name: string }>()).results.map((c) => c.name);
    expect(cols).toContain('token_version');
    const settlementCols = (await db.prepare('PRAGMA table_info(settlements)').all<{ name: string }>()).results.map((c) => c.name);
    expect(settlementCols).toContain('created_by');
    expect((await send(t, 'GET', '/api/auth/me', undefined, withToken(token))).status).toBe(200);
  });
});
