/**
 * Database migrations, applied automatically on the first API request after a deploy.
 * Each migration runs as one D1 batch (a single transaction). Append new ones; never edit old ones.
 * Money is stored as integer cents. Dates are ISO strings.
 */
const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

export const MIGRATIONS: { name: string; statements: string[] }[] = [
  {
    name: '0001_init',
    statements: [
      `CREATE TABLE IF NOT EXISTS users (
        id            INTEGER PRIMARY KEY,
        name          TEXT NOT NULL,
        email         TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at    TEXT NOT NULL DEFAULT ${NOW}
      )`,
      `CREATE TABLE IF NOT EXISTS trips (
        id          INTEGER PRIMARY KEY,
        name        TEXT NOT NULL,
        description TEXT,
        start_date  TEXT,
        end_date    TEXT,
        currency    TEXT NOT NULL DEFAULT 'SGD',
        owner_id    INTEGER NOT NULL REFERENCES users(id),
        created_at  TEXT NOT NULL DEFAULT ${NOW}
      )`,
      `CREATE TABLE IF NOT EXISTS trip_members (
        id        INTEGER PRIMARY KEY,
        trip_id   INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        user_id   INTEGER NOT NULL REFERENCES users(id),
        joined_at TEXT NOT NULL DEFAULT ${NOW},
        UNIQUE (trip_id, user_id)
      )`,
      `CREATE TABLE IF NOT EXISTS expenses (
        id           INTEGER PRIMARY KEY,
        trip_id      INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        payer_id     INTEGER NOT NULL REFERENCES users(id),
        created_by   INTEGER NOT NULL REFERENCES users(id),
        description  TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        category     TEXT NOT NULL,
        expense_date TEXT NOT NULL,
        created_at   TEXT NOT NULL DEFAULT ${NOW}
      )`,
      'CREATE INDEX IF NOT EXISTS expenses_trip_idx ON expenses(trip_id)',
      `CREATE TABLE IF NOT EXISTS expense_participants (
        id          INTEGER PRIMARY KEY,
        expense_id  INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
        user_id     INTEGER NOT NULL REFERENCES users(id),
        share_cents INTEGER NOT NULL,
        UNIQUE (expense_id, user_id)
      )`,
      `CREATE TABLE IF NOT EXISTS receipts (
        expense_id   INTEGER PRIMARY KEY REFERENCES expenses(id) ON DELETE CASCADE,
        content_type TEXT NOT NULL,
        data_base64  TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS settlements (
        id           INTEGER PRIMARY KEY,
        trip_id      INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        from_user_id INTEGER NOT NULL REFERENCES users(id),
        to_user_id   INTEGER NOT NULL REFERENCES users(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        settled_at   TEXT NOT NULL DEFAULT ${NOW}
      )`,
      'CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
    ],
  },
];

const ready = new WeakMap<D1Database, Promise<void>>();

async function applyMigrations(db: D1Database): Promise<void> {
  await db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)',
  );
  const done = new Set(
    (await db.prepare('SELECT name FROM schema_migrations').all<{ name: string }>()).results.map((r) => r.name),
  );
  for (const m of MIGRATIONS) {
    if (done.has(m.name)) continue;
    await db.batch([
      ...m.statements.map((s) => db.prepare(s)),
      db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)').bind(m.name),
    ]);
  }
}

/** Runs migrations once per database per Worker instance. */
export function ensureMigrated(db: D1Database): Promise<void> {
  let p = ready.get(db);
  if (!p) {
    p = applyMigrations(db).catch((err) => {
      ready.delete(db);
      throw err;
    });
    ready.set(db, p);
  }
  return p;
}
