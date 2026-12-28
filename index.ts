import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL || process.env.DB_URL || "";

const globalForDb = globalThis as typeof globalThis & {
  __darkBitcoinPgPool?: Pool;
  __darkBitcoinDb?: ReturnType<typeof drizzle<typeof schema>>;
};

export function hasDatabase() {
  const u = String(databaseUrl || "").trim().toLowerCase();
  return Boolean(u && (u.startsWith("postgres://") || u.startsWith("postgresql://")));
}

export function getPool(): Pool | null {
  if (!hasDatabase()) return null;
  if (!globalForDb.__darkBitcoinPgPool) {
    globalForDb.__darkBitcoinPgPool = new Pool({
      connectionString: databaseUrl,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 8000,
    });
  }
  return globalForDb.__darkBitcoinPgPool;
}

export function getDb() {
  if (!hasDatabase()) return null;
  if (!globalForDb.__darkBitcoinDb) {
    const pool = getPool();
    if (!pool) return null;
    globalForDb.__darkBitcoinDb = drizzle(pool, { schema });
  }
  return globalForDb.__darkBitcoinDb;
}

/** @deprecated prefer getDb() — kept for compatibility */
export const db = new Proxy({} as ReturnType<typeof drizzle<typeof schema>>, {
  get(_target, prop) {
    const instance = getDb();
    if (!instance) {
      throw new Error("DATABASE_URL is not configured");
    }
    return (instance as any)[prop];
  },
});

export const pool = new Proxy({} as Pool, {
  get(_target, prop) {
    const instance = getPool();
    if (!instance) {
      throw new Error("DATABASE_URL is not configured");
    }
    return (instance as any)[prop];
  },
});
