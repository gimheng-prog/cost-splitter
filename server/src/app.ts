import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express from 'express';
import { requireAuth } from './auth.js';
import { errorHandler } from './errors.js';
import { authRouter } from './routes/auth.js';
import { balancesRouter } from './routes/balances.js';
import { expensesRouter, tripExpensesRouter } from './routes/expenses.js';
import { tripsRouter } from './routes/trips.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRouter);
  app.use('/api/trips', requireAuth, tripsRouter);
  app.use('/api/trips/:id/expenses', requireAuth, tripExpensesRouter);
  app.use('/api/trips/:id', requireAuth, balancesRouter);
  app.use('/api/expenses', requireAuth, expensesRouter);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // In production, serve the built React app from client/dist.
  const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  const altClientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../client/dist');
  const dist = fs.existsSync(clientDist) ? clientDist : altClientDist;
  if (fs.existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
