import type { Context } from 'hono';

export type Body = Record<string, unknown>;

/** Reads a JSON or multipart form body into a plain object. Bad or missing bodies become {}. */
export async function readBody(c: Context): Promise<Body> {
  const type = c.req.header('content-type') ?? '';
  try {
    if (type.includes('multipart/form-data') || type.includes('application/x-www-form-urlencoded')) {
      return (await c.req.parseBody()) as Body;
    }
    if (type.includes('application/json')) {
      const json = await c.req.json();
      return json && typeof json === 'object' ? (json as Body) : {};
    }
  } catch {
    return {};
  }
  return {};
}
