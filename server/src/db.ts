type Param = string | number | null;

export async function all<T>(db: D1Database, sql: string, ...params: Param[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...params).all<T>()).results;
}

export function first<T>(db: D1Database, sql: string, ...params: Param[]): Promise<T | null> {
  return db.prepare(sql).bind(...params).first<T>();
}

export function run(db: D1Database, sql: string, ...params: Param[]) {
  return db.prepare(sql).bind(...params).run();
}
