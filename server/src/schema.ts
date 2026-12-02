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
  {
    name: '0002_login_throttle',
    statements: [
      // Fixed-window counters for login and register throttling. One row per scope, e.g. "email:a@b.c".
      `CREATE TABLE IF NOT EXISTS rate_limits (
        scope        TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        hits         INTEGER NOT NULL
      )`,
    ],
  },
];

/**
 * Columns added after the first release. SQLite has no ADD COLUMN IF NOT EXISTS, so these are checked
 * against PRAGMA table_info and added only when missing. Runs on every startup, so it works for new and
 * existing databases alike.
 */
const ADDED_COLUMNS: { column: string; tableInfo: string; alter: string }[] = [
  // Bumped on logout. A JWT is valid only while its `tv` claim matches this value.
  {
    column: 'token_version',
    tableInfo: 'PRAGMA table_info(users)',
    alter: 'ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0',
  },
  // Who recorded a payment. Null for payments recorded before this column existed.
  {
    column: 'created_by',
    tableInfo: 'PRAGMA table_info(settlements)',
    alter: 'ALTER TABLE settlements ADD COLUMN created_by INTEGER REFERENCES users(id)',
  },
];

async function ensureColumns(db: D1Database): Promise<void> {
  // Fixed SQL strings only: nothing here is built from input. The columns are independent, so they run in parallel.
  await Promise.all(
    ADDED_COLUMNS.map(async ({ column, tableInfo, alter }) => {
      const info = await db.prepare(tableInfo).all<{ name: string }>();
      if (info.results.some((c) => c.name === column)) return;
      try {
        await db.prepare(alter).run();
      } catch (err) {
        // Another Worker instance may have added it between the check and the ALTER.
        if (!/duplicate column/i.test(String((err as Error)?.message ?? err))) throw err;
      }
    }),
  );
}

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
  await ensureColumns(db);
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
