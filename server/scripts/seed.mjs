/**
 * Seeds the acceptance-test scenario from the spec (section 8) into the LOCAL D1 database
 * used by `npm run dev`: Alice, Bob and Charlie on "Bangkok 2026" with three expenses.
 * All seeded users have the password "password123". Start `npm run dev` and open the app once
 * first so the tables exist.
 */
import { execFileSync } from 'node:child_process';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function hash(password) {
  const salt = randomBytes(16);
  const h = pbkdf2Sync(password, salt, 100_000, 32, 'sha256');
  return `pbkdf2$100000$${salt.toString('base64')}$${h.toString('base64')}`;
}

const trip = "(SELECT MAX(id) FROM trips WHERE name = 'Bangkok 2026')";
const user = (n) => `(SELECT id FROM users WHERE email = '${n}@example.com')`;

const sql = [
  ...['Alice', 'Bob', 'Charlie'].map(
    (n) =>
      `INSERT INTO users (name, email, password_hash) VALUES ('${n}', '${n.toLowerCase()}@example.com', '${hash('password123')}')
       ON CONFLICT (email) DO NOTHING;`,
  ),
  `INSERT INTO trips (name, description, start_date, end_date, currency, owner_id)
     SELECT 'Bangkok 2026', 'Acceptance test trip', '2026-03-01', '2026-03-05', 'SGD', ${user('alice')}
      WHERE NOT EXISTS (SELECT 1 FROM trips WHERE name = 'Bangkok 2026');`,
  ...['alice', 'bob', 'charlie'].map(
    (n) => `INSERT OR IGNORE INTO trip_members (trip_id, user_id) VALUES (${trip}, ${user(n)});`,
  ),
];

const expenses = [
  ['alice', 'Hotel night 1', 9000, 'Accommodation', { alice: 3000, bob: 3000, charlie: 3000 }],
  ['bob', 'Taxi', 6000, 'Transport', { bob: 3000, charlie: 3000 }],
  ['charlie', 'Lunch', 3000, 'Food', { alice: 1000, bob: 1000, charlie: 1000 }],
];
for (const [payer, desc, cents, category, shares] of expenses) {
  const expense = `(SELECT id FROM expenses WHERE trip_id = ${trip} AND description = '${desc}')`;
  sql.push(
    `INSERT INTO expenses (trip_id, payer_id, created_by, description, amount_cents, category, expense_date)
       SELECT ${trip}, ${user(payer)}, ${user(payer)}, '${desc}', ${cents}, '${category}', '2026-03-01'
        WHERE NOT EXISTS ${expense.replace('SELECT id', 'SELECT 1')};`,
  );
  for (const [who, share] of Object.entries(shares)) {
    sql.push(
      `INSERT OR IGNORE INTO expense_participants (expense_id, user_id, share_cents) VALUES (${expense}, ${user(who)}, ${share});`,
    );
  }
}

const file = path.join(mkdtempSync(path.join(tmpdir(), 'tripsplit-seed-')), 'seed.sql');
writeFileSync(file, sql.join('\n'));
execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--file', file, '--yes'], {
  cwd: root,
  stdio: 'inherit',
});
console.log('Seeded Bangkok 2026. Log in as alice@example.com / password123');
