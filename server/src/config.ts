import path from 'node:path';
import 'dotenv/config';

// Railway sets RAILWAY_ENVIRONMENT on every deploy, so treat that as production too.
const isProduction = process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT !== undefined;

const DEV_SECRET = 'dev-only-secret-change-me';
const jwtSecret = process.env.JWT_SECRET ?? DEV_SECRET;
if (isProduction && (jwtSecret === DEV_SECRET || jwtSecret.length < 32)) {
  throw new Error('JWT_SECRET must be set to a random string of at least 32 characters in production');
}
if (isProduction && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be set in production');
}

// When a Railway volume is attached, keep receipts on it so they survive redeploys.
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const defaultUploadDir = volume ? path.join(volume, 'uploads') : 'uploads';

export const config = {
  isProduction,
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/tripsplit',
  jwtSecret,
  port: Number(process.env.PORT ?? 4000),
  uploadDir: process.env.UPLOAD_DIR ?? defaultUploadDir,
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProduction,
};
