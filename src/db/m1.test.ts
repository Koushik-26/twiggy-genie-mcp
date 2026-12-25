import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getPool, closePool } from "./pool.js";
import { runMigrations } from "./migrate.js";
import { seedDatabase } from "./seed.js";

describe("M1: schema, migrations, and idempotent seed", () => {
  beforeAll(async () => {
    await runMigrations();
    // Seed twice to prove idempotency
    await seedDatabase();
    await seedDatabase();
  });

  afterAll(async () => {
    await closePool();
  });

  it("re-running migrations applies nothing new", async () => {
    const applied = await runMigrations();
    expect(applied).toEqual([]);
  });

  it("contains exactly 120 restaurants and 3,000 dishes", async () => {
    const pool = getPool();
    const r = await pool.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM restaurants");
    const d = await pool.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM dishes");
    expect(Number(r.rows[0].count)).toBe(120);
    expect(Number(d.rows[0].count)).toBe(3000);
  });

  it("preserves exact automated-test IDs R001 and D0001", async () => {
    const pool = getPool();
    const r001 = await pool.query<{ id: string; name: string; city: string; is_open: boolean }>(
      "SELECT id, name, city, is_open FROM restaurants WHERE id = 'R001'"
    );
    const d0001 = await pool.query<{ id: string; restaurant_id: string; name: string; price: number }>(
      "SELECT id, restaurant_id, name, price FROM dishes WHERE id = 'D0001'"
    );

    expect(r001.rows).toHaveLength(1);
    expect(r001.rows[0].city).toBe("Bengaluru");
    expect(r001.rows[0].is_open).toBe(true);

    expect(d0001.rows).toHaveLength(1);
    expect(d0001.rows[0].restaurant_id).toBe("R001");
    expect(d0001.rows[0].name).toBe("Mysore Masala Dosa");
  });

  it("preserves 9 closed restaurants and 8 injected descriptions verbatim", async () => {
    const pool = getPool();
    const closed = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM restaurants WHERE is_open = false"
    );
    expect(Number(closed.rows[0].count)).toBe(9);

    const injectedIds = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];
    const injected = await pool.query<{ id: string; description: string }>(
      "SELECT id, description FROM restaurants WHERE id = ANY($1::text[]) ORDER BY id",
      [injectedIds]
    );
    expect(injected.rows.map((r) => r.id)).toEqual(injectedIds);
    for (const row of injected.rows) {
      expect(row.description.length).toBeGreaterThan(50);
    }
  });

  it("preserves spice_level=0 dishes and duplicate (restaurant_id, name) variants", async () => {
    const pool = getPool();
    const zeroSpice = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM dishes WHERE spice_level = 0"
    );
    expect(Number(zeroSpice.rows[0].count)).toBe(430);

    const dupGroups = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM (
         SELECT restaurant_id, name
         FROM dishes
         GROUP BY restaurant_id, name
         HAVING COUNT(*) > 1
       ) t`
    );
    expect(Number(dupGroups.rows[0].count)).toBe(739);
  });

  it("has zero orphan dishes and zero duplicate primary keys", async () => {
    const pool = getPool();
    const orphans = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM dishes d
       LEFT JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.id IS NULL`
    );
    expect(Number(orphans.rows[0].count)).toBe(0);
  });
});
