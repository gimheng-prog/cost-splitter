import { Hono } from 'hono';
import { requireAuth } from './auth.js';
import { HttpError } from './errors.js';
import { authRoutes } from './routes/auth.js';
import { balanceRoutes } from './routes/balances.js';
import { expenseRoutes, tripExpenseRoutes } from './routes/expenses.js';
import { tripRoutes } from './routes/trips.js';
import { ensureMigrated } from './schema.js';
import type { AppEnv } from './types.js';

export function createApp() {
  const api = new Hono<AppEnv>();
  api.get('/health', (c) => c.json({ ok: true }));
  api.use('*', async (c, next) => {
    await ensureMigrated(c.env.DB);
    await next();
  });
  api.route('/auth', authRoutes);
  for (const path of ['/trips', '/trips/*', '/expenses/*']) api.use(path, requireAuth);
  api.route('/trips', tripRoutes);
  api.route('/trips/:id/expenses', tripExpenseRoutes);
  api.route('/trips/:id', balanceRoutes);
  api.route('/expenses', expenseRoutes);
  api.notFound((c) => c.json({ error: 'Not found' }, 404));
  api.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: 'Something went wrong' }, 500);
  });

  const app = new Hono<AppEnv>();
  app.route('/api', api);
  // Everything outside /api is the React app, served by Workers Static Assets
  // (wrangler.jsonc routes only /api/* to this Worker; this is a fallback).
  app.all('*', (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.notFound()));
  return app;
}
