/**
 * Undoing a recorded payment: DELETE /api/trips/:id/settlements/:settlementId.
 * Allowed for the person who recorded it, the payer, the payee and the trip owner. Other members get 403.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createTestEnv } from './client.js';

type TestEnv = Awaited<ReturnType<typeof createTestEnv>>;

let t: TestEnv;
const users: Record<string, { agent: Client; id: number }> = {};
let tripId: number;
let otherTripId: number;

async function register(name: string) {
  const agent = new Client(t.app, t.env);
  const res = await agent.post('/api/auth/register', {
    name,
    email: `${name.toLowerCase()}@example.com`,
    password: 'password123',
  });
  expect(res.status).toBe(201);
  users[name] = { agent, id: res.body.user.id };
}

const payPath = (id = tripId) => `/api/trips/${id}/settlements`;
const pay = (agent: Client, fromUserId: number, toUserId: number, amount: string) =>
  agent.post(payPath(), { fromUserId, toUserId, amount });

beforeAll(async () => {
  t = await createTestEnv();
  for (const n of ['Alice', 'Bob', 'Charlie', 'Dave']) await register(n);
  const { Alice, Bob, Charlie } = users;

  const trip = await Alice.agent.post('/api/trips', { name: 'Undo trip', currency: 'SGD' });
  tripId = trip.body.trip.id;
  for (const n of ['bob', 'charlie']) {
    expect((await Alice.agent.post(`/api/trips/${tripId}/members`, { email: `${n}@example.com` })).status).toBe(201);
  }
  // Alice paid 90 for all three: Bob and Charlie each owe 30 to Alice.
  expect(
    (await Alice.agent.post(`/api/trips/${tripId}/expenses`, { description: 'Dinner', amount: '90', participants: [Alice.id, Bob.id, Charlie.id] })).status,
  ).toBe(201);
  // Charlie paid 60 for Bob alone: Bob owes Charlie 60.
  expect(
    (await Alice.agent.post(`/api/trips/${tripId}/expenses`, { description: 'Taxi', amount: '60', payerId: Charlie.id, participants: [Bob.id] })).status,
  ).toBe(201);

  const other = await Alice.agent.post('/api/trips', { name: 'Other trip' });
  otherTripId = other.body.trip.id;
});

afterAll(async () => {
  await t.dispose();
});

describe('undoing a recorded payment', () => {
  let s1: number; // Bob pays Alice 30
  let s2: number; // Bob pays Charlie 20

  it('records who made each payment', async () => {
    const { Alice, Bob, Charlie } = users;
    const a = await pay(Bob.agent, Bob.id, Alice.id, '30');
    expect(a.status).toBe(201);
    s1 = a.body.settlement.id;
    const b = await pay(Bob.agent, Bob.id, Charlie.id, '20');
    expect(b.status).toBe(201);
    s2 = b.body.settlement.id;

    const settlement = await Alice.agent.get(`/api/trips/${tripId}/settlement`);
    const byId = Object.fromEntries(settlement.body.history.map((h: { id: number }) => [h.id, h]));
    expect(byId[s1].createdBy).toBe(Bob.id);
    expect(byId[s2].createdBy).toBe(Bob.id);
  });

  it('refuses a member who is not the payer, payee, recorder or owner', async () => {
    const res = await users.Charlie.agent.delete(`/api/trips/${tripId}/settlements/${s1}`);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/only the payer/i);
  });

  it('refuses someone who is not a member of the trip', async () => {
    expect((await users.Dave.agent.delete(`/api/trips/${tripId}/settlements/${s1}`)).status).toBe(403);
  });

  it('refuses anyone who is not logged in', async () => {
    expect((await new Client(t.app, t.env).delete(`/api/trips/${tripId}/settlements/${s1}`)).status).toBe(401);
  });

  it('returns 404 for an unknown payment, or one that belongs to another trip', async () => {
    expect((await users.Alice.agent.delete(`/api/trips/${tripId}/settlements/999999`)).status).toBe(404);
    // Alice is a member of both trips, so this is a plain not-found rather than a 403.
    expect((await users.Alice.agent.delete(`/api/trips/${otherTripId}/settlements/${s1}`)).status).toBe(404);
  });

  it('lets the payer undo their own payment, and balances go back', async () => {
    const { Alice, Bob } = users;
    const res = await Bob.agent.delete(`/api/trips/${tripId}/settlements/${s2}`);
    expect(res.status).toBe(200);
    const settlement = await Alice.agent.get(`/api/trips/${tripId}/settlement`);
    expect(settlement.body.history.map((h: { id: number }) => h.id)).not.toContain(s2);
    // Bob's 20 to Charlie is no longer recorded, so Bob owes Charlie 30 again (Charlie paid 60, owes 30).
    expect(settlement.body.transfers).toEqual(
      expect.arrayContaining([expect.objectContaining({ fromUserId: Bob.id, toUserId: users.Charlie.id, amount: '30.00' })]),
    );
  });

  it('lets the trip owner undo a payment they are not part of', async () => {
    const { Alice, Bob, Charlie } = users;
    const s3 = (await pay(Bob.agent, Bob.id, Charlie.id, '20')).body.settlement.id;
    const res = await Alice.agent.delete(`/api/trips/${tripId}/settlements/${s3}`);
    expect(res.status).toBe(200);
  });

  it('lets the payee undo a payment received', async () => {
    const { Bob, Charlie } = users;
    const s4 = (await pay(Bob.agent, Bob.id, Charlie.id, '5')).body.settlement.id;
    expect((await Charlie.agent.delete(`/api/trips/${tripId}/settlements/${s4}`)).status).toBe(200);
  });

  it('lets the person who recorded a payment undo it', async () => {
    const { Alice, Charlie } = users;
    // The app only lets payers and payees record payments, so set the recorder directly: Charlie is neither party here.
    await t.env.DB.prepare('UPDATE settlements SET created_by = ? WHERE id = ?').bind(Charlie.id, s1).run();
    expect((await Alice.agent.get(`/api/trips/${tripId}/settlement`)).body.history).toHaveLength(1);
    expect((await Charlie.agent.delete(`/api/trips/${tripId}/settlements/${s1}`)).status).toBe(200);
  });

  it('leaves no payments once every one is undone', async () => {
    const settlement = await users.Alice.agent.get(`/api/trips/${tripId}/settlement`);
    expect(settlement.body.history).toEqual([]);
  });
});
