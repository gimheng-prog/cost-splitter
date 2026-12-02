/**
 * Test harness: the real Hono app with a real (local, in-memory) D1 database from Miniflare,
 * plus a tiny cookie-keeping HTTP client so each test user stays logged in.
 */
import { Miniflare } from 'miniflare';
import { createApp } from '../src/app.js';
import type { Env } from '../src/types.js';

export async function createTestEnv() {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response(null) } }',
    d1Databases: ['DB'],
  });
  const env: Env = { DB: (await mf.getD1Database('DB')) as unknown as D1Database };
  return { app: createApp(), env, dispose: () => mf.dispose() };
}

export interface Res {
  status: number;
  headers: Headers;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  raw: Uint8Array;
}

export class Client {
  private cookie = '';
  constructor(private app: ReturnType<typeof createApp>, private env: Env) {}

  async request(method: string, path: string, body?: unknown): Promise<Res> {
    const headers: Record<string, string> = {};
    if (this.cookie) headers.cookie = this.cookie;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }
    const res = await this.app.request(`http://localhost${path}`, { method, headers, body: payload }, this.env);
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const raw = new Uint8Array(await res.arrayBuffer());
    let parsed: unknown = null;
    if (res.headers.get('content-type')?.includes('application/json')) parsed = JSON.parse(new TextDecoder().decode(raw));
    return { status: res.status, headers: res.headers, body: parsed, raw };
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body?: unknown) => this.request('POST', path, body);
  put = (path: string, body?: unknown) => this.request('PUT', path, body);
  delete = (path: string) => this.request('DELETE', path);
}
