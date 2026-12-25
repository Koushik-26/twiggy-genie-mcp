import pg from "pg";
import { getEnv } from "../config/env.js";

const { Pool } = pg;

let pool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (pool) return pool;
  const { DATABASE_URL } = getEnv();
  const useSsl =
    DATABASE_URL.includes("sslmode=require") ||
    DATABASE_URL.includes("neon.tech");

  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: useSsl ? { rejectUnauthorized: true } : undefined,
    max: 10,
  });

  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
