import { getPool, closePool } from "./pool.js";

async function main() {
  const pool = getPool();
  const result = await pool.query<{ ok: number }>("SELECT 1 AS ok");
  console.log("SELECT 1 succeeded:", result.rows[0]);
}

main()
  .catch((err) => {
    console.error("DB check failed:", err instanceof Error ? err.message : "unknown error");
    process.exitCode = 1;
  })
  .finally(() => closePool());
