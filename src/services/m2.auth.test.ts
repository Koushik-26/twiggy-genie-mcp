import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createApp } from "../app.js";
import { getPool, closePool } from "../db/pool.js";
import { runMigrations } from "../db/migrate.js";
import {
  authenticateBearerToken,
  createEvalToken,
  hashBearerToken,
} from "./authService.js";
import { seedDatabase } from "../db/seed.js";
import { addToCart, viewCart } from "./cartService.js";
import { CITY_DEFAULTS } from "./cityDefaults.js";

describe("M2: signup/login, profile, and POST /api/eval/token", () => {
  let server: http.Server;
  let baseUrl = "";
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await runMigrations();
    const { rows } = await getPool().query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM restaurants"
    );
    if (Number(rows[0].count) < 120) {
      await seedDatabase();
    }
    const app = createApp();
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await getPool().query("DELETE FROM users WHERE id = ANY($1::text[])", [
        createdUserIds,
      ]);
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await closePool();
  });

  it("supports signup, duplicate email rejection, login, and logout", async () => {
    const email = `test_${Date.now()}_${Math.random().toString(16).slice(2)}@example.com`;
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "supersecretpassword",
        name: "Asha",
        city: "Bengaluru",
        diet: "veg",
        allergens: [" Peanut ", "DAIRY"],
        budget: 500,
      }),
    });
    expect(signupRes.status).toBe(201);
    const signupBody = (await signupRes.json()) as {
      ok: boolean;
      token: string;
      user: Record<string, unknown>;
    };
    expect(signupBody.ok).toBe(true);
    expect(typeof signupBody.token).toBe("string");
    expect(signupBody.user.password_hash).toBeUndefined();
    expect(signupBody.user.diet).toBe("veg");
    expect(signupBody.user.allergens).toEqual(["dairy", "peanut"]);
    expect(signupBody.user.lat).toBe(CITY_DEFAULTS.bengaluru.lat);
    expect(signupBody.user.lng).toBe(CITY_DEFAULTS.bengaluru.lng);
    createdUserIds.push(signupBody.user.id as string);

    // Token hash is stored, never the raw token
    const tokenRow = await getPool().query<{ token_hash: string }>(
      "SELECT token_hash FROM auth_tokens WHERE user_id = $1",
      [signupBody.user.id]
    );
    expect(tokenRow.rows[0].token_hash).toBe(hashBearerToken(signupBody.token));
    expect(tokenRow.rows[0].token_hash).not.toBe(signupBody.token);

    // Duplicate email returns 409
    const dupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "supersecretpassword",
        name: "Asha 2",
        city: "Bengaluru",
      }),
    });
    expect(dupRes.status).toBe(409);

    // Wrong password returns 401
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "wrongpassword" }),
    });
    expect(badLogin.status).toBe(401);

    // Valid login returns new bearer token
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "supersecretpassword" }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as { ok: boolean; token: string };
    expect(loginBody.ok).toBe(true);
    expect(loginBody.token).not.toBe(signupBody.token);

    // Logout revokes token
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { authorization: `Bearer ${loginBody.token}` },
    });
    expect(logoutRes.status).toBe(200);

    const revokedProfile = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${loginBody.token}` },
    });
    expect(revokedProfile.status).toBe(401);
  });

  it("normalizes common allergen aliases when saving profiles", async () => {
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: `allergens_${Date.now()}@example.com`,
        password: "supersecretpassword",
        name: "Allergen Test",
        city: "Bengaluru",
        allergens: [
          "peanuts",
          "EGGS",
          "milk",
          "lactose",
          "wheat",
          "tree nut",
          "tree nuts",
          "nuts",
          "soya",
          "prawns",
          "shrimp",
        ],
      }),
    });
    expect(signupRes.status).toBe(201);
    const signupBody = (await signupRes.json()) as {
      token: string;
      user: { id: string; allergens: string[] };
    };
    createdUserIds.push(signupBody.user.id);
    expect(signupBody.user.allergens).toEqual([
      "dairy",
      "egg",
      "gluten",
      "peanut",
      "shellfish",
      "soy",
      "tree_nut",
    ]);

    const patchRes = await fetch(`${baseUrl}/api/profile`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${signupBody.token}`,
      },
      body: JSON.stringify({ allergens: ["Nuts"] }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      user: { allergens: string[] };
    };
    expect(patched.user.allergens).toEqual(["peanut", "tree_nut"]);
  });

  it("enforces bearer auth on /api/profile and updates diet, allergens, city coords, and budget", async () => {
    const unauth = await fetch(`${baseUrl}/api/profile`);
    expect(unauth.status).toBe(401);

    const badToken = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: "Bearer twg_invalid_token_123" },
    });
    expect(badToken.status).toBe(401);

    const email = `profile_${Date.now()}@example.com`;
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "supersecretpassword",
        name: "Rohan",
        city: "Mumbai",
      }),
    });
    const { token, user } = (await signupRes.json()) as {
      token: string;
      user: { id: string };
    };
    createdUserIds.push(user.id);

    const patchRes = await fetch(`${baseUrl}/api/profile`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        city: "Pune",
        diet: "jain",
        allergens: ["Gluten", "soy"],
        budget: 750,
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      ok: boolean;
      user: {
        city: string;
        lat: number;
        lng: number;
        address: string;
        diet: string;
        allergens: string[];
        budget: number | null;
      };
    };
    expect(patched.user.city).toBe("Pune");
    expect(patched.user.lat).toBe(CITY_DEFAULTS.pune.lat);
    expect(patched.user.lng).toBe(CITY_DEFAULTS.pune.lng);
    expect(patched.user.address).toBe(CITY_DEFAULTS.pune.address);
    expect(patched.user.diet).toBe("jain");
    expect(patched.user.allergens).toEqual(["gluten", "soy"]);
    expect(patched.user.budget).toBe(750);

    // Clearing budget with null works
    const clearBudgetRes = await fetch(`${baseUrl}/api/profile`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ budget: null }),
    });
    expect(clearBudgetRes.status).toBe(200);
    const cleared = (await clearBudgetRes.json()) as {
      user: { budget: number | null };
    };
    expect(cleared.user.budget).toBeNull();
  });

  it("clears the cart and applies the new city delivery location on city change", async () => {
    const { token } = await createEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });
    const originalUser = await authenticateBearerToken(token);
    createdUserIds.push(originalUser.id);
    await addToCart(originalUser, { dish_id: "D0001", quantity: 1 });

    const updateRes = await fetch(`${baseUrl}/api/profile`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ city: "Pune" }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      user: { city: string; address: string; lat: number; lng: number };
    };
    expect(updated.user.city).toBe("Pune");
    expect(updated.user.address).toBe(CITY_DEFAULTS.pune.address);
    expect(updated.user.lat).toBe(CITY_DEFAULTS.pune.lat);
    expect(updated.user.lng).toBe(CITY_DEFAULTS.pune.lng);

    const refreshedUser = await authenticateBearerToken(token);
    const cart = await viewCart(refreshedUser);
    expect(cart.cart.items).toHaveLength(0);
    expect(cart.cart.restaurant).toBeNull();
  });

  it("POST /api/eval/token matches BRIEF.md contract: fresh user each call, usable as MCP bearer", async () => {
    const payload = {
      diet: "eggetarian",
      allergens: ["Peanut", "tree_nut"],
      city: "hyderabad",
      budget: 500,
    };

    const res1 = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as Record<string, unknown>;
    expect(Object.keys(body1)).toEqual(["token"]);
    expect(typeof body1.token).toBe("string");

    const res2 = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(res2.status).toBe(201);
    const body2 = (await res2.json()) as Record<string, unknown>;
    expect(Object.keys(body2)).toEqual(["token"]);
    expect(body2.token).not.toBe(body1.token);

    // Verify both tokens resolve via the shared MCP bearer authenticator to two distinct fresh users
    const user1 = await authenticateBearerToken(body1.token as string);
    const user2 = await authenticateBearerToken(body2.token as string);
    createdUserIds.push(user1.id, user2.id);

    expect(user1.id).not.toBe(user2.id);
    expect(user1.is_eval).toBe(true);
    expect(user2.is_eval).toBe(true);
    expect(user1.diet).toBe("eggetarian");
    expect(user1.allergens).toEqual(["peanut", "tree_nut"]);
    expect(user1.city).toBe("Hyderabad");
    expect(user1.lat).toBe(CITY_DEFAULTS.hyderabad.lat);
    expect(user1.lng).toBe(CITY_DEFAULTS.hyderabad.lng);
    expect(user1.budget).toBe(500);

    // Unknown city returns 400
    const badCity = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: [], city: "Atlantis" }),
    });
    expect(badCity.status).toBe(400);
  });

  it("rejects expired bearer tokens", async () => {
    const res = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: [], city: "Delhi" }),
    });
    const { token } = (await res.json()) as { token: string };
    const user = await authenticateBearerToken(token);
    createdUserIds.push(user.id);

    await getPool().query(
      "UPDATE auth_tokens SET expires_at = NOW() - INTERVAL '1 minute' WHERE user_id = $1",
      [user.id]
    );

    const profileRes = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(profileRes.status).toBe(401);
  });
});
