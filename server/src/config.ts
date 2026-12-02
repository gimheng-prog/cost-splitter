import 'dotenv/config';

export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/tripsplit',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-change-me',
  port: Number(process.env.PORT ?? 4000),
  uploadDir: process.env.UPLOAD_DIR ?? 'uploads',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
};
