export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  /** Optional. If unset, a random secret is generated once and kept in the database. */
  JWT_SECRET?: string;
}

export interface AuthUser {
  id: number;
  name: string;
  email: string;
}

export type AppEnv = { Bindings: Env; Variables: { user: AuthUser } };
