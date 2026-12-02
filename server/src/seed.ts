/**
 * Seeds the acceptance-test scenario from the spec (section 8):
 * Alice, Bob and Charlie on "Bangkok 2026" with three expenses.
 * All seeded users have the password "password123".
 */
import bcrypt from 'bcryptjs';
import { pool, withTransaction } from './db.js';
import { migrate } from './migrate.js';

await migrate();
const hash = await bcrypt.hash('password123', 12);

await withTransaction(async (c) => {
  const ids: Record<string, number> = {};
  for (const name of ['Alice', 'Bob', 'Charlie']) {
    const email = `${name.toLowerCase()}@example.com`;
    const { rows } = await c.query(
      `INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
      [name, email, hash],
    );
    ids[name] = rows[0].id;
  }
  const existing = await c.query('SELECT id FROM trips WHERE name = $1 AND owner_id = $2', ['Bangkok 2026', ids.Alice]);
  if (existing.rowCount) {
    console.log('Seed trip already exists, skipping.');
    return;
  }
  const trip = (
    await c.query(
      `INSERT INTO trips (name, description, start_date, end_date, currency, owner_id)
       VALUES ('Bangkok 2026', 'Acceptance test trip', '2026-03-01', '2026-03-05', 'SGD', $1) RETURNING id`,
      [ids.Alice],
    )
  ).rows[0].id;
  for (const n of ['Alice', 'Bob', 'Charlie']) {
    await c.query('INSERT INTO trip_members (trip_id, user_id) VALUES ($1, $2)', [trip, ids[n]]);
  }
  const add = async (payer: string, desc: string, amount: string, category: string, shares: [string, string][]) => {
    const e = (
      await c.query(
        `INSERT INTO expenses (trip_id, payer_id, created_by, description, amount, category, expense_date)
         VALUES ($1, $2, $2, $3, $4, $5, '2026-03-01') RETURNING id`,
        [trip, ids[payer], desc, amount, category],
      )
    ).rows[0].id;
    for (const [who, share] of shares) {
      await c.query('INSERT INTO expense_participants (expense_id, user_id, share_amount) VALUES ($1, $2, $3)', [
        e,
        ids[who],
        share,
      ]);
    }
  };
  await add('Alice', 'Hotel night 1', '90.00', 'Accommodation', [['Alice', '30.00'], ['Bob', '30.00'], ['Charlie', '30.00']]);
  await add('Bob', 'Taxi', '60.00', 'Transport', [['Bob', '30.00'], ['Charlie', '30.00']]);
  await add('Charlie', 'Lunch', '30.00', 'Food', [['Alice', '10.00'], ['Bob', '10.00'], ['Charlie', '10.00']]);
  console.log('Seeded Bangkok 2026. Log in as alice@example.com / password123');
});
await pool.end();
