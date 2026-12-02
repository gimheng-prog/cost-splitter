/**
 * Member emails are personal data. Only the trip owner and the member themself may see them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createTestEnv } from './client.js';

let t: Awaited<ReturnType<typeof createTestEnv>>;
const newClient = () => new Client(t.app, t.env);
const users: Record<string, { agent: Client; id: number }> = {};
let tripId: number;

async function register(name: string) {
  const agent = newClient();
  const res = await agent.post('/api/auth/register', {
    name,
    email: `${name.toLowerCase()}@example.com`,
    password: 'password123',
    confirmPassword: 'password123',
  });
  expect(res.status).toBe(201);
  users[name] = { agent, id: res.body.user.id };
}

beforeAll(async () => {
  t = await createTestEnv();
  for (const n of ['Owner', 'Friend', 'Other']) await register(n);
  const trip = await users.Owner.agent.post('/api/trips', { name: 'Privacy trip', currency: 'SGD' });
  expect(trip.status).toBe(201);
  tripId = trip.body.trip.id;
  for (const n of ['Friend', 'Other']) {
    const r = await users.Owner.agent.post(`/api/trips/${tripId}/members`, { email: `${n.toLowerCase()}@example.com` });
    expect(r.status).toBe(201);
  }
});

afterAll(async () => {
  await t.dispose();
});

describe('member email visibility', () => {
  it('the owner sees every member email, including on the add-member response', async () => {
    const res = await users.Owner.agent.get(`/api/trips/${tripId}`);
    expect(res.status).toBe(200);
    const emails = Object.fromEntries(res.body.trip.members.map((m: { name: string; email?: string }) => [m.name, m.email]));
    expect(emails).toEqual({
      Owner: 'owner@example.com',
      Friend: 'friend@example.com',
      Other: 'other@example.com',
    });
  });

  it('a non-owner member sees names only, plus their own email', async () => {
    const res = await users.Friend.agent.get(`/api/trips/${tripId}`);
    expect(res.status).toBe(200);
    const members: { name: string; email?: string }[] = res.body.trip.members;
    expect(members.map((m) => m.name)).toEqual(['Owner', 'Friend', 'Other']);
    expect(members.find((m) => m.name === 'Friend')?.email).toBe('friend@example.com');
    for (const m of members.filter((m) => m.name !== 'Friend')) {
      expect(m).not.toHaveProperty('email');
    }
    expect(JSON.stringify(res.body)).not.toContain('owner@example.com');
    expect(JSON.stringify(res.body)).not.toContain('other@example.com');
  });

  it('a non-owner member cannot add members and gets no emails back', async () => {
    const denied = await users.Friend.agent.post(`/api/trips/${tripId}/members`, { email: 'owner@example.com' });
    expect(denied.status).toBe(403);
    expect(JSON.stringify(denied.body)).not.toContain('example.com');
  });

  it('a non-owner member does not see other emails after the owner removes someone', async () => {
    const removed = await users.Owner.agent.delete(`/api/trips/${tripId}/members/${users.Other.id}`);
    expect(removed.status).toBe(200);
    expect(JSON.stringify(removed.body)).toContain('owner@example.com');

    const res = await users.Friend.agent.get(`/api/trips/${tripId}`);
    expect(JSON.stringify(res.body)).not.toContain('owner@example.com');
    expect(res.body.trip.members.map((m: { name: string }) => m.name)).toEqual(['Owner', 'Friend']);
  });
});
