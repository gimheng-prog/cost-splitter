/**
 * Acceptance test from the spec (section 8), driven entirely through the REST API
 * against a real Postgres database (TEST_DATABASE_URL, default tripsplit_test).
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { migrate } from '../src/migrate.js';

const app = createApp();
// Smallest valid PNG (1x1 pixel).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

type Agent = ReturnType<typeof request.agent>;
const users: Record<string, { agent: Agent; id: number }> = {};
let tripId: number;

async function register(name: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/register').send({
    name,
    email: `${name.toLowerCase()}@example.com`,
    password: 'password123',
    confirmPassword: 'password123',
  });
  expect(res.status).toBe(201);
  users[name] = { agent, id: res.body.user.id };
}

beforeAll(async () => {
  await migrate();
  await pool.query(
    'TRUNCATE settlements, expense_participants, expenses, trip_members, trips, users RESTART IDENTITY CASCADE',
  );
});

afterAll(async () => {
  await pool.end();
});

describe('Bangkok 2026 acceptance scenario', () => {
  it('1. registers Alice, Bob, Charlie and Alice creates the trip with all three', async () => {
    for (const n of ['Alice', 'Bob', 'Charlie']) await register(n);

    const me = await users.Alice.agent.get('/api/auth/me');
    expect(me.body.user.name).toBe('Alice');

    const trip = await users.Alice.agent
      .post('/api/trips')
      .send({ name: 'Bangkok 2026', currency: 'SGD', startDate: '2026-03-01', endDate: '2026-03-05' });
    expect(trip.status).toBe(201);
    tripId = trip.body.trip.id;
    expect(trip.body.trip.ownerId).toBe(users.Alice.id);

    for (const n of ['bob', 'charlie']) {
      const r = await users.Alice.agent.post(`/api/trips/${tripId}/members`).send({ email: `${n}@example.com` });
      expect(r.status).toBe(201);
    }
    const detail = await users.Bob.agent.get(`/api/trips/${tripId}`);
    expect(detail.body.trip.members.map((m: { name: string }) => m.name)).toEqual(['Alice', 'Bob', 'Charlie']);
  });

  it('2-4. records the three expenses', async () => {
    const { Alice, Bob, Charlie } = users;
    const hotel = await Alice.agent
      .post(`/api/trips/${tripId}/expenses`)
      .field('description', 'Hotel night 1')
      .field('amount', '90')
      .field('category', 'Accommodation')
      .field('participants', JSON.stringify([Alice.id, Bob.id, Charlie.id]))
      .attach('receipt', PNG, { filename: 'hotel.png', contentType: 'image/png' });
    expect(hotel.status).toBe(201);
    expect(hotel.body.expense.receiptUrl).toMatch(/\/receipt$/);

    const taxi = await Bob.agent.post(`/api/trips/${tripId}/expenses`).send({
      description: 'Taxi',
      amount: '60',
      category: 'Transport',
      participants: [Bob.id, Charlie.id],
    });
    expect(taxi.status).toBe(201);

    const lunch = await Charlie.agent.post(`/api/trips/${tripId}/expenses`).send({
      description: 'Lunch',
      amount: '30',
      category: 'Food',
      participants: [Alice.id, Bob.id, Charlie.id],
    });
    expect(lunch.status).toBe(201);

    const list = await Bob.agent.get(`/api/trips/${tripId}/expenses`);
    expect(list.body.expenses).toHaveLength(3);
    const receipt = await Bob.agent.get(hotel.body.expense.receiptUrl);
    expect(receipt.status).toBe(200);
    expect(receipt.headers['content-type']).toBe('image/png');
  });

  it('5. computes balances (paid minus share)', async () => {
    // Hotel: 30 each. Taxi: 30 for Bob and Charlie. Lunch: 10 each.
    // Alice paid 90, share 40 = +50. Bob paid 60, share 70 = -10. Charlie paid 30, share 70 = -40.
    const res = await users.Alice.agent.get(`/api/trips/${tripId}/balances`);
    const byName = Object.fromEntries(res.body.balances.map((b: { name: string }) => [b.name, b]));
    expect(byName.Alice).toMatchObject({ paid: '90.00', share: '40.00', net: '50.00' });
    expect(byName.Bob).toMatchObject({ paid: '60.00', share: '70.00', net: '-10.00' });
    expect(byName.Charlie).toMatchObject({ paid: '30.00', share: '70.00', net: '-40.00' });
  });

  it('6. settles with the minimum number of transfers', async () => {
    const res = await users.Charlie.agent.get(`/api/trips/${tripId}/settlement`);
    const lines = res.body.transfers.map(
      (t: { fromName: string; toName: string; amount: string }) => `${t.fromName} pays ${t.toName} $${t.amount}`,
    );
    expect(lines).toEqual(['Charlie pays Alice $40.00', 'Bob pays Alice $10.00']);
    const alice = res.body.perMember.find((m: { name: string }) => m.name === 'Alice');
    expect(alice.receives).toHaveLength(2);
  });

  it('marks a transfer as paid and recomputes', async () => {
    const { Alice, Bob, Charlie } = users;
    const r = await Charlie.agent
      .post(`/api/trips/${tripId}/settlements`)
      .send({ fromUserId: Charlie.id, toUserId: Alice.id, amount: '40.00' });
    expect(r.status).toBe(201);
    const res = await Bob.agent.get(`/api/trips/${tripId}/settlement`);
    expect(res.body.transfers).toEqual([
      { fromUserId: Bob.id, fromName: 'Bob', toUserId: Alice.id, toName: 'Alice', amount: '10.00' },
    ]);
    expect(res.body.history).toHaveLength(1);
  });
});

describe('rules and permissions', () => {
  it('rejects duplicate registration and wrong passwords', async () => {
    const dup = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Alice2', email: 'alice@example.com', password: 'password123' });
    expect(dup.status).toBe(409);
    const bad = await request(app).post('/api/auth/login').send({ email: 'alice@example.com', password: 'nope12345' });
    expect(bad.status).toBe(401);
    expect(bad.body.error).toBe('Incorrect email or password');
  });

  it('requires auth and trip membership', async () => {
    expect((await request(app).get('/api/trips')).status).toBe(401);
    const outsider = request.agent(app);
    await outsider.post('/api/auth/register').send({ name: 'Dave', email: 'dave@example.com', password: 'password123' });
    expect((await outsider.get(`/api/trips/${tripId}`)).status).toBe(403);
    expect((await outsider.get('/api/trips/99999')).status).toBe(404);
  });

  it('only the owner can add members, and no duplicates', async () => {
    const r = await users.Bob.agent.post(`/api/trips/${tripId}/members`).send({ email: 'dave@example.com' });
    expect(r.status).toBe(403);
    const dup = await users.Alice.agent.post(`/api/trips/${tripId}/members`).send({ email: 'bob@example.com' });
    expect(dup.status).toBe(409);
  });

  it('blocks removing a member who has expenses', async () => {
    const r = await users.Alice.agent.delete(`/api/trips/${tripId}/members/${users.Bob.id}`);
    expect(r.status).toBe(409);
  });

  it('validates amounts, participants and custom splits', async () => {
    const { Alice, Bob, Charlie } = users;
    const post = (body: object) =>
      Alice.agent.post(`/api/trips/${tripId}/expenses`).send({ description: 'x', ...body });
    expect((await post({ amount: '0' })).status).toBe(400);
    expect((await post({ amount: '1.234' })).status).toBe(400);
    expect((await post({ amount: '10', participants: [] })).status).toBe(400);
    const badSplit = await post({
      amount: '10',
      splitMode: 'amount',
      participants: [Alice.id, Bob.id],
      shares: { [Alice.id]: 3, [Bob.id]: 3 },
    });
    expect(badSplit.status).toBe(400);
    const ok = await post({
      amount: '10',
      splitMode: 'percent',
      participants: [Alice.id, Bob.id, Charlie.id],
      shares: { [Alice.id]: 50, [Bob.id]: 25, [Charlie.id]: 25 },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.expense.participants.map((p: { shareAmount: string }) => p.shareAmount)).toEqual([
      '5.00',
      '2.50',
      '2.50',
    ]);
  });

  it('only the creator or owner can edit or delete an expense', async () => {
    const list = await users.Bob.agent.get(`/api/trips/${tripId}/expenses?category=Transport`);
    const taxi = list.body.expenses[0];
    expect(taxi.description).toBe('Taxi');
    expect((await users.Charlie.agent.delete(`/api/expenses/${taxi.id}`)).status).toBe(403);
    const edit = await users.Alice.agent.put(`/api/expenses/${taxi.id}`).send({
      description: 'Taxi to airport',
      amount: '60',
      category: 'Transport',
      payerId: users.Bob.id,
      participants: [users.Bob.id, users.Charlie.id],
    });
    expect(edit.status).toBe(200);
    expect(edit.body.expense.description).toBe('Taxi to airport');
  });
});
