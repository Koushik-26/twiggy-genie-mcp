import crypto from "node:crypto";
import { z } from "zod";
import { getPool } from "../db/pool.js";
import { resolveCityDefault, SUPPORTED_CITIES } from "./cityDefaults.js";
import { AppError } from "./errors.js";

export const DietSchema = z.enum(["jain", "veg", "eggetarian", "nonveg"]);
export type Diet = z.infer<typeof DietSchema>;

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number | null;
  is_eval: boolean;
}

interface UserRow extends UserProfile {
  password_hash: string;
}

const TOKEN_TTL_HOURS = 24;

export const SignupInputSchema = z
  .object({
    email: z.string().trim().email().toLowerCase(),
    password: z.string().min(8, "Password must be at least 8 characters"),
    name: z.string().trim().min(1).max(100),
    city: z.string().trim().min(1),
    address: z.string().trim().min(1).max(300).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    diet: DietSchema.default("nonveg"),
    allergens: z.array(z.string()).default([]),
    budget: z.number().int().positive().nullable().optional(),
  })
  .refine(
    (v) => (v.lat === undefined) === (v.lng === undefined),
    "lat and lng must both be provided together"
  );

export const LoginInputSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1),
});

export const EvalTokenInputSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string()).default([]),
  city: z.string().trim().min(1),
  budget: z.number().int().positive().nullable().optional(),
});

export const UpdateProfileInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    city: z.string().trim().min(1).optional(),
    address: z.string().trim().min(1).max(300).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    diet: DietSchema.optional(),
    allergens: z.array(z.string()).optional(),
    budget: z.number().int().positive().nullable().optional(),
  })
  .refine(
    (v) => (v.lat === undefined) === (v.lng === undefined),
    "lat and lng must both be provided together"
  );

function normalizeAllergens(list: string[]): string[] {
  const aliases: Record<string, string[]> = {
    peanuts: ["peanut"],
    eggs: ["egg"],
    milk: ["dairy"],
    lactose: ["dairy"],
    wheat: ["gluten"],
    "tree nut": ["tree_nut"],
    "tree nuts": ["tree_nut"],
    nuts: ["peanut", "tree_nut"],
    soya: ["soy"],
    prawns: ["shellfish"],
    shrimp: ["shellfish"],
  };
  const cleaned = list
    .map((a) => a.trim().toLowerCase())
    .filter((a) => a.length > 0);
  return Array.from(
    new Set(cleaned.flatMap((allergen) => aliases[allergen] ?? [allergen]))
  ).sort();
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function hashBearerToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function toPublicUser(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: row.allergens ?? [],
    budget: row.budget,
    is_eval: row.is_eval,
  };
}

function requireCityDefault(cityInput: string) {
  const resolved = resolveCityDefault(cityInput);
  if (!resolved) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `Unsupported city '${cityInput}'. Supported cities: ${SUPPORTED_CITIES.join(", ")}.`
    );
  }
  return resolved;
}

async function issueTokenForUser(
  userId: string,
  isEval: boolean
): Promise<string> {
  const rawToken = `twg_${crypto.randomBytes(24).toString("base64url")}`;
  const tokenHash = hashBearerToken(rawToken);
  const tokenId = `tok_${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + TOKEN_TTL_HOURS * 3600 * 1000);

  await getPool().query(
    `INSERT INTO auth_tokens (id, token_hash, user_id, is_eval, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [tokenId, tokenHash, userId, isEval, expiresAt]
  );

  return rawToken;
}

export async function signup(
  rawInput: unknown
): Promise<{ token: string; user: UserProfile }> {
  const input = SignupInputSchema.parse(rawInput);
  const cityDef = requireCityDefault(input.city);
  const userId = `u_${crypto.randomUUID()}`;
  const passwordHash = hashPassword(input.password);
  const allergens = normalizeAllergens(input.allergens);
  const address = input.address ?? cityDef.address;
  const lat = input.lat ?? cityDef.lat;
  const lng = input.lng ?? cityDef.lng;

  try {
    const { rows } = await getPool().query<UserRow>(
      `INSERT INTO users (
         id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, FALSE)
       RETURNING id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval`,
      [
        userId,
        input.email,
        passwordHash,
        input.name,
        cityDef.city,
        address,
        lat,
        lng,
        input.diet,
        allergens,
        input.budget ?? null,
      ]
    );
    const user = toPublicUser(rows[0]);
    const token = await issueTokenForUser(user.id, false);
    return { token, user };
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code?: string }).code === "23505"
    ) {
      throw new AppError(409, "CONFLICT", "An account with this email already exists.");
    }
    throw err;
  }
}

export async function login(
  rawInput: unknown
): Promise<{ token: string; user: UserProfile }> {
  const input = LoginInputSchema.parse(rawInput);
  const { rows } = await getPool().query<UserRow>(
    `SELECT id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval
     FROM users
     WHERE email = $1`,
    [input.email]
  );

  if (rows.length === 0 || !verifyPassword(input.password, rows[0].password_hash)) {
    throw new AppError(401, "UNAUTHORIZED", "Invalid email or password.");
  }

  const user = toPublicUser(rows[0]);
  const token = await issueTokenForUser(user.id, user.is_eval);
  return { token, user };
}

export async function createEvalToken(rawInput: unknown): Promise<{ token: string }> {
  const input = EvalTokenInputSchema.parse(rawInput);
  const cityDef = requireCityDefault(input.city);
  const userId = `u_${crypto.randomUUID()}`;
  const email = `eval_${crypto.randomUUID()}@twiggy.local`;
  const randomPasswordHash = hashPassword(crypto.randomBytes(32).toString("hex"));
  const allergens = normalizeAllergens(input.allergens);

  await getPool().query(
    `INSERT INTO users (
       id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, TRUE)`,
    [
      userId,
      email,
      randomPasswordHash,
      "Eval User",
      cityDef.city,
      cityDef.address,
      cityDef.lat,
      cityDef.lng,
      input.diet,
      allergens,
      input.budget ?? null,
    ]
  );

  const token = await issueTokenForUser(userId, true);
  return { token };
}

export async function authenticateBearerToken(rawToken: string): Promise<UserProfile> {
  const trimmed = rawToken.trim();
  if (!trimmed) {
    throw new AppError(401, "UNAUTHORIZED", "Missing bearer token.");
  }
  const tokenHash = hashBearerToken(trimmed);
  const { rows } = await getPool().query<UserRow>(
    `SELECT u.id, u.email, u.password_hash, u.name, u.city, u.address, u.lat, u.lng, u.diet, u.allergens, u.budget, u.is_eval
     FROM auth_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1
       AND t.revoked_at IS NULL
       AND t.expires_at > NOW()`,
    [tokenHash]
  );

  if (rows.length === 0) {
    throw new AppError(401, "UNAUTHORIZED", "Invalid or expired bearer token.");
  }

  return toPublicUser(rows[0]);
}

export async function revokeBearerToken(rawToken: string): Promise<void> {
  const tokenHash = hashBearerToken(rawToken.trim());
  await getPool().query(
    "UPDATE auth_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL",
    [tokenHash]
  );
}

export async function getProfile(userId: string): Promise<UserProfile> {
  const { rows } = await getPool().query<UserRow>(
    `SELECT id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval
     FROM users
     WHERE id = $1`,
    [userId]
  );
  if (rows.length === 0) {
    throw new AppError(404, "NOT_FOUND", "User not found.");
  }
  return toPublicUser(rows[0]);
}

export async function updateProfile(
  userId: string,
  rawPatch: unknown
): Promise<UserProfile> {
  const patch = UpdateProfileInputSchema.parse(rawPatch);
  const current = await getProfile(userId);

  let nextCity = current.city;
  let nextAddress = patch.address ?? current.address;
  let nextLat = patch.lat ?? current.lat;
  let nextLng = patch.lng ?? current.lng;

  if (patch.city !== undefined) {
    const cityDef = requireCityDefault(patch.city);
    nextCity = cityDef.city;
    if (patch.lat === undefined && patch.lng === undefined && cityDef.city !== current.city) {
      nextLat = cityDef.lat;
      nextLng = cityDef.lng;
      if (patch.address === undefined) {
        nextAddress = cityDef.address;
      }
    }
  }

  const nextName = patch.name ?? current.name;
  const nextDiet = patch.diet ?? current.diet;
  const nextAllergens =
    patch.allergens !== undefined
      ? normalizeAllergens(patch.allergens)
      : current.allergens;
  const nextBudget =
    patch.budget !== undefined ? patch.budget : current.budget;

  const cityChanged = nextCity !== current.city;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<UserRow>(
      `UPDATE users
          SET name = $2,
              city = $3,
              address = $4,
              lat = $5,
              lng = $6,
              diet = $7,
              allergens = $8::text[],
              budget = $9,
              updated_at = NOW()
        WHERE id = $1
        RETURNING id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, is_eval`,
      [
        userId,
        nextName,
        nextCity,
        nextAddress,
        nextLat,
        nextLng,
        nextDiet,
        nextAllergens,
        nextBudget,
      ]
    );
    if (rows.length === 0) {
      throw new AppError(404, "NOT_FOUND", "User not found.");
    }

    if (cityChanged) {
      await client.query(
        "INSERT INTO carts (user_id, restaurant_id, version) VALUES ($1, NULL, 0) ON CONFLICT (user_id) DO NOTHING",
        [userId]
      );
      await client.query("SELECT user_id FROM carts WHERE user_id = $1 FOR UPDATE", [
        userId,
      ]);
      await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
      await client.query(
        "UPDATE carts SET restaurant_id = NULL, version = version + 1, updated_at = NOW() WHERE user_id = $1",
        [userId]
      );
    }

    await client.query("COMMIT");
    return toPublicUser(rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
