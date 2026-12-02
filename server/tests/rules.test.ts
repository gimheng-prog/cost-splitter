/**
 * Validation and permission rules, driven through the REST API against a real local D1 (Miniflare).
 */
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, onApiError } from '../src/app.js';
import { HttpError } from '../src/errors.js';
import type { AppEnv } from '../src/types.js';
import { Client, createTestEnv } from './client.js';

type TestEnv = Awaited<ReturnType<typeof createTestEnv>>;

let t: TestEnv;
const users: Record<string, { agent: Client; id: number }> = {};
let tripId: number;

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

beforeAll(async () => {
  t = await createTestEnv();
  for (const n of ['Alice', 'Bob', 'Charlie']) await register(n);
  const trip = await users.Alice.agent.post('/api/trips', { name: 'Rules trip', currency: 'SGD' });
  tripId = trip.body.trip.id;
  for (const n of ['bob', 'charlie']) {
    await users.Alice.agent.post(`/api/trips/${tripId}/members`, { email: `${n}@example.com` });
  }
});

afterAll(async () => {
  await t.dispose();
});

describe('settlement payments', () => {
  // Alice pays 90 split three ways: Alice is owed 60, Bob and Charlie each owe 30.
  beforeAll(async () => {
    const { Alice, Bob, Charlie } = users;
    const res = await Alice.agent.post(`/api/trips/${tripId}/expenses`, {
      description: 'Dinner',
      amount: '90',
      participants: [Alice.id, Bob.id, Charlie.id],
    });
    expect(res.status).toBe(201);
  });

  const pay = (agent: Client, fromUserId: number, toUserId: number, amount: string) =>
    agent.post(`/api/trips/${tripId}/settlements`, { fromUserId, toUserId, amount });

  it('rejects a payment from someone who does not owe anything', async () => {
    const { Alice, Bob } = users;
    expect((await pay(Alice.agent, Alice.id, Bob.id, '10')).status).toBe(400);
  });

  it('rejects a payment to someone who is not owed anything', async () => {
    const { Bob, Charlie } = users;
    expect((await pay(Bob.agent, Bob.id, Charlie.id, '10')).status).toBe(400);
  });

  it('only lets the payer or the payee record a payment', async () => {
    const { Alice, Bob, Charlie } = users;
    // Charlie is neither the payer nor the payee of Bob -> Alice.
    expect((await pay(Charlie.agent, Bob.id, Alice.id, '10')).status).toBe(403);
    // Alice is a third member here, so she can't record Bob -> Charlie either.
    expect((await pay(Alice.agent, Bob.id, Charlie.id, '10')).status).toBe(403);
  });

  it('rejects amounts above what the payer owes or the payee is owed', async () => {
    const { Bob, Alice } = users;
    expect((await pay(Bob.agent, Bob.id, Alice.id, '30.01')).body.error).toMatch(/outstanding balance of 30.00/);
  });

  it('accepts a payment up to the outstanding balance and then nothing more', async () => {
    const { Bob, Alice } = users;
    expect((await pay(Bob.agent, Bob.id, Alice.id, '30.00')).status).toBe(201);
    expect((await pay(Bob.agent, Bob.id, Alice.id, '0.01')).status).toBe(400);
  });

  it('lets the payee record a payment they received', async () => {
    const { Alice, Charlie } = users;
    expect((await pay(Alice.agent, Charlie.id, Alice.id, '30.00')).status).toBe(201);
    const settlement = await Alice.agent.get(`/api/trips/${tripId}/settlement`);
    expect(settlement.body.transfers).toEqual([]);
    expect(settlement.body.history).toHaveLength(2);
  });
});

describe('dates', () => {
  it('rejects impossible calendar dates for trips and expenses', async () => {
    const { Alice } = users;
    const badTrip = await Alice.agent.post('/api/trips', { name: 'Leap', startDate: '2026-02-30' });
    expect(badTrip.status).toBe(400);
    expect(badTrip.body.error).toMatch(/Start date/);
    expect((await Alice.agent.post('/api/trips', { name: 'Leap', endDate: '2026-02-29' })).status).toBe(400);
    expect((await Alice.agent.post('/api/trips', { name: 'Leap', startDate: '2028-02-29' })).status).toBe(201);

    const badExpense = await Alice.agent.post(`/api/trips/${tripId}/expenses`, {
      description: 'x',
      amount: '1',
      expenseDate: '2026-04-31',
    });
    expect(badExpense.status).toBe(400);
    expect(badExpense.body.error).toMatch(/Date must be a valid date/);
  });
});

describe('custom share values', () => {
  const post = (body: object) =>
    users.Alice.agent.post(`/api/trips/${tripId}/expenses`, { description: 'Shares', amount: '10', ...body });

  it('rejects null, boolean and array share values with 400', async () => {
    const { Alice, Bob } = users;
    const participants = [Alice.id, Bob.id];
    for (const bad of [null, true, false, [5], { x: 1 }]) {
      const res = await post({
        splitMode: 'amount',
        participants,
        shares: { [Alice.id]: bad, [Bob.id]: 5 },
      });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    const percentRes = await post({ splitMode: 'percent', participants, shares: { [Alice.id]: null, [Bob.id]: 100 } });
    expect(percentRes.status).toBe(400);
  });

  it('rejects amount shares with more than two decimals', async () => {
    const { Alice, Bob, Charlie } = users;
    const res = await post({
      splitMode: 'amount',
      participants: [Alice.id, Bob.id, Charlie.id],
      shares: { [Alice.id]: '3.335', [Bob.id]: '3.33', [Charlie.id]: '3.33' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at most 2 decimal places/);
  });

  it('accepts exact amount shares and stores them in cents', async () => {
    const { Alice, Bob, Charlie } = users;
    const res = await post({
      splitMode: 'amount',
      participants: [Alice.id, Bob.id, Charlie.id],
      shares: { [Alice.id]: '3.33', [Bob.id]: '3.33', [Charlie.id]: '3.34' },
    });
    expect(res.status).toBe(201);
    expect(res.body.expense.participants.map((p: { shareAmount: string }) => p.shareAmount)).toEqual(['3.33', '3.33', '3.34']);
  });

  it('requires percentages to add up to exactly 100', async () => {
    const { Alice, Bob } = users;
    const participants = [Alice.id, Bob.id];
    const sum9999 = await post({ splitMode: 'percent', participants, shares: { [Alice.id]: 50.01, [Bob.id]: 49.98 } });
    expect(sum9999.status).toBe(400);
    const sum10001 = await post({ splitMode: 'percent', participants, shares: { [Alice.id]: 50.01, [Bob.id]: 50 } });
    expect(sum10001.status).toBe(400);
    const exact = await post({ splitMode: 'percent', participants, shares: { [Alice.id]: 50.01, [Bob.id]: 49.99 } });
    expect(exact.status).toBe(201);
    expect(exact.body.expense.participants.map((p: { shareAmount: string }) => p.shareAmount)).toEqual(['5.00', '5.00']);
  });
});

describe('request body and error handling', () => {
  it('turns a malformed JSON body into a 400 validation error, not a 500', async () => {
    const res = await t.app.request(
      'http://localhost/api/auth/register',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' },
      t.env,
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('Name is required');
  });

  it('turns a malformed multipart body into a 400, not a 500', async () => {
    const res = await t.app.request(
      'http://localhost/api/auth/register',
      { method: 'POST', headers: { 'content-type': 'multipart/form-data' }, body: 'garbage' },
      t.env,
    );
    expect(res.status).toBe(400);
  });

  it('keeps the status of HttpError and Hono HTTPException, and only uses 500 for other errors', async () => {
    const probe = new Hono<AppEnv>();
    probe.onError(onApiError);
    probe.get('/http-error', () => {
      throw new HttpError(400, 'Nope');
    });
    probe.get('/too-large', () => {
      throw new HTTPException(413, { message: 'Too big' });
    });
    probe.get('/bug', () => {
      throw new Error('boom');
    });
    const quiet = console.error;
    console.error = () => {};
    try {
      const a = await probe.request('http://localhost/http-error');
      expect([a.status, await a.json()]).toEqual([400, { error: 'Nope' }]);
      const b = await probe.request('http://localhost/too-large');
      expect([b.status, await b.json()]).toEqual([413, { error: 'Too big' }]);
      const c = await probe.request('http://localhost/bug');
      expect([c.status, await c.json()]).toEqual([500, { error: 'Something went wrong' }]);
    } finally {
      console.error = quiet;
    }
  });
});

/** A new trip where Alice paid 60 split three ways: Alice is owed 40, and Bob and Charlie each owe 20. */
async function makeSettlementTrip(): Promise<number> {
  const { Alice, Bob, Charlie } = users;
  const trip = await Alice.agent.post('/api/trips', { name: 'Boundary trip' });
  const id = trip.body.trip.id;
  for (const n of ['bob', 'charlie']) {
    expect((await Alice.agent.post(`/api/trips/${id}/members`, { email: `${n}@example.com` })).status).toBe(201);
  }
  const expense = await Alice.agent.post(`/api/trips/${id}/expenses`, {
    description: 'Boat',
    amount: '60',
    participants: [Alice.id, Bob.id, Charlie.id],
  });
  expect(expense.status).toBe(201);
  return id;
}

describe('settlement cap at the boundary', () => {
  let id: number;
  beforeAll(async () => {
    id = await makeSettlementTrip();
  });

  it('accepts exactly the outstanding amount and rejects one cent more', async () => {
    const { Bob, Alice } = users;
    const pay = (amount: string) =>
      Bob.agent.post(`/api/trips/${id}/settlements`, { fromUserId: Bob.id, toUserId: Alice.id, amount });
    expect((await pay('20.01')).status).toBe(400);
    expect((await pay('20.00')).status).toBe(201);
    expect((await pay('0.01')).status).toBe(400);
  });
});

describe('concurrent settlement payments', () => {
  it('lets only one of two simultaneous full payments through', async () => {
    const id = await makeSettlementTrip();
    const { Alice, Bob, Charlie } = users;
    const pay = () =>
      Bob.agent.post(`/api/trips/${id}/settlements`, { fromUserId: Bob.id, toUserId: Alice.id, amount: '20.00' });
    const results = await Promise.all([pay(), pay()]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 400]);

    const settlement = await Alice.agent.get(`/api/trips/${id}/settlement`);
    expect(settlement.body.history).toHaveLength(1);
    expect(settlement.body.transfers).toEqual([
      { fromUserId: Charlie.id, fromName: 'Charlie', toUserId: Alice.id, toName: 'Alice', amount: '20.00' },
    ]);
  });
});

describe('signing secret lookup', () => {
  it('retries after a failed lookup instead of caching the failure', async () => {
    const fresh = await createTestEnv();
    try {
      let failNext = true;
      // Fails the first time the app looks up the signing secret, like a transient D1 error.
      const flaky = new Proxy(fresh.env.DB, {
        get(target, prop) {
          if (prop === 'prepare') {
            return (sql: string) => {
              if (failNext && sql.includes('jwt_secret')) {
                failNext = false;
                throw new Error('transient D1 failure');
              }
              return target.prepare(sql);
            };
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as unknown as D1Database;
      const env = { DB: flaky };
      const app = createApp();
      const json = { 'content-type': 'application/json' };
      const body = JSON.stringify({ name: 'Eve', email: 'eve@example.com', password: 'password123' });

      const quiet = console.error;
      console.error = () => {};
      try {
        const first = await app.request('http://localhost/api/auth/register', { method: 'POST', headers: json, body }, env);
        expect(first.status).toBe(500);
      } finally {
        console.error = quiet;
      }

      // The user row was written before the failure, so log in: that also needs the signing secret.
      const login = await app.request(
        'http://localhost/api/auth/login',
        { method: 'POST', headers: json, body: JSON.stringify({ email: 'eve@example.com', password: 'password123' }) },
        env,
      );
      expect(login.status).toBe(200);
      expect(login.headers.get('set-cookie')).toMatch(/tripsplit_token=/);
    } finally {
      await fresh.dispose();
    }
  });
});
