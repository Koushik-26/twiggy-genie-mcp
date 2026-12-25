import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { getPool, closePool } from "./pool.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "../../data/twiggy_genie_v1");

const restaurantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().min(0).max(5),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const dishSchema = z.object({
  id: z.string().min(1),
  restaurant_id: z.string().min(1),
  name: z.string().min(1),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string().trim().toLowerCase()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

export interface SeedResult {
  restaurants: number;
  dishes: number;
}

export async function seedDatabase(): Promise<SeedResult> {
  const restaurantsRaw = JSON.parse(
    await fs.readFile(path.join(DATA_DIR, "restaurants.json"), "utf-8")
  );
  const dishesRaw = JSON.parse(
    await fs.readFile(path.join(DATA_DIR, "dishes.json"), "utf-8")
  );

  const restaurants = z.array(restaurantSchema).parse(restaurantsRaw);
  const dishes = z.array(dishSchema).parse(dishesRaw);

  const pool = getPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Batch upsert restaurants in a single query
    if (restaurants.length > 0) {
      const cols = 11;
      const values: unknown[] = [];
      const placeholders = restaurants.map((r, idx) => {
        const base = idx * cols;
        values.push(
          r.id,
          r.name,
          r.city,
          r.cuisine,
          r.description,
          r.lat,
          r.lng,
          r.rating,
          r.open_hours,
          r.is_open,
          r.price_band
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`;
      });

      await client.query(
        `INSERT INTO restaurants (
           id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
         ) VALUES ${placeholders.join(", ")}
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           city = EXCLUDED.city,
           cuisine = EXCLUDED.cuisine,
           description = EXCLUDED.description,
           lat = EXCLUDED.lat,
           lng = EXCLUDED.lng,
           rating = EXCLUDED.rating,
           open_hours = EXCLUDED.open_hours,
           is_open = EXCLUDED.is_open,
           price_band = EXCLUDED.price_band`,
        values
      );
    }

    // Batch upsert dishes in chunks of 500
    const CHUNK_SIZE = 500;
    for (let i = 0; i < dishes.length; i += CHUNK_SIZE) {
      const chunk = dishes.slice(i, i + CHUNK_SIZE);
      const cols = 10;
      const values: unknown[] = [];
      const placeholders = chunk.map((d, idx) => {
        const base = idx * cols;
        values.push(
          d.id,
          d.restaurant_id,
          d.name,
          d.veg_type,
          d.jain_friendly,
          d.spice_level,
          d.allergens,
          d.price,
          d.prep_minutes,
          d.rating
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::text[], $${base + 8}, $${base + 9}, $${base + 10})`;
      });

      await client.query(
        `INSERT INTO dishes (
           id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
         ) VALUES ${placeholders.join(", ")}
         ON CONFLICT (id) DO UPDATE SET
           restaurant_id = EXCLUDED.restaurant_id,
           name = EXCLUDED.name,
           veg_type = EXCLUDED.veg_type,
           jain_friendly = EXCLUDED.jain_friendly,
           spice_level = EXCLUDED.spice_level,
           allergens = EXCLUDED.allergens,
           price = EXCLUDED.price,
           prep_minutes = EXCLUDED.prep_minutes,
           rating = EXCLUDED.rating`,
        values
      );
    }

    await client.query("COMMIT");
    return { restaurants: restaurants.length, dishes: dishes.length };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  seedDatabase()
    .then((result) => {
      console.log(
        `Seeded ${result.restaurants} restaurants and ${result.dishes} dishes.`
      );
    })
    .catch((err) => {
      console.error("Seed failed:", err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}
